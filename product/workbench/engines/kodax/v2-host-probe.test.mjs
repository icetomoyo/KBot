import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import * as modules from 'node:module';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import test from 'node:test';

// Migration baseline only. Production needs ask-on-write, readableRoots/denyReadPaths,
// host_tool isError/defer and an afterTool redaction hook before it can switch.
test('v2 Host 可在独立目录注册本机供应商、创建会话并释放锁', async t => {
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
  let calls=0;
  const provider=createServer((_req,res)=>{calls++;res.writeHead(200,{'content-type':'application/json'});res.end('{"data":[]}');});
  provider.listen(0,'127.0.0.1');
  await once(provider,'listening');
  t.after(()=>new Promise(done=>provider.close(done)));
  const {createKodaXHost}=await import('@kodax-ai/kodax/runtime');
  const host=await createKodaXHost({home});
  let client;
  try {
    client=await host.connect({client:{name:'kbot-contract',version:'1'}});
    assert.equal(client.handshake.role,'owner');
    const custom={name:'kbot-loopback',model:'fixture',protocol:'openai',
      baseUrl:'http://127.0.0.1:'+provider.address().port+'/v1',apiKeyEnv:'KBOT_PROBE_FIXTURE'};
    const saved=await client.call('provider.custom.upsert',{requestId:'register-provider',provider:custom});
    assert.deepEqual(saved.provider,custom);
    const {session}=await client.call('session.create',{requestId:'create-session',projectRoot,title:'KBot 契约探针'});
    assert.ok(session.id);
    assert.equal((await client.call('session.get',{sessionId:session.id})).phase,'idle');
    assert.ok((await readdir(home,{recursive:true})).some(p=>basename(p)==='daemon.lock'));
  } finally {await host.close();}
  await client.closed;
  assert.ok(!(await readdir(home,{recursive:true})).some(p=>basename(p)==='daemon.lock'));
  await assert.rejects(readdir(other),{code:'ENOENT'});
  assert.deepEqual(uiImports,[]);
  assert.equal(calls,0,'注册供应商与创建空会话不应发起模型请求');
});
