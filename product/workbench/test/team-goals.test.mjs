import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdtemp,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {loadEngines} from '../engines/registry.mjs';
import {openStore} from '../core/store.mjs';
import {workbench} from '../core/workbench.mjs';

const call=(name,args)=>({tool_calls:[{index:0,type:'function',function:{name,arguments:JSON.stringify(args)}}]});
const done=()=>call('update_goal',{status:'complete'});
async function fixture(t,respond){
  const root=await mkdtemp(join(tmpdir(),'kbot-team-goal-')),requests=[];
  const server=createServer(async(req,res)=>{
    const chunks=[];for await(const chunk of req)chunks.push(chunk);
    const body=JSON.parse(Buffer.concat(chunks)),index=requests.push(body);
    if(index>50){res.writeHead(400).end('unexpected continued run');return;}
    const out=await respond(body,index);
    if(out.tool_calls)out.tool_calls[0].id='call_'+index;
    const frame=o=>'data: '+JSON.stringify(o)+'\n\n';
    res.writeHead(200,{'Content-Type':'text/event-stream'}).end(frame({choices:[{index:0,delta:out}]})+
      frame({choices:[{index:0,delta:{},finish_reason:out.tool_calls?'tool_calls':'stop'}]})+
      frame({choices:[],usage:{prompt_tokens:40,completion_tokens:10,total_tokens:50}})+'data: [DONE]\n\n');
  }).listen(0,'127.0.0.1');
  await once(server,'listening');
  let engines;
  const charges=[];
  async function boot(){
    engines=await loadEngines(root);
    const host=engines.get('kodax').hostSettings,charge=host.goalCharge;
    host.goalCharge=params=>{charges.push(params);return charge(params);};
    const app=workbench({root,engines});await app.ready;return app;
  }
  let app=await boot();
  const s=openStore(root);
  t.after(async()=>{await app.close();s.db.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await rm(root,{recursive:true,force:true,maxRetries:5});});
  const connection=await app.saveConnection({name:'loopback',model:'lead',protocol:'openai',baseUrl:'http://127.0.0.1:'+server.address().port,apiKey:'fixture-only'});
  app.saveBot({id:'kbot',name:'KBot',connection,model:'lead',mode:'full-access'});
  const peerConnection=await app.saveConnection({name:'specialist',model:'worker',protocol:'openai',baseUrl:'http://127.0.0.1:'+server.address().port,apiKey:'fixture-worker'});
  const worker=app.saveBot({name:'专员',connection:peerConnection,model:'worker',mode:'full-access'});
  async function wait(chat,predicate){
    for(let i=0;i<240;i++){
      const goal=await app.goalView(chat);if(await predicate(goal))return goal;await delay(25);
    }
    assert.fail(JSON.stringify({goal:await app.goalView(chat),work:s.all('SELECT bot,state,summary FROM bot_work'),requests:requests.map(b=>[b.model,b.messages.at(-1)?.role,String(b.messages.at(-1)?.content).slice(-200)]).slice(-8)}));
  }
  return {get app(){return app;},get host(){return engines.get('kodax').hostSettings;},root,s,worker,requests,charges,wait,async restart(){await app.close();app=await boot();}};
}

test('专员私聊的空会话、工具门控、预算追加、阻塞与完成',async t=>{
  let mode='ordinary';
  const f=await fixture(t,b=>{
    if(b.messages.at(-1).role==='tool' || ['ordinary','limited'].includes(mode))return {content:'本地回环答复'};
    return mode==='blocked'?call('update_goal',{status:'blocked',blocker_kind:'missing_input'}):done();
  });
  const chat=f.worker,control=(action,options)=>f.app.goalControl({chat,action,...options});
  mode='limited';
  let g=await control('start',{objective:'核查本地交付',criteria:'验收清单',tokenBudget:1});
  g=await f.wait(chat,v=>v?.status==='budget_limited' && !f.app.snapshot(chat).busyChats.includes(chat));
  assert.ok(g.tokensUsed>0);assert.equal(g.criteria,'验收清单');
  await assert.rejects(control('resume',{goalId:g.id,tokenBudget:g.tokensUsed}),/预算/);
  mode='finish';
  await control('resume',{goalId:g.id,tokenBudget:50000});
  await f.wait(chat,v=>v?.status==='complete' && !f.app.snapshot(chat).busyChats.includes(chat));
  assert.ok(f.requests.some(b=>b.tools.some(t=>t.function.name==='get_goal')));
  await control('clear',{goalId:g.id});
  mode='ordinary';await f.app.run({chat,text:'普通回合'});
  const exposed=f.requests.at(-1).tools.map(t=>t.function.name);
  assert.ok(!exposed.includes('get_goal') && !exposed.includes('update_goal'));
  mode='blocked';await control('start',{objective:'核对缺件的清单'});
  await f.wait(chat,v=>v?.status==='blocked' && !f.app.snapshot(chat).busyChats.includes(chat));
  assert.ok(f.requests.every(b=>!b.tools.some(t=>t.function.name==='create_goal')));
});

