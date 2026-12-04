import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { openStore } from '../../core/store.mjs';
import { workspacePathGuard, workbenchPrivatePaths } from '../../core/path-policy.mjs';
import { openWorkbenchHost } from './host.mjs';

test('私聊绑定在工作台和 Host 重启后续接；同事的临时回合独立并在失败后清理', async () => {
  const root=await mkdtemp(join(tmpdir(),'kbot-host-sessions-'));
  const workspace=join(root,'bots','kbot','workspace');
  let store, host;
  try {
    await mkdir(workspace,{recursive:true});
    store=openStore(root);
    host=await openWorkbenchHost(root);
    const group=store.createGroup('讨论',['kbot']);
    assert.equal(store.sessionBinding(group,'kbot'),null);
    const direct={workspace,bot:{id:'kbot',name:'KBot'},sessionBinding:store.sessionBinding('kbot','kbot')};
    const policy={tools:[],interactions:'wait'};
    let temporary;
    const original=await host.withSession(direct,policy,async ({sessionId,resumed})=>{
      assert.equal(resumed,false);
      await assert.rejects(host.withSession(direct,policy,()=>{}),/已有回合/);
      await assert.rejects(host.withSession({...direct,sessionBinding:null},policy,async ctx=>{
        temporary=ctx.sessionId;
        assert.notEqual(temporary,sessionId);
        throw Error('模拟职责未完成');
      }),/模拟职责未完成/);
      return sessionId;
    });
    await assert.rejects(host.client.call('session.get',{sessionId:temporary}),e=>e.kodaxCode==='not_found');
    await host.close();
    host=null;
    store.db.close();
    store=openStore(root);
    direct.sessionBinding=store.sessionBinding('kbot','kbot');
    host=await openWorkbenchHost(root);
    await host.withSession(direct,policy,async ({sessionId,resumed})=>{
      assert.equal(resumed,true);
      assert.equal(sessionId,original);
    });
    await host.command('session.delete',{sessionId:original});
    await host.withSession(direct,policy,async ({sessionId,resumed})=>{
      assert.equal(resumed,false);
      assert.notEqual(sessionId,original);
    });
  } finally {
    try { await host?.close(); }
    finally {
      store?.db.close();
      await rm(root,{recursive:true,force:true,maxRetries:5});
    }
  }
});

