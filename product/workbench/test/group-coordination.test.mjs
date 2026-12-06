import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { workbench } from '../core/workbench.mjs';
import { fixtureTools } from './fixture-tools.mjs';

async function office(t,runTurn,emit) {
  const root=await mkdtemp(join(tmpdir(),'kbot-coordination-'));
  const open=()=>workbench({root,emit,engine:{listProviders:()=>[],nativeTools:fixtureTools,runTurn}});
  let app=open();
  t.after(async()=>{app.close();await rm(root,{recursive:true,force:true,maxRetries:3});});
  app.saveConnection({name:'fixture',model:'text',protocol:'openai',baseUrl:'http://localhost:19000',apiKey:'local-key'});
  app.saveBot({id:'kbot',name:'KBot',mode:'full-access'});
  const bot=name=>app.saveBot({name,mode:'full-access'});
  const author=bot('产品经理'),reviewer=bot('审阅员');
  const chat=app.createGroup({title:'群审阅',members:[author,reviewer]});
  return {app,chat,author,reviewer,reopen(){app.close();app=open();return app;}};
}

test('自动路由使用群主的模型；群主无可用凭据时回退到首位已配置成员',async t=>{
  const routers=[], speakers=[];
  const {app,chat,author,reviewer}=await office(t,turn=>{
    if(turn.lightweight){routers.push(turn.bot.id);return JSON.stringify({members:[author],discussion:true});}
    speakers.push(turn.bot.id);return '已回复';
  });
  app.updateGroup({id:chat,owner:reviewer});
  await app.run({chat,text:'介绍方案'});
  const unavailable=app.saveConnection({name:'备用',model:'fixture',protocol:'openai',baseUrl:'http://localhost:19001',apiKey:'fixture'});
  app.saveBot({id:reviewer,name:'审阅员',connection:unavailable});
  await app.removeKey(unavailable);
  await app.run({chat,text:'继续'});
  assert.deepEqual(routers,[reviewer,author]);
  assert.deepEqual(speakers,[author,author]);
});

test('并行发言时引导送给指定同事，另一位结束后仍能接收补充',async t=>{
  const gates=new Map(), ready=Promise.withResolvers(), deliveries=[];
  const {app,chat,author,reviewer}=await office(t,async turn=>{
    if(turn.lightweight)return JSON.stringify({members:[author,reviewer],execution:'parallel',discussion:true});
    const actor=turn.bot.id;
    const binding=turn.bindSteer({session:actor,run:'run-'+actor,
      submit:async(_,text)=>{deliveries.push([actor,text]);return {state:'submitted'};}});
    const gate=Promise.withResolvers();
    gates.set(actor,gate);
    if(gates.size===2)ready.resolve();
    await gate.promise;
    await binding.close();
    return '完成';
  });
  const running=app.run({chat,text:'分别核对'});
  try {
    await Promise.race([ready.promise,running.then(()=>assert.fail('两人未同时发言'))]);
    app.submit({chat,text:'共同补充'});
    app.submit({chat,actor:author,text:'给作者的补充'});
    let [shared,named]=app.snapshot(chat).queue;
    assert.match(shared.queueReason,/多位同事/);
    assert.equal(named.steerRun,'run-'+author);
    await app.steerQueued({chat,id:named.id,run:named.steerRun});
    app.submit({chat,text:'＠审阅员 请核对附件'});
    app.submit({chat,text:'@所有人 再看一次'});
    let [,addressed,everyone]=app.snapshot(chat).queue;
    assert.equal(addressed.steerRun,'run-'+reviewer);
    assert.equal(everyone.steerRun,undefined);
    gates.get(reviewer).resolve();
    for(let i=0;i<100 && !app.snapshot(chat).queue[0].steerRun;i++)await delay(10);
    [shared]=app.snapshot(chat).queue;
    assert.equal(shared.steerRun,'run-'+author);
    assert.equal(app.snapshot(chat).queue.find(row=>row.id===addressed.id).steerRun,undefined);
    await assert.rejects(app.steerQueued({chat,id:addressed.id,run:shared.steerRun}));
    await app.steerQueued({chat,id:shared.id,run:shared.steerRun});
    assert.deepEqual(deliveries,[[author,'给作者的补充'],[author,'共同补充']]);
  } finally {
    for(const row of app.snapshot(chat).queue)app.removeQueued({chat,id:row.id});
    for(const gate of gates.values())gate.resolve();
    await running;
  }
});

