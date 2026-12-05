import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import * as modules from 'node:module';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import test from 'node:test';

test('v2 本地 Host 隔离配置，按 Session 投递扩展调用和审批，使用保存的自定义供应商密钥', {timeout:45000}, async t => {
  const root=await mkdtemp(join(tmpdir(),'kbot-v2-probe-'));
  const home=join(root,'host'), projectRoot=join(root,'project'), other=join(root,'unused-default');
  await mkdir(projectRoot);
  const previous=process.env.KODAX_HOME;
  process.env.KODAX_HOME=other;
  t.after(async()=>{
    if(previous===undefined) delete process.env.KODAX_HOME;
    else process.env.KODAX_HOME=previous;
    await rm(root,{recursive:true,force:true,maxRetries:5});
  });
  const uiImports=[];
  const hook=modules.registerHooks?.({resolve(name,context,next){
    if(/^(ink|react|react-dom)(\/|$)/.test(name)) uiImports.push(name);
    return next(name,context);
  }});
  t.after(()=>hook?.deregister());
  const key=randomUUID(), tool='kbot_probe', requests=[], hooks=[], executions=[];
  let turn=0;
  const provider=createServer(async(req,res)=>{
    const chunks=[];
    for await(const chunk of req) chunks.push(chunk);
    const body=JSON.parse(Buffer.concat(chunks));
    requests.push({body,authenticated:req.headers.authorization==='Bearer '+key});
    const id='probe-'+turn;
    const done=body.messages.some(m=>m.tool_call_id===id);
    const delta=done ? {content:'fixture complete'} : {tool_calls:[{index:0,id,type:'function',
      function:{name:tool,arguments:JSON.stringify({turn})}}]};
    const frame=(delta,finish_reason=null)=>'data: '+JSON.stringify({choices:[{index:0,delta,finish_reason}]})+'\n\n';
    res.writeHead(200,{'content-type':'text/event-stream'});
    res.end(frame(delta)+frame({},done?'stop':'tool_calls')+'data: [DONE]\n\n');
  });
  provider.listen(0,'127.0.0.1');
  await once(provider,'listening');
  t.after(()=>new Promise(done=>{provider.closeAllConnections();provider.close(done);}));
  const {createKodaXHost}=await import('@kodax-ai/kodax/runtime');
  const host=await createKodaXHost({home,extensions:[api=>{
    api.registerTool({name:tool,description:'契约测试',sideEffect:'mutates-state',
      input_schema:{type:'object',properties:{turn:{type:'integer'}},required:['turn']},
      toClassifierInput:()=> '记录测试回合',
      handler:async(input,ctx)=>{
        executions.push({input,sessionId:ctx.sessionId,cwd:ctx.executionCwd});
        return 'fixture receipt';
      }});
    api.hook('tool:before',ctx=>{
      if(ctx.name===tool) {
        hooks.push({input:ctx.input,sessionId:ctx.sessionId,cwd:ctx.executionCwd});
        return {decision:'ask',reason:'核对探针操作'};
      }
    });
  }],permissionTimeoutMs:5000});
  let client;
  try {
    client=await host.connect({client:{name:'kbot-contract',version:'1',instanceId:'fixture'}});
    assert.equal(client.handshake.role,'owner');
    const command=(name,params)=>client.call(name,{requestId:randomUUID(),...params});
    const custom={name:'kbot-loopback',model:'fixture',protocol:'openai',
      baseUrl:'http://127.0.0.1:'+provider.address().port+'/v1',apiKeyEnv:'KBOT_PROBE_'+randomUUID().replaceAll('-','')};
    assert.deepEqual((await command('provider.custom.upsert',{provider:custom})).provider,custom);
    const saved=await command('provider.key.set',{provider:custom.name,key});
    assert.equal(saved.stored,true);
    assert.equal((await client.call('provider.key.get',{provider:custom.name})).source,'file');
    assert.ok((await readFile(join(home,'auth.json'),'utf8')).includes(key));
    const config={type:'stdio',command:process.execPath,args:['--version'],connect:'disabled'};
    assert.equal((await client.call('mcp.server.validate',{name:'fixture',config})).ok,true);
    await command('mcp.server.upsert',{name:'fixture',config});
    assert.equal((await client.call('mcp.server.get',{name:'fixture'})).config.connect,'disabled');
    const grants=await client.call('permission.grant.list',{});
    assert.deepEqual(grants.items,[]);
    await command('permission.grant.revoke',{grantId:'fixture-absent',ifRevision:grants.revision});
    const {session}=await command('session.create',{projectRoot,title:'KBot 契约探针'});
    const sessionId=session.id;
    assert.ok((await client.call('tool.list',{sessionId})).items.some(item=>item.name===tool));
    await command('session.policy.update',{sessionId,policy:{tools:[tool],interactions:'wait'}});
    await command('session.settings.update',{sessionId,patch:{provider:custom.name,model:'fixture',permissionMode:'accept-edits'}});
    assert.equal(requests.length,0);
    for(const decision of ['reject','allow_once']) {
      ++turn;
      const approvals=[], offered=[], seen=new Set();
      const observation=await client.observeSession(sessionId,{onView(view){
        for(const pending of view.interactions) {
          if(pending.kind!=='permission' || seen.has(pending.id)) continue;
          seen.add(pending.id);
          offered.push(pending.request.grantSuggestions ?? []);
          approvals.push(command('interaction.respond',{interactionId:pending.id,response:{kind:'permission',decision:{type:decision}}}));
        }
      }});
      try {
        const {input}=await command('input.submit',{sessionId,text:'probe '+turn});
        const {run}=await client.call('run.wait',{runId:input.runId,timeoutMs:15000});
        assert.equal(run.outcome?.status,'completed',JSON.stringify(run.outcome));
        await Promise.all(approvals);
        assert.equal(seen.size,1);
        assert.deepEqual(offered,[[]],'扩展主动要求的审批只授权本次调用');
        assert.equal(executions.length,decision==='reject'?0:1);
      } finally {observation.close();}
    }
    const scope=n=>({input:{turn:n},sessionId,cwd:projectRoot});
    assert.deepEqual(hooks,[scope(1),scope(2)]);
    assert.deepEqual(executions,[scope(2)]);
    assert.ok(requests.every(r=>r.authenticated));
    assert.deepEqual(requests[0].body.tools.map(t=>t.function.name),[tool]);
    assert.ok((await readdir(home,{recursive:true})).some(p=>basename(p)==='daemon.lock'));
  } finally {await host.close();}
  await client.closed;
  assert.equal(requests.length,4,'两个持久会话回合各发起两次请求，Host 收尾也不应发起记忆整理');
  for (const {body} of requests) {
    assert.deepEqual(body.tools.map(t=>t.function.name),[tool]);
    assert.doesNotMatch(JSON.stringify(body.messages),/The index below lists notes saved in earlier sessions|You maintain a project's long-term memory|# Session evidence/);
  }
  assert.ok(!(await readdir(home,{recursive:true})).some(p=>basename(p)==='daemon.lock'));
  await assert.rejects(readdir(other),{code:'ENOENT'});
  assert.deepEqual(uiImports,[]);
});

async function loopbackHost(t, respond, activate) {
  const root = await mkdtemp(join(tmpdir(), 'kbot-host-contract-'));
  let host;
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const delta = respond(JSON.parse(Buffer.concat(chunks)));
    const frame = (delta, finish_reason) => 'data: '+JSON.stringify({choices:[{index:0,delta,finish_reason}]})+'\n\n';
    res.writeHead(200, {'content-type':'text/event-stream'});
    res.end(frame(delta,null)+frame({},delta.tool_calls?'tool_calls':'stop')+'data: [DONE]\n\n');
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(async () => {
    try { await host?.close(); }
    finally {
      await new Promise(resolve => {server.closeAllConnections();server.close(resolve);});
      await rm(root,{recursive:true,force:true,maxRetries:5});
    }
  });
  const {createKodaXHost} = await import('@kodax-ai/kodax/runtime');
  host = await createKodaXHost({home:join(root,'host'),extensions:activate?[activate]:[]});
  const client = await host.connect({client:{name:'kbot-phase-four',version:'1'}});
  const query = (method,params) => client.call(method,params);
  const command = (method,params) => query(method,{...params,requestId:randomUUID()});
  const provider = {name:'fixture-only',model:'fixture',protocol:'openai',
    baseUrl:'http://127.0.0.1:'+server.address().port+'/v1',apiKeyEnv:'KBOT_TEST_ONLY'};
  await command('provider.custom.upsert',{provider});
  await command('provider.key.set',{provider:provider.name,key:'local-fixture'});
  const {session} = await command('session.create',{projectRoot:root,title:'fixture'});
  await command('session.settings.update',{sessionId:session.id,patch:{provider:provider.name,model:provider.model}});
  const say = async (sessionId,text) => {
    const {input} = await command('input.submit',{sessionId,text});
    const {run} = await query('run.wait',{runId:input.runId,timeoutMs:10000});
    assert.equal(run.outcome?.status,'completed',JSON.stringify(run.outcome));
  };
  return {query,command,say,sessionId:session.id};
}

test('ADR-097: empty session goals, completion gate, dormant continuation and charged budget recovery', {timeout:30000}, async t => {
  const requests = [], blocked = '尚有本地测试派单未结案';
  let continued = 0;
  const {sessionId,command,query,say} = await loopbackHost(t, body => {
    requests.push(body);
    if (requests.length === 1) return {tool_calls:[{index:0,id:'finish',type:'function',
      function:{name:'update_goal',arguments:'{"status":"complete"}'}}]};
    return {content:'Waiting for the specialist.'};
  }, api => {
    api.hook('goal:before-continue', () => { continued++; return false; });
    api.hook('tool:before', ({name,input}) => {
      if (name === 'update_goal' && input.status === 'complete') return blocked;
    });
  });
  await command('session.policy.update',{sessionId,policy:{tools:['update_goal','get_goal'],prompt:{kodaxGuidance:'omit'}}});
  const {goal} = await command('session.goal.create',{sessionId,objective:'Coordinate the team.',tokenBudget:500000});
  assert.equal(goal.tokensUsed,0);
  assert.equal(requests.length,0);
  await say(sessionId,'Check the results.');
  assert.equal(requests.length,2);
  assert.match(JSON.stringify(requests[1].messages),new RegExp(blocked));
  assert.ok(continued>0);
  const {goal:waiting} = await query('session.goal.get',{sessionId});
  assert.equal(waiting.status,'active');
  await command('session.goal.charge',{sessionId,tokens:500000});
  const {goal:limited} = await query('session.goal.get',{sessionId});
  assert.equal(limited.status,'budget_limited');
  assert.equal(limited.tokensUsed,waiting.tokensUsed+500000);
  const {goal:resumed} = await command('session.goal.resume',{sessionId,tokenBudget:1000000});
  assert.equal(resumed.status,'active');
  assert.equal(resumed.tokensUsed,limited.tokensUsed);
  assert.equal(requests.length,2);
});

test('Host history operations distinguish removing a turn from switching a branch', {timeout:30000}, async t => {
  const {sessionId,query,command,say} = await loopbackHost(t,()=>({content:'Local answer.'}));
  await say(sessionId,'One');
  const previous = () => query('history.resolveTurn',{sessionId,turn:{kind:'previous'}});
  assert.ok((await previous()).unavailable);
  const tree = () => query('session.lineage.get',{sessionId});
  const first = await tree();
  const {turn} = await query('history.resolveTurn',{sessionId});
  const {session:fork} = await command('session.fork',{sessionId,turn:turn.ref,before:true});
  await say(fork.id,'One again');
  assert.equal((await tree()).activeEntryId,first.activeEntryId);
  await say(sessionId,'Two');
  const before = await tree();
  await command('session.branch.select',{sessionId,entry:first.activeEntryId,ifActiveEntryId:before.activeEntryId});
  await say(sessionId,'Two again');
  const after = await tree();
  await command('session.branch.select',{sessionId,entry:before.activeEntryId,ifActiveEntryId:after.activeEntryId});
  assert.equal((await tree()).activeEntryId,before.activeEntryId);
  const originalBranch = await tree();
  const openSide = () => command('session.side.open',{sessionId});
  const {session:side} = await openSide();
  await say(side.id,'Aside');
  assert.equal((await openSide()).session.id,side.id);
  assert.deepEqual(await tree(),originalBranch);
});