test('v2 原生 read 支持指定的外部项目，禁止读数据库和递归搜索私有路径的祖先', {timeout:30000}, async () => {
  const root=await mkdtemp(join(tmpdir(),'kbot-host-read-'));
  const workspace=join(root,'bots','reader','workspace');
  const database=join(root,'workbench.sqlite');
  const project=join(root,'project');
  const calls=[
    ['read',{path:join(project,'fixture.txt')}],
    ['read',{path:database}],
    ['grep',{path:root,pattern:'DB_FIXTURE'}],
  ];
  const results=[];
  const requests=[];
  const server=createServer(async (req,res)=>{
    const chunks=[];
    for await (const chunk of req) chunks.push(chunk);
    const body=JSON.parse(Buffer.concat(chunks));
    requests.push(body);
    const {messages}=body;
    if (messages[0]?.content?.includes("You maintain a project's long-term memory")) {
      res.writeHead(200,{'content-type':'text/event-stream'});
      res.end('data: {"choices":[{"index":0,"delta":{"content":"done"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
      return;
    }
    const receipts=messages.filter(message=>message.role==='tool');
    const which=receipts.length;
    const done=which>=calls.length;
    const call=!done && {index:0,id:'op-'+which,type:'function',function:{name:calls[which][0],
      arguments:JSON.stringify(calls[which][1])}};
    if (done) results.push(...receipts.map(message=>message.content));
    const frame=(delta,finish_reason=null)=>'data: '+JSON.stringify({choices:[{index:0,delta,finish_reason}]})+'\n\n';
    res.writeHead(200,{'content-type':'text/event-stream'});
    res.end(frame(done?{content:'结束'}:{tool_calls:[call]})+frame({},done?'stop':'tool_calls')+'data: [DONE]\n\n');
  });
  let host;
  try {
    await mkdir(workspace,{recursive:true});
    await mkdir(project);
    await writeFile(join(project,'fixture.txt'),'WORKSPACE_FIXTURE');
    await writeFile(database,'DB_FIXTURE');
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    host=await openWorkbenchHost(root);
    const provider={name:'kbot-read-loop',model:'fixture',protocol:'openai',apiKeyEnv:'KBOT_V2_READ_FIXTURE',
      baseUrl:'http://127.0.0.1:'+server.address().port+'/v1'};
    await host.command('provider.custom.upsert',{provider});
    await host.command('provider.key.set',{provider:provider.name,key:'loopback-fixture'});
    const turn={workspace,bot:{id:'reader',name:'读者'},tools:[{name:'read'},{name:'grep'}],
      assertHostPath:(path,write,recursive)=>workspacePathGuard(workspace,workbenchPrivatePaths(root))(path,recursive)};
    await host.withSession(turn,{tools:['read','grep']},async ({client,command,sessionId})=>{
      await command('session.settings.update',{sessionId,patch:{provider:provider.name,model:'fixture',permissionMode:'full-access'}});
      const {input}=await command('input.submit',{sessionId,text:'读取项目资料 '+project});
      const {run}=await client.call('run.wait',{runId:input.runId,timeoutMs:15000});
      assert.equal(run.outcome?.status,'completed');
    });
    assert.equal(results.length,3);
    assert.match(JSON.stringify(results[0]),/WORKSPACE_FIXTURE/);
    assert.match(JSON.stringify(results[1]),/范围/);
    assert.match(JSON.stringify(results[2]),/范围/);
    assert.doesNotMatch(JSON.stringify(results),/DB_FIXTURE/);
    await host.close();
    host=null;
    assert.equal(requests.length,calls.length+1,'每个工具回执产生一次续答，收尾没有额外的记忆整理请求');
    for (const request of requests) {
      assert.deepEqual(request.tools.map(t=>t.function.name).sort(),['grep','read']);
      assert.doesNotMatch(JSON.stringify(request.messages),/The index below lists notes saved in earlier sessions|# Session evidence|You maintain a project's long-term memory/);
    }
  } finally {
    await host?.close();
    server.closeAllConnections();
    await new Promise(done=>server.close(done));
    await rm(root,{recursive:true,force:true,maxRetries:5});
  }
});

test('请求已送达供应商后临时会话异常退出，会先停止运行再释放会话', {timeout:20000}, async () => {
  const root=await mkdtemp(join(tmpdir(),'kbot-host-interrupt-'));
  const received=Promise.withResolvers();
  const server=createServer((_req,res)=>{
    res.writeHead(200,{'content-type':'text/event-stream'});
    res.flushHeaders();
    received.resolve();
  });
  let host, temporary;
  try {
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    host=await openWorkbenchHost(root);
    const provider={name:'kbot-stop-loop',model:'fixture',protocol:'openai',apiKeyEnv:'KBOT_V2_STOP_FIXTURE',
      baseUrl:'http://127.0.0.1:'+server.address().port+'/v1'};
    await host.command('provider.custom.upsert',{provider});
    await host.command('provider.key.set',{provider:provider.name,key:'loopback-fixture'});
    await assert.rejects(host.withSession({workspace:root,bot:{id:'fixture',name:'测试'}},{tools:[]},
      async ({command,sessionId})=>{
        temporary=sessionId;
        await command('session.settings.update',{sessionId,patch:{provider:provider.name,model:provider.model}});
        await command('input.submit',{sessionId,text:'合成的临时任务'});
        await received.promise;
        throw Error('模拟回合执行异常');
      }),error=>error.constructor===Error && error.message==='模拟回合执行异常');
    await assert.rejects(host.client.call('session.get',{sessionId:temporary}),e=>e.kodaxCode==='not_found');
  } finally {
    server.closeAllConnections();
    await new Promise(done=>server.close(done));
    await host?.close();
    await rm(root,{recursive:true,force:true,maxRetries:5});
  }
});
