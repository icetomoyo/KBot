import { randomUUID } from 'node:crypto';

export function privateHistory({s,host,active,queue,parts,run,drain,prepareInput,changed,bot}) {
  s.db.exec('CREATE TABLE IF NOT EXISTS branch_sessions(session TEXT PRIMARY KEY,family TEXT NOT NULL,chat TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE)');
  const loaded = new Set();
  const binding = chat => bot(chat)?.engine==='kodax' && host?.lineageGet && s.sessionBinding(chat,chat);
  const familyOf = session => s.one('SELECT family FROM branch_sessions WHERE session=?',session)?.family ?? session;
  const rows = session => s.all('SELECT * FROM branch_turns WHERE family=? ORDER BY seq',familyOf(session));
  const familyFor = (chat,session,family) => s.run('INSERT OR IGNORE INTO branch_sessions VALUES(?,?,?)',session,family,chat);
  function record(chat,seq,reply,{sessionId,boundary,head}) {
    if (!head) return;
    const family=familyOf(sessionId);
    familyFor(chat,sessionId,family);
    s.run('DELETE FROM branch_edits WHERE chat=? AND cutoff<?',chat,seq);
    const parent=s.one('SELECT seq FROM branch_turns WHERE family=? AND visible=1 AND seq<? ORDER BY seq DESC LIMIT 1',family,seq);
    s.run('INSERT OR IGNORE INTO branch_turns(seq,reply,family,session,parent,boundary,head) VALUES(?,?,?,?,?,?,?)',
      seq,reply,family,sessionId,parent?.seq ?? 0,boundary ?? null,head);
  }
  async function lineage(sessionId) {
    const nodes=new Map();
    let cursor,head;
    do {
      const page=await host.lineageGet({sessionId,limit:500,...(cursor && {cursor})});
      if(cursor && head!==page.activeEntryId) throw Error('对话已更新，请重试');
      head=page.activeEntryId;
      for(const entry of page.items) nodes.set(entry.id,entry);
      cursor=page.nextCursor;
    } while(cursor);
    const path=[];
    for(let e=nodes.get(head);e;e=nodes.get(e.parentId)) path.push(e);
    return path.reverse();
  }
  function showPath(session,path) {
    const heads=new Set(path.map(e=>e.id));
    for(const row of rows(session)) {
      const visible=Number(row.session===session && heads.has(row.head));
      if(row.visible!==visible) s.run('UPDATE branch_turns SET visible=? WHERE seq=?',visible,row.seq);
    }
  }
  async function rollback(chat) {
    const journal=s.one('SELECT * FROM branch_edits WHERE chat=?',chat);
    if(!journal)return;
    const bound=binding(chat), current=bound.get();
    const head=(await host.lineageGet({sessionId:journal.session,limit:1})).activeEntryId;
    if(head!==journal.head)await host.selectBranch({sessionId:journal.session,entry:journal.head,ifActiveEntryId:head});
    const path=await lineage(journal.session);
    s.atomic(()=>{
      if(current!==journal.session){bound.forget(current);bound.save(journal.session);}
      s.run('INSERT OR IGNORE INTO abandoned_branch_rows SELECT seq FROM messages WHERE chat=? AND seq>? AND author IN (?,?)',chat,journal.cutoff,'user','system');
      showPath(journal.session,path);
      s.run('DELETE FROM branch_edits WHERE chat=?',chat);
    });
    loaded.delete(current);loaded.delete(journal.session);
  }
  async function recover() {
    for(const {chat} of s.all('SELECT chat FROM branch_edits')) await rollback(chat);
  }
  async function restore(chat) {
    const session=binding(chat)?.get?.();
    if(!session || loaded.has(session) || active.has(chat)) return;
    const path=await lineage(session);
    if(active.has(chat) || binding(chat)?.get()!==session) return;
    s.atomic(()=>{
      // Older workbenches saved no Host entry IDs. Match actual user/answer pairs on the active path.
      const messages=s.all('SELECT seq,author,body FROM visible_messages WHERE chat=? AND seq NOT IN (SELECT seq FROM branch_receipts) ORDER BY seq',chat);
      let pos=0;
      for(let i=0;i<path.length;i++) {
        const entry=path[i];
        if(entry.role!=='user' || !entry.preview) continue;
        let end=i+1;
        while(end<path.length && path[end].role!=='user') end++;
        const answer=path.slice(i+1,end).findLast(e=>e.role==='assistant' && e.preview);
        if(!answer) continue;
        const j=messages.findIndex((m,n)=>n>=pos && m.author==='user' && m.body.startsWith(entry.preview)
          && messages[n+1]?.author===chat && messages[n+1].body.startsWith(answer.preview));
        if(j<0) continue;
        record(chat,messages[j].seq,messages[j+1].seq,{sessionId:session,boundary:entry.parentId,head:path[end-1].id});
        pos=j+2;
      }
      showPath(session,path);
    });
    loaded.add(session);
  }
  function navigation(chat) {
    const session=binding(chat)?.get?.();
    if(!session) return null;
    const turns=rows(session);
    return {session,turns:turns.filter(t=>t.visible).map(t=>({
      seq:t.seq,reply:t.reply,choices:turns.filter(r=>r.parent===t.parent).map(r=>r.seq)
    }))};
  }
  function resend(chat,seq,text) {
    const original=parts.original(chat,seq);
    if(!original) return {chat,text:text ?? s.one('SELECT body FROM messages WHERE seq=?',seq).body};
    return {chat,parts:text===undefined ? original : [text,...original.filter(p=>typeof p!=='string')]};
  }
  async function change({chat,seq,choice,text,session:expected}) {
    const bound=binding(chat), session=bound?.get?.();
    if(!session || session!==expected || active.has(chat) || queue.list(chat).length) throw Error('请等待当前工作和排队任务结束后再操作');
    const task={turnId:randomUUID(),controller:new AbortController(),participants:new Set(),kind:'branch',started:Date.now()};
    active.set(chat,task);
    let next;
    try {
      const turns=rows(session), source=turns.find(t=>t.seq===seq && t.visible && t.session===session);
      if(!source) throw Error('当前分支已改变，请重新选择');
      const current=(await host.lineageGet({sessionId:session,limit:1})).activeEntryId;
      const visibleHead=turns.findLast(t=>t.visible)?.head;
      if(current!==visibleHead && !(await lineage(session)).some(e=>e.id===visibleHead)) {
        loaded.delete(session);throw Error('Host 历史已更新，请重新打开会话');
      }
      let targetSession=session, destination;
      if(choice!=null) {
        let target=turns.find(t=>t.parent===source.parent && t.seq===choice);
        if(!target) throw Error('未找到这个分支');
        for(let child; (child=turns.findLast(t=>t.parent===target.seq));) target=child;
        targetSession=target.session;
        const head=targetSession===session?current:(await host.lineageGet({sessionId:targetSession,limit:1})).activeEntryId;
        if(head!==target.head) await host.selectBranch({sessionId:targetSession,entry:target.head,ifActiveEntryId:head});
        destination=target;
      } else {
        const decision=s.one("SELECT ref FROM reply_links WHERE seq=? AND kind='duty_continuation'",seq);
        if(decision && text!==undefined)throw Error('职责决定只支持按原选择重试');
        next=prepareInput(resend(chat,seq,text),undefined,!!decision);
        if(decision)Object.assign(next,{dutyDecision:true,fromSuggestion:true,decisionPreview:decision.ref});
        s.run('INSERT INTO branch_edits VALUES(?,?,?,?)',chat,session,current,s.one('SELECT MAX(seq) AS seq FROM messages WHERE chat=?',chat).seq);
        if(source.parent && source.boundary) {
          await host.selectBranch({sessionId:session,entry:source.boundary,ifActiveEntryId:current});
          destination=turns.find(t=>t.seq===source.parent);
        } else {
          const {turn}=await host.resolveTurn({sessionId:session,turn:{kind:'index',index:0}});
          if(!turn) throw Error('找不到首轮输入');
          targetSession=(await host.forkSession({sessionId:session,turn:turn.ref,before:true})).session.id;
          if((await host.goalGet?.({sessionId:targetSession}))?.goal)
            await host.goalClear({sessionId:targetSession});
        }
      }
      const visible=new Set();
      for(let t=destination;t;t=turns.find(r=>r.seq===t.parent)) visible.add(t.seq);
      s.atomic(()=>{
        s.run('DELETE FROM tool_notes WHERE chat=?',chat);
        if(targetSession!==session) {
          familyFor(chat,targetSession,familyOf(session));
          bound.forget(session);bound.save(targetSession);
        }
        for(const t of turns) if(t.visible!==Number(visible.has(t.seq))) s.run('UPDATE branch_turns SET visible=? WHERE seq=?',Number(visible.has(t.seq)),t.seq);
      });
      loaded.add(targetSession);
      active.delete(chat);
      if(next) await run(next);
      return true;
    } catch(error) {
      await rollback(chat);
      throw error;
    } finally {if(active.get(chat)===task)active.delete(chat);drain(chat);changed();}
  }
  return {record,restore,navigation,change,recover};
}
