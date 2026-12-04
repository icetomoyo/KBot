export async function readItem(client,sessionId,itemId,part='text'){
  let cursor;
  const chunks=[];
  do{
    const page=await client.call('item.read',{sessionId,itemId,part,...(cursor && {cursor})});
    chunks.push(page.text);
    cursor=page.nextCursor;
  }while(cursor);
  return chunks.join('');
}

export async function statsPages(client,method,sessionId){
  const items=[];
  let cursor;
  do{
    const page=await client.call(method,{sessionId,limit:500,...(cursor && {cursor})});
    items.push(...page.items);
    cursor=page.nextCursor;
  }while(cursor);
  return items;
}

export async function sessionUsage(client,sessionId,runId,onEvent,connection){
  const [{stats},requests,tools]=await Promise.all([
    client.call('stats.get',{sessionId}),statsPages(client,'stats.requests',sessionId),
    runId?statsPages(client,'stats.tools',sessionId):[],
  ]);
  let recorded=false;
  for(const request of requests){
    const own=runId?request.target.runId===runId || request.target.parentRunId===runId:request.purpose==='compaction';
    if(!own || !request.usage)continue;
    onEvent?.({type:'usage',...request.usage,requestId:request.id,stamp:request.startedAt,
      provider:connection?.hostProvider && request.provider===connection.hostProvider?connection.provider:request.provider,model:request.model,
      kind:request.purpose==='classifier'?'judge':request.purpose==='compaction'?'compact':undefined});
    recorded=true;
  }
  for(const tool of tools){
    if(tool.target.runId===runId || tool.target.parentRunId===runId)
      onEvent?.({type:'tool_usage',id:tool.id,sessionId,name:tool.name,state:tool.state,result:tool.result,stamp:tool.updatedAt});
  }
  const context=stats.contexts.findLast(c=>(!runId || c.target.runId===runId) && c.contextKind!=='child');
  if(context?.contextWindow>0)onEvent?.({type:'context_snapshot',used:context.usedTokens,limit:context.contextWindow,
    ratio:context.usedRatio,source:'host'});
  return recorded;
}
