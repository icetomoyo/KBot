import {randomUUID} from 'node:crypto';

export function questionInbox(store,changed,redact) {
  const pending=new Map();
  const recent=new Map();
  function remove(entry,status) {
    const {id,chat}=entry.view;
    if(pending.get(id)!==entry)return;
    pending.delete(id);
    recent.set(id,{chat,status});
    if(recent.size>256)recent.delete(recent.keys().next().value);
  }
  function bind(ctx,bot,{sessionId,runId}) {
    const settled=new Set(),owned=new Set(),sends=new Set();
    const withdraw=(id,stopped)=>{
      const entry=pending.get(id);
      if(entry?.view.runId!==runId)return;
      // A disappeared interaction may already have accepted our reply. Keep
      // its original request available until we receive the Host's verdict.
      if(!stopped && entry.attempt)return;
      remove(entry,stopped || entry.item.expiresAt<=Date.now()?'expired':'already_resolved');
      owned.delete(id);settled.add(id);
    };
    function sync(items) {
      if(ctx.signal.aborted)return;
      const open=new Set(items.map(item=>item.id));
      let updated=false;
      for(const id of owned)if(!open.has(id)){withdraw(id,false);updated=true;}
      for(const item of items) {
        if(settled.has(item.id))continue;
        const questions=item.questions.map(q=>({...q,
          ...Object.fromEntries(['question','header','customInputLabel','customInputPrompt','customInputDefault','default']
            .filter(key=>typeof q[key]==='string').map(key=>[key,redact(q[key])])),
          options:q.options.map(option=>({...option,label:redact(option.label),
            ...(option.description && {description:redact(option.description)})}))}));
        const view={id:item.id,chat:ctx.chat,bot,sessionId,runId,createdAt:item.createdAt,questions};
        const prior=pending.get(item.id);
        if(prior && prior.view.runId!==runId)continue;
        const entry=prior ?? {sends,settled,anchor:ctx.userSeq,signal:ctx.signal};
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
  async function answer({chat,id,answers}) {
    if(typeof chat!=='string' || typeof id!=='string')throw Error('提问标识无效。');
    const entry=pending.get(id);
    if(!entry || entry.signal.aborted) {
      const retired=recent.get(id);
      if(retired?.chat===chat)return {status:retired.status};
      const recorded=store.one("SELECT chat FROM messages JOIN reply_links USING(seq) WHERE kind='question' AND ref=?",id);
      return {status:recorded?.chat===chat?'already_resolved':'expired'};
    }
    if(entry.view.chat!==chat)throw Error('提问不属于此会话。');
    if(!entry.attempt && entry.item.expiresAt<=Date.now()){
      entry.settled.add(id);remove(entry,'expired');changed();
      return {status:'expired'};
    }
    const {response,summary}=entry.item.prepare(answers);
    const signature=JSON.stringify(response);
    if(entry.sending) {
      const result=await entry.sending;
      return result.status==='expired'?result:{status:'already_resolved'};
    }
    if(entry.attempt && entry.attempt.signature!==signature)throw Error('回执尚未确认，请重试原答案。');
    entry.attempt ??= {signature,requestId:randomUUID()};
    const send=Promise.resolve().then(async()=>{
      if(entry.signal.aborted)return {status:'expired'};
      entry.attempt.receipt ??= await entry.item.respond(entry.attempt.requestId,response);
      const {status}=entry.attempt.receipt;
      if(!['already_resolved','answered','unanswered','dismissed'].includes(status))throw Error('未知的提问回执。');
      if(status!=='already_resolved')store.atomic(()=>{
        const receipt=store.append(chat,'system','提问回执\n'+redact(summary)).lastInsertRowid;
        store.run("INSERT INTO reply_links VALUES(?,'question',?)",receipt,id);
        store.run('INSERT INTO branch_receipts VALUES(?,?,?)',receipt,entry.view.sessionId,entry.anchor);
      });
      entry.settled.add(id);remove(entry,'already_resolved');changed();
      return {status};
    }).catch(error=>{
      if(error.kodaxCode==='not_found'){
        entry.settled.add(id);remove(entry,'expired');changed();return {status:'expired'};
      }
      if(error.kodaxCode==='invalid_params')entry.attempt=null;
      throw error;
    });
    entry.sending=send;entry.sends.add(send);
    try{return await send;}finally{entry.sends.delete(send);entry.sending=null;}
  }
  return {bind,answer,list:(chat)=>[...pending.values()].map(row=>row.view).filter(row=>!chat || row.chat===chat)};
}