test('群内全员点名按成员 ID 去重，私聊拒绝全员芯片，Bot 回文不接力',async t=>{
  const speakers=[];
  const {app,chat,author,reviewer}=await office(t,turn=>{
    if(turn.lightweight)return JSON.stringify({members:[author],discussion:true});
    speakers.push(turn.bot.id);return '@审阅员 请看看';
  });
  const all={kind:'all',value:'all',label:'所有人'};
  assert.throws(()=>app.submit({chat:author,parts:[all]}),/仅.*群聊|只.*群聊/);
  for(const text of ['@所有人 发言','＠所有人 发言']){
    speakers.length=0;await app.run({chat,text});assert.deepEqual(speakers,[author,reviewer]);
  }
  speakers.length=0;
  app.submit({chat,parts:[all,' 和 ',{kind:'bot',value:author},' 说一下']});
  for(let n=0;n<150 && app.snapshot(chat).busyChats.includes(chat);n++)await delay(10);
  assert.deepEqual(speakers,[author,reviewer]);
  assert.deepEqual(app.snapshot(chat).messageParts.at(-1).layout[0],all);
  speakers.length=0;await app.run({chat,text:'@产品经理 单独答复'});
  assert.deepEqual(speakers,[author]);
});

test('仅明确排他评审可把被引用者留作参考，混合芯片和含糊措辞仍唤醒所有点名者',async t=>{
  const speakers=[];
  const {app,chat,author,reviewer}=await office(t,turn=>{
    if(turn.lightweight)return JSON.stringify({members:[author],discussion:true});
    speakers.push(turn.bot.id);return '完成';
  });
  for(const [text,expected] of [
    ['只让 @产品经理 评审 @审阅员 昨天写的方案',[author]],
    ['@产品经理 评审 @审阅员 昨天写的方案',[author,reviewer]],
    ['不要只让 @产品经理 评审 @审阅员 的方案',[author,reviewer]],
    ['只让 @产品经理 评审 @审阅员 的方案，双方再发言',[author,reviewer]],
  ]){
    speakers.length=0;await app.run({chat,text});assert.deepEqual(speakers,expected,text);
  }
  for(const [prefix,expected] of [['请',[author,reviewer]],['只让',[author]]]){
    speakers.length=0;
    app.submit({chat,parts:[prefix,{kind:'bot',value:author},' 评审 ＠审阅员 写的方案']});
    for(let n=0;n<150 && app.snapshot(chat).busyChats.includes(chat);n++)await delay(10);
    assert.deepEqual(speakers,expected,prefix);
  }
});

test('自动、@、下拉共享意图和工具范围，点名不能被路由换人',async t=>{
  let latest, plan, routed=0;
  const {app,chat,author,reviewer}=await office(t,turn=>{
    if(turn.lightweight){routed++;return JSON.stringify(plan);}
    assert.equal(turn.bot.id,author);
    latest=turn.tools.map(x=>x.name);
    return '完成';
  });
  for(const [entry,req] of [['自动选人',{}],['群内点名',{}],['指定成员',{actor:author}]]){
    const prefix=entry==='群内点名'?'@产品经理 ':'';
    for(const [text,discussion,write] of [['介绍上次的报告',true,false],['不要只讨论，请实际核实并修订报告',false,true]]){
      plan={members:[entry==='自动选人'?author:reviewer],discussion,noTools:false};
      await app.run({chat,...req,text:prefix+text});
      assert.ok(latest.includes('read_file'));
      assert.equal(latest.includes('write_file'),write);
      const route=JSON.parse(app.snapshot(chat).replyLinks.filter(l=>l.kind==='progress').at(-1).ref).route;
      assert.equal(route.entry,entry);
    }
  }
  await app.run({chat,text:'@产品经理 先别开工'});
  assert.deepEqual(latest,[]);assert.equal(routed,6);
});