test('启动恢复拾取未落库的目标，显式恢复消费原有唤醒消息，清空旧会话仍可重开',async t=>{
  const f=await fixture(t,b=>b.messages.at(-1).role==='tool'?{content:'已完成核对'}:done());
  const chat=f.worker;
  const {session}=await f.host.command('session.create',{projectRoot:f.root,title:'目标恢复测试',policy:{tools:[]}});
  f.s.sessionBinding(chat,chat).save(session.id);
  const {goal}=await f.host.goalCreate({sessionId:session.id,objective:'核对未结案目标',tokenBudget:2000000});
  f.s.run("INSERT INTO queued_inputs(chat,payload,preview) VALUES(?,?,?)",chat,JSON.stringify({goalWake:goal.id,actor:chat,text:'核对未结案目标'}),'核对未结案目标');
  await f.restart();
  const recovered=await f.app.goalView(chat);
  assert.equal(recovered.status,'paused');assert.equal(recovered.recovered,true);assert.equal(f.requests.length,0);
  await f.app.goalControl({chat,goalId:goal.id,action:'resume'});
  await f.wait(chat,g=>g?.status==='complete' && !f.app.snapshot(chat).busyChats.includes(chat));
  assert.equal(f.requests.length,2);
  await f.host.command('session.delete',{sessionId:session.id});
  await f.restart();assert.equal(await f.app.goalView(chat),null);assert.equal(f.requests.length,2);
});

test('编辑首轮后两个分支的长程目标可独立创建与查看',async t=>{
  const f=await fixture(t,b=>b.tools.some(t=>t.function.name==='update_goal') && b.messages.at(-1).role!=='tool'?done():{content:'本地答复'});
  const chat=f.worker;
  async function start(objective){
    const g=await f.app.goalControl({chat,action:'start',objective});
    await f.wait(chat,v=>v?.status==='complete' && !f.app.snapshot(chat).busyChats.includes(chat));
    return g.id;
  }
  const original=await start('首个分支的目标'),initial=f.app.snapshot(chat).navigation;
  await f.app.changeBranch({chat,seq:initial.turns[0].seq,session:initial.session,text:'换一种检查方式'});
  assert.equal(await f.app.goalView(chat),null);
  const forked=await start('第二个分支的目标');
  assert.notEqual(forked,original);
  const fork=f.app.snapshot(chat).navigation;
  await f.app.changeBranch({chat,session:fork.session,seq:fork.turns[0].seq,choice:initial.turns[0].seq});
  assert.equal((await f.app.goalView(chat)).id,original);
});

