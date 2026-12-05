import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {workbench} from '../core/workbench.mjs';
import * as engine from '../engines/kodax/index.mjs';
import {observeQuestions} from '../engines/kodax/questions.mjs';

async function fixture(t,input) {
  const root=await mkdtemp(join(tmpdir(),'kbot-questions-'));
  const requests=[];
  const server=createServer(async(req,res)=>{
    const chunks=[];
    for await(const chunk of req)chunks.push(chunk);
    const request=JSON.parse(Buffer.concat(chunks));
    requests.push(request);
    const delta=requests.length===1 ? {tool_calls:[{id:'question-tool',index:0,type:'function',
      function:{name:'ask_user_question',arguments:JSON.stringify(input)}}]} : {content:'处理完成'};
    res.writeHead(200,{'content-type':'text/event-stream'});
    res.end('data: '+JSON.stringify({choices:[{index:0,delta,finish_reason:delta.tool_calls?'tool_calls':'stop'}]})+'\n\ndata: [DONE]\n\n');
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const app=workbench({root,engine});
  const connection=app.saveConnection({name:'本机测试',model:'local',protocol:'openai',
    baseUrl:'http://127.0.0.1:'+server.address().port,apiKey:'fixture-question-key'});
  app.saveBot({id:'kbot',name:'测试同事',mode:'ask-on-write',connection});
  const turn=app.run({chat:'kbot',text:'请核对仓库'});
  turn.catch(()=>{});
  t.after(async()=>{
    app.stop('kbot');await turn.catch(()=>{});await app.close();
    server.closeAllConnections();await new Promise(resolve=>server.close(resolve));
    await rm(root,{recursive:true,force:true});
  });
  for(let attempt=0;attempt<500;attempt++){
    if(requests.length)assert.ok(requests[0].tools.some(t=>t.function.name==='ask_user_question'),'私聊模型收到原生提问工具');
    const [row]=app.snapshot().questions || [];
    if(row)return {app,requests,turn,row};
    await Promise.race([delay(10),turn.then(()=>assert.fail('未展示问题，Run 已结束'))]);
  }
  assert.fail('Host 提问未送达');
}

test('私聊原生题组一次提交给原 Run，历史保存已选项、自填原文和未答项',async t=>{
  const {app,row,requests,turn}=await fixture(t,{questions:[
    {question:'范围 fixture-question-key',options:[{label:'先核对',value:'verify-remote'}]},
    {question:'说明',options:[{label:'无'}],allow_custom_input:true},
    {question:'是否发布',options:[{label:'暂缓'}]},
  ]});
  assert.equal(row.chat,'kbot');assert.equal(row.bot,'kbot');
  assert.ok(row.runId && row.sessionId && row.id);
  assert.deepEqual(row.questions[0].options,[{label:'先核对'}]);
  assert.doesNotMatch(JSON.stringify(row),/fixture-question-key|verify-remote/);
  assert.deepEqual(app.snapshot().waitingChats,['kbot']);
  assert.deepEqual(app.snapshot().questionChats,['kbot']);
  assert.equal(app.teamOverview().questions[0].id,row.id);
  assert.equal(requests.length,1);
  const input={chat:'kbot',id:row.id,answers:[{options:[0]},{options:[],text:'我有两条\n补充'},null]};
  assert.deepEqual(await app.answerQuestion(input),{status:'answered'});
  await turn;
  assert.equal(requests.length,2);
  const receipt=requests[1].messages.find(m=>m.role==='tool').content;
  assert.match(receipt,/verify-remote/);assert.match(receipt,/custom_inputs/);assert.match(receipt,/unanswered/);
  const state=app.snapshot();
  assert.deepEqual(state.questions,[]);assert.deepEqual(state.waitingChats,[]);assert.deepEqual(state.questionChats,[]);
  const history=state.messages.map(m=>m.body).join('\n');
  assert.match(history,/先核对/);assert.match(history,/我有两条\n补充/);assert.match(history,/是否发布.*跳过/s);
  assert.doesNotMatch(history,/fixture-question-key/);
  assert.deepEqual(await app.answerQuestion(input),{status:'already_resolved'});
});

test('只回答当前 Run 的指定问题，可在回执丢失后用相同请求重试',async t=>{
  const root=await mkdtemp(join(tmpdir(),'kbot-question-retry-'));
  const ready=Promise.withResolvers(),done=Promise.withResolvers(),calls=[];
  const sessionId='session-test',runId='run-test';
  const single={id:'a',sessionId,runId,kind:'question',request:{question:'多选',multiSelect:true,minSelections:0,
    maxSelections:2,default:'code-a',options:[{label:'甲',value:'code-a'},{label:'乙',value:'code-b'}]}};
  const free={id:'b',sessionId,runId,kind:'question',request:{question:'请说明',kind:'input',default:'初稿'}};
  const other={...single,id:'alien',runId:'other'};
  let rows=[single,free,other],view;
  const adapter={...engine,runTurn:async turn=>{
    turn.sessionBinding.save(sessionId);
    view=observeQuestions(turn,{async call(method,params){
      assert.equal(method,'interaction.respond');
      calls.push(params);
      rows=rows.filter(item=>item.id!==params.interactionId);view.sync(rows);
      if(calls.length===1)throw Error('连接中断');
      return {status:'answered'};
    }},sessionId,runId);
    view.sync(rows);ready.resolve();
    await done.promise;await view.close();return '已结束';
  }};
  const app=workbench({root,engine:adapter});
  const connection=app.saveConnection({name:'测试',protocol:'openai',model:'local',baseUrl:'http://127.0.0.1:1',apiKey:'example-fixture'});
  app.saveBot({id:'kbot',name:'测试 Bot',connection});
  const turn=app.run({chat:'kbot',text:'测试并发提问'});
  t.after(async()=>{done.resolve();await turn.catch(()=>{});await app.close();await rm(root,{recursive:true,force:true});});
  await Promise.race([ready.promise,turn.then(()=>assert.fail('未收到提问'))]);
  const [a,b]=app.snapshot().questions;
  assert.equal(app.teamOverview().questions.length,2);
  assert.equal(a.questions[0].options[0].recommended,true);
  assert.equal(b.questions[0].type,'text');assert.equal(b.questions[0].default,'初稿');
  assert.doesNotMatch(JSON.stringify(a),/code-a|code-b/);
  const input={chat:'kbot',id:'b',answers:[{options:[],text:' 原文\n多行 '}]};
  await assert.rejects(app.answerQuestion({...input,chat:'someone-else'}));
  await assert.rejects(app.answerQuestion(input),/连接中断/);
  assert.deepEqual(await app.answerQuestion(input),{status:'answered'});
  assert.equal(calls[1].requestId,calls[0].requestId);
  assert.deepEqual(calls[1].response,{kind:'question',answer:' 原文\n多行 '});
  assert.deepEqual(app.snapshot().questions.map(q=>q.id),['a']);
  await assert.rejects(app.answerQuestion({chat:'kbot',id:'a',answers:[{options:[0,0]}]}));
  await assert.rejects(app.answerQuestion({chat:'kbot',id:'a',answers:[{options:[0,1],text:'额外'}]}));
  const empty={chat:'kbot',id:'a',answers:[{options:[]}]};
  assert.deepEqual(await Promise.all([app.answerQuestion(empty),app.answerQuestion(empty)]),
    [{status:'answered'},{status:'already_resolved'}]);
  assert.deepEqual(calls[2].response,{kind:'question',answer:[]});
  assert.equal(calls.length,3);
  const updated={...single,id:'new',request:{...single.request,question:'新版题文'}};
  view.sync([{...updated,request:single.request}]);view.sync([updated]);
  assert.deepEqual(app.snapshot().questions.map(item=>item.questions[0].question),['新版题文']);
  view.sync([]);
  assert.deepEqual(await app.answerQuestion({...empty,id:'new'}),{status:'already_resolved'});
  view.sync([{...updated,id:'timed-out',expiresAt:Date.now()-1}]);
  assert.deepEqual(await app.answerQuestion({...empty,id:'timed-out'}),{status:'expired'});
  assert.equal(calls.length,3);
});

test('文本题的多行答案进入原生工具回执，历史隐藏凭据',async t=>{
  const {app,row,requests,turn}=await fixture(t,{kind:'input',question:'请补充说明',default:'默认说明'});
  assert.equal(row.questions[0].type,'text');
  const text=' 第一行\n第二行 fixture-question-key ';
  assert.equal((await app.answerQuestion({chat:row.chat,id:row.id,answers:[{options:[],text}]})).status,'answered');
  await turn;
  assert.match(requests[1].messages.find(m=>m.role==='tool').content,/第一行/);
  const history=app.snapshot().messages.find(m=>m.body.includes('第一行')).body;
  assert.match(history,/ 第一行\n第二行/);assert.doesNotMatch(history,/fixture-question-key/);
});

test('闭合选择拒绝自填，整组跳过使模型收到未答',async t=>{
  const {app,row,requests,turn}=await fixture(t,{question:'继续执行吗？',options:[{label:'继续',value:'continue'}],allow_custom_input:false});
  const submit=answers=>app.answerQuestion({chat:row.chat,id:row.id,answers});
  await assert.rejects(submit([{options:[],text:'其他'}]),/自填/);
  await assert.rejects(submit([{options:[2]}]),/选项/);
  assert.deepEqual(await submit([null]),{status:'unanswered'});
  await turn;
  assert.match(requests[1].messages.find(m=>m.role==='tool').content,/unanswered/);
});

test('停止后同一轮次的旧题不再投递',async t=>{
  const {app,row,requests,turn}=await fixture(t,{question:'请选一项',options:[{label:'继续'}]});
  app.stop(row.chat);
  assert.deepEqual(app.snapshot().questions,[]);
  assert.deepEqual(await app.answerQuestion({chat:row.chat,id:row.id,answers:[{options:[0]}]}),{status:'expired'});
  await assert.rejects(turn);
  assert.equal(requests.length,1);
});

test('原生提问仅提供给用户主动发起的私聊',async t=>{
  const root=await mkdtemp(join(tmpdir(),'kbot-question-scope-')),seen=[];
  const adapter={...engine,runTurn:async turn=>{
    seen.push(turn.tools.some(tool=>tool.name==='ask_user_question'));
    return '完成核对';
  }};
  const app=workbench({root,engine:adapter});
  t.after(async()=>{await app.close();await rm(root,{recursive:true,force:true});});
  const connection=app.saveConnection({name:'测试',protocol:'openai',model:'local',baseUrl:'http://127.0.0.1:1',apiKey:'local-fixture'});
  app.saveBot({id:'kbot',name:'测试 Bot',connection});
  const peer=app.saveBot({name:'核对员',connection});
  await app.run({chat:peer,text:'请检查'});
  const group=app.createGroup({title:'核对小组',members:['kbot',peer]});
  await app.run({chat:group,actor:peer,text:'检查'});
  const duty=await app.createDuty({chat:peer,bot:peer,goal:'例行核对',seconds:3600});
  await app.runDuty(duty);
  assert.deepEqual(seen,[true,false,false]);
});
