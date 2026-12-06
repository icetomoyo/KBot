import {withImageRefs} from './message-parts.mjs';
import {randomUUID} from 'node:crypto';

// The queue retains ownership until the Host confirms that the input entered the Run.
export function queueSteering(store, queue, changed, parts) {
  const targets = new Map();
  const pending = (session,run) => store.all('SELECT * FROM queued_steers WHERE session=? AND run=? ORDER BY id',session,run);
  function settle(request,state) {
    if (!['submitted','dropped','withdrawn','missing'].includes(state)) return;
    const row=store.one(`SELECT q.*,g.session,g.anchor,g.work,g.media FROM queued_steers g JOIN queued_inputs q USING(id)
      WHERE g.request=?`,request);
    if (!row) return;
    store.atomic(()=>{
      if (state==='submitted') {
        const payload=JSON.parse(row.payload);
        const prepared=payload.parts && parts.prepare(payload.parts,{});
        const message=store.append(row.chat,'user',prepared?.text ?? payload.text);
        if (prepared) {
          if (row.media) {
            const {actor,refs}=JSON.parse(row.media);
            prepared.images.forEach((image,i)=>{image.ref=refs[i];});
            parts.admit(message.lastInsertRowid,actor);
          }
          parts.save(message.lastInsertRowid,prepared);
        }
        store.run("INSERT INTO reply_links VALUES(?,'guidance',?)",message.lastInsertRowid,request);
        if (row.work) store.run("INSERT INTO reply_links VALUES(?,'guidance_work',?)",message.lastInsertRowid,row.work);
        if (row.anchor!=null) store.run('INSERT INTO branch_receipts VALUES(?,?,?)',message.lastInsertRowid,row.session,row.anchor);
        queue.remove(row.chat,row.id);
      } else {
        store.run('DELETE FROM queued_steers WHERE id=?',row.id);
        store.run("UPDATE queued_inputs SET paused='引导未送达，待继续' WHERE id=?",row.id);
      }
    });
    changed();
  }
  async function reconcile(row,read) {
    let state;
    try { state=(await read(row.session,row.request)).state; }
    catch(error) {
      // A transport error has no delivery verdict. Keep the claim for reconciliation.
      if(error.kodaxCode!=='not_found') return;
      state='missing';
    }
    settle(row.request,state);
  }
  function bind(chat,actor,anchor,work,control) {
    const target={...control,actor,anchor,work,sends:new Set(),requests:new Set()};
    let runs=targets.get(chat);
    if (!runs) targets.set(chat,runs=new Map());
    runs.set(control.run,target);
    changed();
    return {
      delivered(request) {
        if (target.requests.delete(request)) settle(request,'submitted');
      },
      async close() {
        runs.delete(control.run);
        if (!runs.size && targets.get(chat)===runs) targets.delete(chat);
        await Promise.allSettled([...target.sends]);
        for(const row of pending(control.session,control.run)) await reconcile(row,control.read);
        changed();
      },
    };
  }
  function list(chat) {
    const runs=[...(targets.get(chat)?.values() ?? [])];
    return store.all(`SELECT q.id,q.preview,q.paused,q.guidanceKind,q.steerActor AS actor,g.request IS NOT NULL AS guiding
      FROM queued_inputs q LEFT JOIN queued_steers g USING(id) WHERE q.chat=? ORDER BY q.id`,chat)
      .map(({actor,guidanceKind,guiding,...row})=>{
        if (guiding) return {...row,guiding:true};
        if (row.paused) return row;
        if (guidanceKind==='group') return {...row,queueReason:'消息发给多位同事，将在下一轮处理'};
        if (guidanceKind==='references') return {...row,queueReason:'含引用，需在下一轮载入'};
        if (guidanceKind==='task' || !guidanceKind) return {...row,queueReason:'独立任务，按队列执行'};
        if (!runs.length) return {...row,queueReason:'当前没有可接收引导的回合'};
        const candidates=actor ? runs.filter(target=>target.actor===actor) : runs;
        if (!candidates.length) return {...row,queueReason:'等待指定的同事'};
        if (candidates.length>1) return {...row,queueReason:'多位同事正在发言，消息将留到下一轮'};
        const target=candidates[0];
        return {...row,steerRun:target.run,...(guidanceKind==='images' && !target.vision &&
          {queueReason:'本轮模型仅接收文字，可将原图交给视觉同事'})};
      });
  }
  async function steer({chat,id,run}) {
    const target=targets.get(chat)?.get(run);
    const row=list(chat).find(item=>item.id===id);
    if (!target || target.run!==run || !row || (!row.guiding && row.steerRun!==run))
      throw Error('这条消息当前无法引导本轮，请查看队列状态。');
    if (row.guiding) return;
    const payload=queue.input(id);
    const prepared=payload.parts && parts.prepare(payload.parts,{});
    const images=prepared?.images ?? [];
    const refs=images.map(()=>'img:'+randomUUID().replaceAll('-',''));
    const text=withImageRefs(prepared?.text ?? payload.text,refs);
    const media=refs.length ? JSON.stringify({actor:target.actor,refs}) : null;
    const request=randomUUID();
    store.run('INSERT INTO queued_steers(id,request,session,run,anchor,work,media) VALUES(?,?,?,?,?,?,?)',id,request,target.session,run,target.anchor,target.work,media);
    target.requests.add(request);
    changed();
    const send=Promise.resolve().then(()=>target.submit(request,text,target.vision ? images : [])).then(input=>settle(request,input.state));
    target.sends.add(send);
    try { await send; }
    catch(error) { await reconcile({session:target.session,request},target.read); throw error; }
    finally { target.sends.delete(send); }
  }
  function receipts(chat) {
    // Older private-chat receipts identify the original input through its branch anchor.
    return store.all(`SELECT m.seq, owner.ref AS work,
      COALESCE(original.seq,t.reply,(SELECT max(n.seq) FROM retry_notices n
        WHERE n.input=r.anchor AND n.replaced=0)) AS reply
      FROM visible_messages m JOIN reply_links g ON g.seq=m.seq AND g.kind='guidance'
      LEFT JOIN reply_links owner ON owner.seq=m.seq AND owner.kind='guidance_work'
      LEFT JOIN bot_work w ON w.id=owner.ref
      LEFT JOIN visible_messages original ON original.seq=w.replySeq
      LEFT JOIN branch_receipts r ON r.seq=m.seq
      LEFT JOIN branch_turns t ON t.seq=r.anchor AND t.session=r.session
      WHERE m.chat=? ORDER BY m.seq`,chat);
  }
  return {list,steer,bind,receipts,
    isGuiding:(chat,id)=>!!store.one('SELECT 1 FROM queued_steers JOIN queued_inputs USING(id) WHERE chat=? AND id=?',chat,id),
    async recover(read,chat=null) {
      if (!read) return;
      for (const row of store.all(`SELECT g.* FROM queued_steers g JOIN queued_inputs q USING(id)
        WHERE (? IS NULL OR q.chat=?) ORDER BY id`,chat,chat)) await reconcile(row,read);
    },
  };
}