for(const scenario of ['直接验收','暂停与重启','切换首轮分支'])test('团队异步目标在回报前休眠，'+scenario+'后只结算一次',async t=>{
  const hold=Promise.withResolvers();let lead=0,worker;
  let timedOut=false;
  const deadline=setTimeout(()=>{timedOut=true;hold.resolve();},18000);
  t.after(()=>clearTimeout(deadline));
  const f=await fixture(t,async b=>{
    if(b.model==='worker'){
      await hold.promise;
      return b.messages.at(-1).role==='tool'?{content:'专员已交付验收清单\n末项核对结果：17 条符合，2 条待复核。'}:done();
    }
    if(!b.tools.some(t=>t.function.name==='update_goal'))return {content:'独立首轮答复'};
    lead++;
    if(lead===1)return call('manage_task',{action:'assign',botId:worker,goal:'核对本批清单',autonomous:true,tokenBudget:10000});
    if(lead===2 || lead===4)return done();
    return {content:lead===3?'等待专员交付':'验收完成'};
  });
  t.after(()=>hold.resolve());worker=f.worker;
  const chat='kbot',control=(action,options)=>f.app.goalControl({chat,action,...options});
  try{
    const g=await control('start',{objective:'组织专员验收'});
    await f.wait(chat,v=>v?.status==='waiting_team' && !f.app.snapshot(chat).busyChats.includes(chat));
    assert.match(JSON.stringify(f.requests.filter(b=>b.model==='lead').at(-1).messages.at(-1)),/尚有团队工作/);
    assert.equal(lead,3);await delay(100);assert.equal(lead,3);
    const initial=f.app.snapshot(chat).navigation;
    if(scenario==='暂停与重启')await control('pause',{goalId:g.id});
    if(scenario==='切换首轮分支')await f.app.changeBranch({chat,session:initial.session,seq:initial.turns[0].seq,text:'另一种做法'});
    hold.resolve();
    await f.wait(chat,()=>f.s.one('SELECT charge_confirmed FROM bot_work WHERE goal_id=?',g.id)?.charge_confirmed);
    if(scenario==='切换首轮分支'){
      assert.equal(lead,3);
      const snapshot=f.app.snapshot(chat);
      assert.ok(!snapshot.messages.some(m=>m.body.includes('17 条符合')));
      await f.app.changeBranch({chat,session:snapshot.navigation.session,seq:snapshot.navigation.turns[0].seq,choice:initial.turns[0].seq});
    }
    if(scenario==='暂停与重启'){
      assert.equal((await f.app.goalView(chat)).status,'paused');assert.equal(lead,3);
      // Simulate a Host active at shutdown without issuing a model request.
      const row=f.s.one('SELECT session FROM goals WHERE id=?',g.id);
      const host=f.host;
      await host.goalResume({sessionId:row.session});
      await f.restart();
      const restored=await f.app.goalView(chat);
      assert.equal(restored.status,'paused');assert.equal(restored.recovered,true);assert.equal(lead,3);
      await control('resume',{goalId:g.id});
    }
    await f.wait(chat,v=>v?.status==='complete' && !f.app.snapshot(chat).busyChats.includes(chat));
    assert.equal(lead,5);
    assert.equal(timedOut,false,'并行回合不应等待专员模型返回首字');
    const wake=f.requests.filter(b=>b.model==='lead' && b.tools.some(t=>t.function.name==='update_goal'))[3];
    assert.ok(!wake.tools.some(t=>t.function.name==='manage_bot'));
    const job=f.s.one('SELECT * FROM bot_work WHERE goal_id=?',g.id);
    assert.ok(job.charged_at && job.reported && job.autonomous);assert.equal(job.sub_budget,10000);
    const used=f.s.one('SELECT SUM(tokens) AS n FROM assignment_usage WHERE work=?',job.id).n;
    assert.ok(used>0);assert.deepEqual(f.charges,[{sessionId:f.s.sessionBinding(chat,chat).get(),tokens:used}]);
    assert.match(JSON.stringify(wake.messages.at(-1)),/17 条符合，2 条待复核/);
  }finally{hold.resolve();}
});

test('普通派单等待补件时保留主目标，原单续办后只收一次回执',async t=>{
  let lead=0,sub=0,worker,job;
  const f=await fixture(t,b=>{
    if(b.model==='worker'){
      sub++;
      if(sub===1)return call('request_assignment_input',{question:'请提供批次号'});
      return {content:sub===2?'等待批次号':'清单明细'.repeat(1100)+'批次 42 中段有一项例外。'+'核对完毕'.repeat(1100)};
    }
    lead++;
    if(lead===1)return call('manage_task',{action:'assign',botId:worker,goal:'核对批次'});
    if(lead===3)return call('resume_assignment',{id:job,material:'批次 42'});
    if(lead===5)return call('manage_task',{action:'read_report',taskId:job,offset:4000});
    if(lead===6)return done();
    return {content:lead===7?'验收完成':'已交给专员'};
  });
  worker=f.worker;
  const g=await f.app.goalControl({chat:'kbot',action:'start',objective:'逐单核查'});
  const waiting=await f.wait('kbot',v=>v?.team.some(w=>w.state==='待补件') && !f.app.snapshot('kbot').busyChats.length);
  job=waiting.team[0].id;
  assert.equal(waiting.status,'waiting_team');assert.equal(lead,2);assert.equal(f.charges.length,0);
  await f.app.run({chat:'kbot',text:'用户补件：批次 42'});
  await f.wait('kbot',v=>v?.status==='complete' && !f.app.snapshot('kbot').busyChats.length);
  assert.equal(f.charges.length,1);assert.equal(lead,7);assert.equal(sub,3);
  const acceptance=f.requests.filter(b=>b.model==='lead');
  assert.doesNotMatch(JSON.stringify(acceptance[4].messages.at(-1)),/中段有一项例外/);
  assert.match(JSON.stringify(acceptance[5].messages.at(-1)),/中段有一项例外/);
  const children=f.s.all('SELECT id,autonomous,reported FROM bot_work WHERE goal_id=?',g.id);
  assert.equal(children.length,1);assert.equal(children[0].id,job);assert.equal(children[0].reported,1);assert.equal(children[0].autonomous,0);
});
