import {randomUUID} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';

export function questionInbox(store,changed) {
  const pending=new Map();
  const recent=new Map();
  function remove(entry,status) {
    const {id,chat}=entry.view;
    if(pending.get(id)!==entry)return;
    pending.delete(id);
    recent.set(id,{chat,status});
    if(recent.size>256)recent.delete(recent.keys().next().value);
  }
  function bind(ctx,bot,{sessionId,runId},redact) {
    const settled=new Set(),owned=new Set(),sends=new Set();
    const withdraw=(id,stopped)=>{
      const entry=pending.get(id);
      if(entry?.view.runId!==runId)return;
      // A disappeared interaction may already have accepted our reply. Keep
      // its original request available until we receive the Host's verdict.
      if(!stopped && entry.attempt)return;
      remove(entry,stopped?'stopped':entry.item.expiresAt<=Date.now()?'expired':'already_resolved');
      owned.delete(id);settled.add(id);
    };
    function sync(items) {
      if(ctx.signal.aborted)return;
      const open=new Set(items.map(item=>item.id));
      let updated=false;
      for(const id of owned)if(!open.has(id)){withdraw(id,false);updated=true;}
      for(const item of items) {
        if(settled.has(item.id))continue;
        const prior=pending.get(item.id);
        if(prior && prior.view.runId!==runId)continue;
        const entry=prior ?? {sends,settled,anchor:ctx.userSeq,signal:ctx.signal,redact};
        const sameContent=prior && isDeepStrictEqual(prior.item.content,item.content);
        const revision=sameContent ? prior.view.revision : randomUUID();
        if(!sameContent)entry.attempt=null;
        const questions=item.questions.map(q=>({...q,
          ...Object.fromEntries(['question','header','customInputLabel','customInputPrompt','customInputDefault','default']
            .filter(key=>typeof q[key]==='string').map(key=>[key,redact(q[key])])),
          options:q.options.map(option=>({...option,label:redact(option.label),
            ...(option.description && {description:redact(option.description)})}))}));
        const view={id:item.id,chat:ctx.chat,bot,sessionId,runId,createdAt:item.createdAt,revision,questions};
        entry.item=item;entry.view=view;
        pending.set(item.id,entry);owned.add(item.id);updated=true;
      }
      if(updated)changed();
    }
    const withdrawAll=stopped=>{
      const any=owned.size;
      for(const id of owned)withdraw(id,stopped);
      if(any)changed();
    };
    const abort=()=>withdrawAll(true);
    ctx.signal.addEventListener('abort',abort,{once:true});
    return {sync,async close(){
      ctx.signal.removeEventListener('abort',abort);withdrawAll(ctx.signal.aborted);
      await Promise.allSettled([...sends]);
    }};
  }
  async function answer({chat,id,revision,answers}) {
    if(typeof chat!=='string' || typeof id!=='string')throw Error('提问标识无效。');
    const entry=pending.get(id);
    if(!entry || entry.signal.aborted) {
      const retired=recent.get(id);
      if(retired?.chat===chat)return {status:['stopped','expired'].includes(retired.status)?'expired':'already_resolved'};
      const recorded=store.one("SELECT chat FROM messages JOIN reply_links USING(seq) WHERE kind='question' AND ref=?",id);
      return {status:recorded?.chat===chat?'already_resolved':'expired'};
    }
    if(entry.view.chat!==chat)throw Error('提问不属于此会话。');
    if(!entry.attempt && entry.item.expiresAt<=Date.now()){
      entry.settled.add(id);remove(entry,'expired');changed();
      return {status:'expired'};
    }
    if(entry.view.revision!==revision)return {status:'stale'};
    const item=entry.item;
    const {response,summary}=item.prepare(answers);
    const signature=JSON.stringify(response);
    if(entry.sending) {
      await entry.sending;
      return answer({chat,id,revision,answers});
    }
    if(entry.attempt && entry.attempt.signature!==signature)throw Error('回执尚未确认，请重试原答案。');
    const attempt=entry.attempt ??= {signature,requestId:randomUUID()};
    const send=Promise.resolve().then(async()=>{
      if(entry.signal.aborted)return {status:'expired'};
      if(entry.view.revision!==revision)return {status:'stale'};
      attempt.receipt ??= await item.respond(attempt.requestId,response);
      const {status}=attempt.receipt;
      if(!['already_resolved','answered','unanswered','dismissed'].includes(status))throw Error('未知的提问回执。');
      if(status!=='already_resolved')store.atomic(()=>{
        const receipt=store.append(chat,'system','提问回执\n'+summary(entry.redact)).lastInsertRowid;
        store.run("INSERT INTO reply_links VALUES(?,'question',?)",receipt,id);
        store.run('INSERT INTO branch_receipts VALUES(?,?,?)',receipt,entry.view.sessionId,entry.anchor);
      });
      const result=status==='dismissed' ? (response.kind==='skip'?'unanswered':'already_resolved') : status;
      entry.settled.add(id);remove(entry,result);changed();
      return {status};
    }).catch(error=>{
      if(error.kodaxCode==='not_found'){
        const status=item.expiresAt<=Date.now()?'expired':'already_resolved';
        entry.settled.add(id);remove(entry,status);changed();return {status};
      }
      if(error.kodaxCode==='invalid_params' && entry.attempt===attempt)entry.attempt=null;
      throw error;
    });
    entry.sending=send;entry.sends.add(send);
    try{return await send;}finally{entry.sends.delete(send);entry.sending=null;}
  }
  return {bind,answer,list:(chat)=>[...pending.values()].map(row=>row.view).filter(row=>!chat || row.chat===chat),
    results:chat=>Array.from(recent).filter(([,row])=>row.chat===chat).map(([id,{status}])=>({id,status}))};
}