test('群评审同层盲评、后层可见已发布意见，停止会中止全部在途成员',async t=>{
  let release,stopping=false,plan;
  const starts=[],aborted=[],events=[];
  const {app,chat,author,reviewer}=await office(t,async turn=>{
    if(turn.lightweight)return JSON.stringify(plan);
    const id=turn.bot.id;
    starts.push({id,history:JSON.stringify(turn.messages)});
    turn.onEvent({type:'plan_update',items:[{subject:'核对 '+id,status:'in_progress'}]});
    turn.onEvent({type:'tool_preamble',text:'开始核查'});
    turn.onEvent({type:'text_delta',text:'草稿 '+id});
    if(stopping) await new Promise((_,reject)=>turn.signal.addEventListener('abort',()=>{aborted.push(id);reject(turn.signal.reason);},{once:true}));
    else if(id!==last)await release.promise;
    return '公开意见 '+id;
  },e=>events.push(e));
  const last=app.saveBot({name:'汇阅',mode:'full-access'});
  app.updateGroup({id:chat,members:[author,reviewer,last]});
  async function waitFor(check){for(let i=0;i<100 && !check();i++)await delay(10);assert.ok(check());}
  plan={members:[author,reviewer,last],after:[[last,author]],execution:'parallel',discussion:true};
  release=Promise.withResolvers();
  const run=app.run({chat,text:'独立审阅后汇阅'});
  try {
    await waitFor(()=>starts.length===2);
    const live=app.snapshot(chat).live[0];
    assert.deepEqual(live.queuePlan.map(s=>[s.wave,s.status]),[[1,'running'],[1,'running'],[2,'pending']]);
    for(const slot of live.speakers){
      assert.equal(slot.progress.notes[0].text,'开始核查');
      assert.ok(events.some(e=>e.type==='plan_update' && e.workId===slot.workId && e.bot===slot.bot));
    }
  } finally {release.resolve();await run;}
  assert.equal(starts.length,3);
  assert.ok(starts.slice(0,2).every(s=>!s.history.includes('公开意见')));
  assert.ok(starts[2].history.includes('公开意见 '+author) && starts[2].history.includes('公开意见 '+reviewer));
  plan={members:[author,reviewer],execution:'sequential',discussion:true};
  starts.length=0;release=Promise.withResolvers();
  const ordered=app.run({chat,text:'依次发言'});
  await waitFor(()=>starts.length>0);
  assert.equal(starts.length,1);
  release.resolve();await ordered;
  assert.deepEqual(starts.map(s=>s.id),[author,reviewer]);
  starts.length=0;stopping=true;plan.execution='parallel';
  const interrupted=app.run({chat,text:'可停止的评审'});
  try {await waitFor(()=>starts.length===2);} finally {app.stop(chat);await assert.rejects(interrupted);}
  assert.deepEqual(aborted.sort(),[author,reviewer].sort());
});

test('并行写审批按成员独立决定，失败只跳过依赖它的分支',async t=>{
  let plan,write=true;
  const {app,chat,author,reviewer}=await office(t,async turn=>{
    if(turn.lightweight)return JSON.stringify(plan);
    if(write){
      const tool=turn.tools.find(t=>t.name==='write_file');
      await tool.execute({path:'独立交付.md',content:turn.bot.name});
    } else if(turn.bot.id===author) throw Error('资料缺失');
    return '完成 '+turn.bot.name;
  });
  app.saveBot({id:author,name:'产品经理',mode:'ask-on-write'});
  app.saveBot({id:reviewer,name:'审阅员',mode:'ask-on-write'});
  plan={members:[author,reviewer],discussion:false,execution:'parallel'};
  const run=app.run({chat,text:'请各自交付一份说明'});
  try {
    for(let i=0;i<150 && app.snapshot(chat).pending.length<2;i++)await delay(10);
    const {pending}=app.snapshot(chat);
    assert.equal(pending.length,2);
    assert.deepEqual(pending.map(p=>p.bot).toSorted(),[author,reviewer].toSorted());
    app.decide({chat,id:pending[1].id,allow:false});
    assert.deepEqual(app.snapshot(chat).pending.map(p=>p.id),[pending[0].id]);
    app.decide({chat,id:pending[0].id,allow:true});
  } finally {
    for(const card of app.snapshot(chat).pending)app.decide({chat,id:card.id,allow:false});
    await run;
  }
  write=false;
  const third=app.saveBot({name:'后续专员'}), fourth=app.saveBot({name:'独立复核'});
  app.updateGroup({id:chat,members:[author,reviewer,third,fourth]});
  plan={members:[author,reviewer,third,fourth],discussion:true,execution:'parallel',after:[[third,author],[fourth,reviewer]]};
  await app.run({chat,text:'两组分别复核前置意见'});
  const rows=app.snapshot(chat).messages.slice(-4);
  assert.ok(rows.some(m=>m.author===reviewer) && rows.some(m=>m.author===fourth));
  assert.ok(rows.some(m=>m.author==='system' && m.body.includes('后续专员 等待 产品经理')));
  assert.ok(rows.some(m=>m.author==='system' && m.body.includes('资料缺失')));
});

