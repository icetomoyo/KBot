import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {workbench} from '../core/workbench.mjs';
import * as engine from '../engines/kodax/index.mjs';

test('咨询同事时引导原 Run，下一次主 Bot 请求只收到一次补充', {timeout:25000}, async t=>{
  const root=await mkdtemp(join(tmpdir(),'kbot-steer-'));
  const waiting=Promise.withResolvers(), release=Promise.withResolvers(), requests=[];
  let peer;
  const server=createServer(async(req,res)=>{
    const chunks=[];
    for await(const chunk of req) chunks.push(chunk);
    if (!chunks.length) {res.writeHead(404).end();return;}
    const request=JSON.parse(Buffer.concat(chunks));
    requests.push(request);
    let delta;
    if(request.model==='peer') {
      waiting.resolve();await release.promise;
      delta={content:'已评审'};
    } else if(requests.length===1) delta={tool_calls:[{id:'consult',index:0,type:'function',
      function:{name:'delegate_to_bot',arguments:JSON.stringify({botId:peer,goal:'评审',material:'方案'})}}]};
    else delta={content:'已调整方向'};
    res.writeHead(200,{'content-type':'text/event-stream'});
    res.end('data: '+JSON.stringify({choices:[{index:0,delta,finish_reason:delta.tool_calls?'tool_calls':'stop'}]})+'\n\ndata: [DONE]\n\n');
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const app=workbench({root,engine});
  t.after(async()=>{
    release.resolve();await app.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));
    await rm(root,{recursive:true,force:true});
  });
  const connection=model=>app.saveConnection({name:model,model,protocol:'openai',baseUrl:'http://127.0.0.1:'+server.address().port,apiKey:'fixture'});
  app.saveBot({id:'kbot',name:'主 Bot',mode:'full-access',connection:connection('parent')});
  peer=app.saveBot({name:'评审',mode:'full-access',connection:connection('peer')});
  const turn=app.run({chat:'kbot',text:'请同事评审'}), guidance='先建群再讨论';
  try {
    await Promise.race([waiting.promise,turn.then(()=>assert.fail('没有进入同事咨询'))]);
    app.submit({chat:'kbot',text:guidance});
    const [row]=app.snapshot().queue;
    assert.ok(row.steerRun);
    const params={chat:'kbot',run:row.steerRun,id:row.id};
    await assert.rejects(app.steerQueued({...params,run:'expired'}));
    await assert.rejects(app.steerQueued({...params,chat:peer}));
    await Promise.all([app.steerQueued(params),app.steerQueued(params)]);
    assert.ok(app.snapshot().queue[0].guiding);
  } finally {release.resolve();}
  await turn;
  assert.deepEqual(requests.map(r=>r.model),['parent','peer','parent']);
  assert.equal(requests[2].messages.filter(m=>m.role==='user' && JSON.stringify(m.content).includes(guidance)).length,1);
  const state=app.snapshot();
  assert.deepEqual(state.queue,[]);
  assert.equal(state.messages.filter(m=>m.body===guidance).length,1);
  assert.equal(state.replyLinks.find(l=>l.kind==='guidance').seq,state.messages.find(m=>m.body===guidance).seq);
});
