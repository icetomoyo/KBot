import {randomUUID} from 'node:crypto';

// The queue retains ownership until the Host confirms that the input entered the Run.
export function queueSteering(store, queue, changed) {
  const targets = new Map();
  const pending = (session,run) => store.all('SELECT * FROM queued_steers WHERE session=? AND run=? ORDER BY id',session,run);
  function settle(request,state) {
    if (!['submitted','dropped','withdrawn','missing'].includes(state)) return;
    const row=store.one(`SELECT q.*,g.session,g.anchor FROM queued_steers g JOIN queued_inputs q USING(id)
      WHERE g.request=?`,request);
    if (!row) return;
    store.atomic(()=>{
      if (state==='submitted') {
        const message=store.append(row.chat,'user',JSON.parse(row.payload).text);
        store.run("INSERT INTO reply_links VALUES(?,'guidance',?)",message.lastInsertRowid,request);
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
  function bind(chat,actor,anchor,control) {
    const target={...control,actor,anchor,sends:new Set(),requests:new Set()};
    targets.set(chat,target);
    changed();
    return {
      delivered(request) {
        if (target.requests.delete(request)) settle(request,'submitted');
      },
      async close() {
        if (targets.get(chat)===target) targets.delete(chat);
        await Promise.allSettled([...target.sends]);
        for(const row of pending(control.session,control.run)) await reconcile(row,control.read);
        changed();
      },
    };
  }
  function list(chat) {
    const target=targets.get(chat);
    return store.all(`SELECT q.id,q.preview,q.paused,g.request IS NOT NULL AS guiding,
      json_extract(q.payload,'$.actor') AS actor,json_extract(q.payload,'$.fromSuggestion') AS suggestion,
      json_type(q.payload,'$.text')='text' AS plain FROM queued_inputs q LEFT JOIN queued_steers g USING(id)
      WHERE q.chat=? ORDER BY q.id`,chat).map(({actor,suggestion,plain,guiding,...row})=>({
        ...row,...(guiding ? {guiding:true} : target && !row.paused && suggestion===0 && plain &&
          (!actor || actor===target.actor) ? {steerRun:target.run} : {}),
      }));
  }
  async function steer({chat,id,run}) {
    const target=targets.get(chat);
    const row=list(chat).find(item=>item.id===id);
    if (!target || target.run!==run || !row || (!row.guiding && row.steerRun!==run))
      throw Error('这条消息当前无法引导本轮，请查看队列状态。');
    if (row.guiding) return;
    const {text}=queue.input(id);
    const request=randomUUID();
    store.run('INSERT INTO queued_steers(id,request,session,run,anchor) VALUES(?,?,?,?,?)',id,request,target.session,run,target.anchor);
    target.requests.add(request);
    changed();
    const send=Promise.resolve().then(()=>target.submit(request,text)).then(input=>settle(request,input.state));
    target.sends.add(send);
    try { await send; }
    catch(error) { await reconcile({session:target.session,request},target.read); throw error; }
    finally { target.sends.delete(send); }
  }
  return {list,steer,bind,
    isGuiding:(chat,id)=>!!store.one('SELECT 1 FROM queued_steers JOIN queued_inputs USING(id) WHERE chat=? AND id=?',chat,id),
    async recover(read,chat=null) {
      if (!read) return;
      for (const row of store.all(`SELECT g.* FROM queued_steers g JOIN queued_inputs q USING(id)
        WHERE (? IS NULL OR q.chat=?) ORDER BY id`,chat,chat)) await reconcile(row,read);
    },
  };
}