test('独立发言继续，依赖失败成果的成员等待，主动停止终止整轮',async t=>{
  const calls=[];
  let after=[],stop=false;
  const {app,chat,author,reviewer}=await office(t,turn=>{
    if(turn.lightweight) return JSON.stringify({members:[author,reviewer],discussion:true,after});
    calls.push(turn.bot.id);
    if(turn.bot.id===author){
      if(stop) app.stop(chat);
      turn.signal.throwIfAborted();
      throw Object.assign(Error('测试协议错误'),{code:'E_TOOL_FORMAT'});
    }
    return '独立意见';
  });
  await app.run({chat,text:'分别发表意见'});
  assert.deepEqual(calls,[author,reviewer]);
  const snapshot=app.snapshot(chat),error=snapshot.messages.find(m=>m.body.includes('测试协议错误'));
  assert.equal(JSON.parse(snapshot.replyLinks.find(l=>l.seq===error.seq&&l.kind==='progress').ref).route.stage,'模型工具调用格式');
  after=[[reviewer,author]];calls.length=0;
  await app.run({chat,text:'作者完成后审阅员复核'});
  assert.deepEqual(calls,[author]);assert.match(app.snapshot(chat).messages.at(-1).body,/等待.*前置/);
  stop=true;after=[];calls.length=0;
  await assert.rejects(app.run({chat,text:'停止中的独立任务'}));
  assert.deepEqual(calls,[author]);
});

test('群主按需只读收口，支持指定收口人、人数护栏和收口失败降级',async t=>{
  let plan,broken,summaryFails=false;
  const turns=[];
  const {app,chat,author,reviewer}=await office(t,turn=>{
    if(turn.lightweight)return JSON.stringify(plan);
    const summary=JSON.stringify(turn.messages).includes('关键分歧与待拍板项');
    turns.push([turn.bot.id,summary]);
    if(summary){
      assert.ok(!turn.tools.some(t=>['group_post','write_file','manage_task','delegate_to_bot','resume_assignment'].includes(t.name)));
      assert.equal(app.snapshot(chat).live[0].queuePlan.at(-1).role,'synthesizer');
      if(summaryFails)throw Error('模型离线');
      return '建议先试行';
    }
    if(turn.bot.id===broken)throw Error('暂时离线');
    return '独立评审意见';
  });
  const third=app.saveBot({name:'第三位',mode:'full-access'});
  app.saveBot({id:author,name:'产品经理',mode:'ask-on-write'});
  app.updateGroup({id:chat,members:[author,reviewer,third]});
  plan={members:[reviewer,third],discussion:true,synthesize:true};
  await app.run({chat,text:'@所有人 评审并汇总'});
  assert.deepEqual(turns,[[reviewer,false],[third,false],[author,true]]);
  assert.equal(app.snapshot(chat).pending.length,0);
  turns.length=0;plan.members=[author,third];plan.synthesizer=reviewer;
  await app.run({chat,text:'指定审阅员收口'});
  assert.deepEqual(turns.at(-1),[reviewer,true]);
  summaryFails=true;
  await app.run({chat,text:'再做一次评审'});
  const end=app.snapshot(chat).messages.slice(-3);
  assert.deepEqual(end.slice(0,2).map(m=>m.body),['独立评审意见','独立评审意见']);
  assert.match(end[2].body,/收口未完成/);
  summaryFails=false;
  for(const scenario of ['一人失败','单人','平行报状态']){
    turns.length=0;broken=scenario==='一人失败' && third;
    plan.members=scenario==='单人'?[author]:[author,third];
    plan.synthesize=scenario!=='平行报状态';
    await app.run({chat,text:scenario});
    assert.ok(turns.every(([,summary])=>!summary),scenario);
  }
});

