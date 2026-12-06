import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {workbench} from '../core/workbench.mjs';
import * as engine from '../engines/kodax/index.mjs';

for(const outcome of ['完成','失败','停止'])test('咨询同事后'+outcome+'的轮次只投递一次补充引导', {timeout:25000}, async t=>{
  const root=await mkdtemp(join(tmpdir(),'kbot-steer-'));
  const waiting=Promise.withResolvers(), release=Promise.withResolvers(), requests=[];
  const nextRequest=Promise.withResolvers(), finishReply=Promise.withResolvers();
  let peer,retried=false;
  const server=createServer(async(req,res)=>{
    const chunks=[];
    for await(const chunk of req) chunks.push(chunk);
    if (!chunks.length) {res.writeHead(404).end();return;}
    const request=JSON.parse(Buffer.concat(chunks));
    requests.push(request);
    if(!retried && requests.length===3 && outcome==='完成') {
      nextRequest.resolve();
      await finishReply.promise;
    }
    if(!retried && requests.length>=3){
      if(outcome==='停止'){app.stop('kbot');return;}
      if(outcome==='失败'){
        res.writeHead(400,{'content-type':'application/json'}).end(JSON.stringify({error:{message:'测试失败'}}));
        return;
      }
    }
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
  const expectedGuides=outcome==='完成' ? [guidance,'最后给出摘要'] : [guidance];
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
    if(expectedGuides.length>1) {
      app.submit({chat:'kbot',text:expectedGuides[1]});
      const next=app.snapshot().queue.find(row=>!row.guiding);
      await app.steerQueued({chat:'kbot',id:next.id,run:next.steerRun});
    }
  } finally {release.resolve();}
  if(outcome==='完成'){
    try {
      await Promise.race([nextRequest.promise,turn.then(()=>assert.fail('未进入引导后的请求'))]);
      for(let i=0;i<80 && app.snapshot().guidance.length<expectedGuides.length;i++)await new Promise(resolve=>setTimeout(resolve,25));
      const live=app.snapshot();
      assert.deepEqual(live.queue,[]);
      assert.equal(live.guidance.length,expectedGuides.length);
      for(const receipt of live.guidance) {
        assert.equal(receipt.work,live.live[0].workId);
        assert.equal(receipt.reply,null);
      }
    } finally { finishReply.resolve(); }
    await turn;
  }
  else await assert.rejects(turn);
  assert.deepEqual(requests.slice(0,3).map(r=>r.model),['parent','peer','parent']);
  assert.equal(requests[2].messages.filter(m=>m.role==='user' && JSON.stringify(m.content).includes(guidance)).length,1);
  const state=app.snapshot();
  assert.deepEqual(state.queue,[]);
  assert.equal(state.messages.filter(m=>m.body===guidance).length,1);
  assert.equal(state.replyLinks.find(l=>l.kind==='guidance').seq,state.messages.find(m=>m.body===guidance).seq);
  assert.deepEqual(state.guidance.map(receipt=>state.messages.find(message=>message.seq===receipt.seq).body),expectedGuides);
  assert.ok(state.guidance.every(receipt=>receipt.reply===state.messages.at(-1).seq && receipt.work));
  if(outcome==='完成')assert.equal(requests.length,3);
  else{
    const seq=state.messages[0].seq;
    assert.deepEqual(state.retryableTurn,{seq});
    retried=true;
    const beforeRetry=requests.length;
    await app.retryTurn({chat:'kbot',seq});
    while(app.snapshot().busyChats.length)await new Promise(done=>setTimeout(done,10));
    assert.deepEqual(requests.slice(beforeRetry).map(r=>r.model),['parent']);
    assert.equal(requests.at(-1).messages.filter(m=>m.role==='user' && JSON.stringify(m.content).includes(guidance)).length,1);
    assert.deepEqual(app.snapshot().messages.map(m=>m.body),['请同事评审',guidance,'已调整方向']);
  }
});