test('串行末位群主兼任收口，群主模型缺失时其他成员仍可完成评审',async t=>{
  const calls=[];
  let members;
  const {app,chat,author,reviewer}=await office(t,turn=>{
    if(turn.lightweight)return JSON.stringify({members,discussion:true,synthesize:true,execution:'sequential'});
    calls.push([turn.bot.id,JSON.stringify(turn.messages).includes('关键分歧与待拍板项')]);
    return '已阅';
  });
  const third=app.saveBot({name:'工程评审'});
  app.updateGroup({id:chat,members:[author,reviewer,third]});
  members=[reviewer,third,author];
  await app.run({chat,text:'依次评审，由群主收口'});
  assert.deepEqual(calls,[[reviewer,false],[third,false],[author,true]]);
  const unavailable=app.saveConnection({name:'离线连接',model:'fixture',protocol:'openai',baseUrl:'http://localhost:19001',apiKey:'fixture'});
  app.saveBot({id:author,name:'产品经理',connection:unavailable});
  await app.removeKey(unavailable);
  members=[reviewer,third];calls.length=0;
  await app.run({chat,text:'两位专员核对材料'});
  assert.deepEqual(calls,[[reviewer,false],[third,false]]);
});

test('两人群 @所有人 请求并行评审和收口时，群主也发表独立意见',async t=>{
  const {app,chat,author,reviewer}=await office(t,turn=>{
    if(turn.lightweight)return JSON.stringify({members:[],discussion:true,execution:'parallel',synthesize:true});
    return JSON.stringify(turn.messages).includes('关键分歧与待拍板项') ? '收口结论' : '独立意见';
  });
  await app.run({chat,text:'@所有人 请各自评审，然后汇总'});
  const replies=app.snapshot(chat).messages.filter(m=>m.author!=='user');
  assert.deepEqual(replies.filter(m=>m.body==='独立意见').map(m=>m.author).toSorted(),[author,reviewer].toSorted());
  assert.equal(replies.length,3);
  assert.deepEqual([replies.at(-1).author,replies.at(-1).body],[author,'收口结论']);
});

test('只有群主时 @所有人 直接回应一次',async t=>{
  const calls=[];
  const {app,chat,author}=await office(t,turn=>{
    if(turn.lightweight)return JSON.stringify({members:[],discussion:true,synthesize:true});
    calls.push(turn.bot.id);return '已回复';
  });
  app.updateGroup({id:chat,members:[author]});
  await app.run({chat,text:'@所有人 提意见并汇总'});
  assert.deepEqual(calls,[author]);
});

test('后台两份回报由原接单人只汇总一次，包含缺项，无额外用户输入或派单',async t=>{
  const release=Promise.withResolvers();
  let summaries=0;
  const {app,author,reviewer,reopen}=await office(t,async turn=>{
    if(turn.bot.id===author) return '甲项已核实 17 台';
    if(turn.bot.id===reviewer){await release.promise;throw Error('乙项材料缺失');}
    if(!turn.tools.length){
      const prompt=turn.messages.at(-1).content;
      assert.match(prompt,/保留未核实项/);assert.match(prompt,/甲项已核实 17 台/);assert.match(prompt,/审阅员.*未完成/);
      summaries++;return '汇总：甲项 17 台，乙项待核。';
    }
    const assign=turn.tools.find(t=>t.name==='manage_task');
    for(const id of [author,reviewer]) await assign.execute({action:'assign',botId:id,goal:'分别核对',summarize:true});
    return '已分工';
  });
  await app.run({chat:'kbot',text:'两人分别核对，回来由你汇总\n保留未核实项'});
  assert.equal(summaries,0);release.resolve();
  for(let i=0;i<150 && !summaries;i++) await delay(10);
  const {messages}=app.snapshot('kbot');
  assert.equal(summaries,1);assert.equal(messages.filter(m=>m.author==='user').length,1);
  assert.equal(messages.at(-1).author,'kbot');assert.match(messages.at(-1).body,/乙项待核/);
  const reopened=reopen();await delay(25);
  assert.deepEqual(reopened.snapshot('kbot').messages,messages);
  assert.equal(reopened.snapshot('kbot').queue.length,0);assert.equal(summaries,1);
});
