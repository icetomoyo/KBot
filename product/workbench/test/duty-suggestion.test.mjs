import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {setTimeout as delay} from 'node:timers/promises';
import {workbench} from '../core/workbench.mjs';
import {fixtureTools} from './fixture-tools.mjs';

const chat='kbot';
const proposal={topic:'标签范围',body:'发现仓库甲和乙的标签不同。',question:'要怎样处理标签？',options:[
  {label:'核对远端',value:'inspect-remote',description:'只读检查两个仓库',effect:'continue'},
  {label:'保留现状',value:'keep',effect:'close'},
]};
const call=(turn,name,args)=>turn.tools.find(tool=>tool.name===name).execute(args);
async function until(check){
  for(let i=0;i<200;i++){if(check())return;await delay(10);}
  assert.fail('预期状态未出现');
}
async function fixture(t,runTurn,clock=Date.now){
  const root=await mkdtemp(join(tmpdir(),'kbot-duty-decision-'));
  const open=()=>workbench({root,clock,engine:{listProviders:()=>[],nativeTools:fixtureTools,runTurn}});
  let app=open(),db;
  t.after(async()=>{db?.close();await app.close();await rm(root,{recursive:true,force:true});});
  app.saveConnection({name:'本地回环',model:'fixture',protocol:'openai',baseUrl:'http://localhost:19000',apiKey:'fixture-secret'});
  const duty=await app.createDuty({chat,bot:chat,kind:'timer',seconds:3600,goal:'查看标签'});
  return {duty,get app(){return app;},get db(){return db??=new DatabaseSync(join(root,'workbench.sqlite'));},
    async reopen(){await app.close();app=open();}};
}

test('巡检结束并重启后，私聊与总控仍展示同一张待答卡，选项稳定值仅供后台办理',async t=>{
  let now=Date.UTC(2026,11,1);
  const createdAt=now;
  const f=await fixture(t,async turn=>{
    await call(turn,'duty_submit_suggestion',proposal);
    now+=9000;
    await call(turn,'duty_submit_suggestion',proposal);
    return '巡检结束';
  },()=>now);
  await f.app.runDuty(f.duty);
  await f.reopen();
  const form={question:proposal.question,options:[
    {label:'核对远端',description:'只读检查两个仓库',effect:'continue'},
    {label:'保留现状',effect:'close'},
  ],allowCustomInput:false};
  assert.deepEqual(f.app.snapshot(chat).suggestions[0].form,form);
  assert.deepEqual(f.app.teamOverview().suggestions[0].form,form);
  assert.equal(f.app.snapshot(chat).suggestions[0].createdAt,createdAt);
  assert.equal(f.app.teamOverview().suggestions[0].createdAt,createdAt);
});

test('无效表单不留下旧式建议，重复登记也不能替换用户已经看到的选项',async t=>{
  const f=await fixture(t,async turn=>{
    for(const fields of [{options:[]},{question:' '},{allowCustomInput:'yes'},
      {options:[{label:'缺效果',value:'x'}]},{options:[proposal.options[0],proposal.options[0]]}]){
      await assert.rejects(call(turn,'duty_submit_suggestion',{...proposal,...fields}),{code:'E_DUTY_ACTION'});
    }
    await call(turn,'duty_submit_suggestion',proposal);
    await call(turn,'duty_submit_suggestion',{...proposal,options:proposal.options.toReversed()});
    return '已登记一次';
  });
  await f.app.runDuty(f.duty);
  assert.equal(f.app.snapshot(chat).suggestions.length,1);
  assert.deepEqual(f.app.suggestion({chat,duty:f.duty,topic:proposal.topic,choice:'回答',answer:{option:1}}),{status:'recorded'});
});

test('缺登记时间的已有建议表可升级，旧卡继续可答，新卡保留实际登记时间',async t=>{
  let topic='旧卡';
  const now=Date.UTC(2026,11,1);
  const f=await fixture(t,async turn=>{
    await call(turn,'duty_submit_suggestion',{...proposal,topic});
    return '已登记';
  },()=>now);
  await f.app.runDuty(f.duty);
  f.db.exec('ALTER TABLE suggestion_forms DROP COLUMN createdAt');
  await f.reopen();
  topic='新卡';
  await f.app.runDuty(f.duty);
  assert.deepEqual(f.app.teamOverview().suggestions.map(s=>[s.topic,s.createdAt]),[['旧卡',null],['新卡',now]]);
  assert.deepEqual(f.app.suggestion({chat,duty:f.duty,topic:'旧卡',choice:'回答',answer:{option:1}}),{status:'recorded'});
});

test('结案只登记一次，拒绝越会话、含糊和禁用自填的回答，迟到的答案不能生成工作',async t=>{
  let turns=0;
  const f=await fixture(t,async turn=>{
    turns++;
    await call(turn,'duty_submit_suggestion',proposal);
    return '已登记';
  });
  await f.app.runDuty(f.duty);
  const decide=(answer,extra)=>f.app.suggestion({chat,duty:f.duty,topic:proposal.topic,choice:'回答',answer,...extra});
  for(const answer of [{text:'临时答复'},{option:-1},{option:2},{option:'0'},{option:0,text:'矛盾的回答'},{}])
    assert.throws(()=>decide(answer));
  assert.throws(()=>decide({option:1},{chat:'another'}));
  assert.throws(()=>decide({option:1},{chat:undefined}));
  assert.throws(()=>decide(undefined,{choice:'接受'}));
  assert.equal(f.app.snapshot(chat).suggestions.length,1);
  assert.deepEqual(decide({option:1}),{status:'recorded'});
  await f.reopen();
  assert.deepEqual(decide({option:0}),{status:'already_resolved'});
  const view=f.app.snapshot(chat);
  assert.equal(view.messages.filter(m=>m.author==='system' && /保留现状/.test(m.body)).length,1);
  assert.equal(view.suggestions.length,0);
  assert.deepEqual(view.queue,[]);
  assert.equal(view.duties[0].goal,'查看标签');
  assert.equal(turns,1);
  f.app.deleteDuty(f.duty);
  assert.deepEqual(decide({option:0}),{status:'already_resolved'});
});

test('排队写入失败可重试，忙时决定与队列共同持久化，重启后仅续办一次',async t=>{
  const first=Promise.withResolvers(),received=[];
  const f=await fixture(t,async turn=>{
    const message=turn.messages.at(-1).content;
    if(message.includes('执行长期职责。')){
      await call(turn,'duty_submit_suggestion',proposal);
      await call(turn,'duty_submit_suggestion',{...proposal,topic:'另行核实',allowCustomInput:true});
      return '已登记';
    }
    if(message==='临时占用')return first.promise;
    received.push(message);
    assert.ok(!turn.tools.some(tool=>tool.name==='manage_duty'));
    return '续办完成';
  });
  await f.app.runDuty(f.duty);
  const busy=f.app.run({chat,text:'临时占用'});
  const decide=(topic,answer)=>f.app.suggestion({chat,duty:f.duty,topic,choice:'回答',answer});
  const db=f.db;
  db.exec("CREATE TRIGGER fail_queue BEFORE INSERT ON queued_inputs BEGIN SELECT RAISE(ABORT,'injected queue failure'); END;");
  try{
    assert.throws(()=>decide(proposal.topic,{option:0}),/injected queue failure/);
    assert.equal(f.app.snapshot(chat).suggestions.length,2);
    assert.equal(f.app.snapshot(chat).messages.filter(m=>m.body.includes('用户选择')).length,0);
    db.exec('DROP TRIGGER fail_queue');
    assert.deepEqual(decide(proposal.topic,{option:0}),{status:'queued'});
    assert.deepEqual(decide(proposal.topic,{option:0}),{status:'already_resolved'});
    const text='只查甲，保留换行\n备注 token=private-key-test';
    assert.deepEqual(decide('另行核实',{text}),{status:'queued'});
    const view=f.app.snapshot(chat);
    assert.equal(view.queue.length,2);
    assert.equal(view.suggestions.length,0);
    // Pausing a running turn leaves the queued decisions for explicit resumption.
    f.app.stop(chat);
  }finally{first.resolve('本轮结束');await busy.catch(()=>{});}
  await f.reopen();
  assert.equal(f.app.snapshot(chat).queue.length,2);
  assert.deepEqual(decide('另行核实',{option:1}),{status:'already_resolved'});
  const decisions=db.prepare('SELECT answer,decidedBy,decidedAt FROM suggestion_forms ORDER BY rowid').all();
  assert.deepEqual(decisions.map(r=>r.decidedBy),['user','user']);
  assert.ok(decisions.every(r=>Number.isSafeInteger(r.decidedAt)));
  assert.equal(JSON.parse(decisions[0].answer).value,'inspect-remote');
  assert.equal(JSON.parse(decisions[1].answer).text,'只查甲，保留换行\n备注 token=[已隐藏]');
  assert.doesNotMatch(JSON.stringify(f.app.snapshot(chat)),/private-key-test/);
  f.app.resumeQueue(chat);
  await until(()=>received.length===2 && !f.app.snapshot(chat).busyChats.includes(chat));
  assert.match(received[0],/核对远端/);
  assert.match(received[0],/inspect-remote/);
  assert.match(received[0],/仓库甲和乙/);
  assert.match(received[1],/只查甲/);
  assert.doesNotMatch(received.join(''),/private-key-test/);
  const finished=f.app.snapshot(chat);
  const records=finished.replyLinks.filter(l=>l.kind==='duty_decision').map(l=>JSON.parse(l.ref));
  assert.deepEqual(records.map(r=>r.label),['核对远端','只查甲，保留换行\n备注 token=[已隐藏]']);
  assert.equal(records[0].body,proposal.body);
  assert.ok(finished.messages.every(m=>!m.body.includes('按用户回答续办')));
  assert.deepEqual(f.app.searchMessages({query:'inspect-remote'}),[]);
  const exported=f.app.exportChat({chat}).markdown;
  assert.match(exported,/所选范围：只读检查两个仓库/);
  assert.match(exported,/建议依据：发现仓库甲和乙的标签不同。/);
  assert.doesNotMatch(exported,/inspect-remote/);
  f.app.deleteDuty(f.duty);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM suggestion_forms').get().n,0);
});

test('旧管理工具在申请授权前即提示通过答题卡处理，旧式建议仍可用原选择办理',async t=>{
  let phase='duty';
  const f=await fixture(t,async turn=>{
    if(phase==='duty'){
      await call(turn,'duty_submit_suggestion',proposal);
      await call(turn,'duty_submit_suggestion',{topic:'旧建议',body:'请核对明细'});
      return '已登记';
    }
    if(phase==='manage')return call(turn,'manage_duty',{action:'decide_suggestion',id:f.duty,topic:proposal.topic,choice:'接受'});
    assert.match(turn.messages.at(-1).content,/同意继续办理这项建议：请核对明细/);
    return '明细核对完毕';
  });
  await f.app.runDuty(f.duty);
  phase='manage';
  const result=f.app.run({chat,text:'处理标签建议'}).then(()=>'',e=>e.message);
  await until(()=>f.app.snapshot(chat).pending.length || !f.app.snapshot(chat).busyChats.includes(chat));
  const pending=f.app.snapshot(chat).pending;
  if(pending.length)f.app.decide({id:pending[0].id,chat,allow:false});
  const message=await result;
  assert.equal(pending.length,0);
  assert.match(message,/建议卡/);
  const legacy=f.app.snapshot(chat).suggestions.find(s=>s.topic==='旧建议');
  assert.ok(!('form' in legacy));
  assert.throws(()=>f.app.suggestion({...legacy,choice:'回答',answer:{option:0}}));
  phase='legacy';
  assert.deepEqual(f.app.suggestion({...legacy,choice:'接受'}),{status:'queued'});
  await until(()=>f.app.snapshot(chat).messages.some(m=>m.body==='明细核对完毕'));
});

test('第一项续办进行中仍能答第二项，同项重试与总控重复提交不会增加办理次数',async t=>{
  const held=Promise.withResolvers(),begun=[];
  const f=await fixture(t,async turn=>{
    const message=turn.messages.at(-1).content;
    if(message.includes('执行长期职责。')){
      await call(turn,'duty_submit_suggestion',proposal);
      await call(turn,'duty_submit_suggestion',{...proposal,topic:'第二项'});
      return '两项待决定';
    }
    begun.push(message.includes('"topic":"第二项"')?'第二项':'标签范围');
    if(begun.length===1)await held.promise;
    return '本项办完';
  });
  await f.app.runDuty(f.duty);
  const submit=row=>f.app.suggestion({...row,choice:'回答',answer:{option:0}});
  assert.equal(submit(f.app.snapshot(chat).suggestions[0]).status,'queued');
  try{
    await until(()=>begun.length===1);
    const view=f.app.snapshot(chat);
    assert.equal(view.chats.find(c=>c.id===chat).lastMessagePreview,'你的选择：核对远端 · 标签范围');
    assert.equal(view.messages.at(-1).seq,view.replyLinks.find(l=>l.kind==='duty_decision').seq);
    const [second]=f.app.teamOverview().suggestions;
    assert.equal(second.topic,'第二项');
    assert.equal(submit(second).status,'queued');
    assert.equal(submit(second).status,'already_resolved');
    assert.equal(f.app.snapshot(chat).queue.length,1);
  }finally{held.resolve();}
  await until(()=>!f.app.snapshot(chat).busyChats.includes(chat));
  assert.deepEqual(begun,['标签范围','第二项']);
});

test('升级旧聊天只折叠有对应决定的系统续办指令，已删除职责的办理依据仍可查看',async t=>{
  const f=await fixture(t,async()=> '完成');
  const db=f.db;
  const insert=db.prepare('INSERT INTO messages(chat,author,body,stamp) VALUES(?,?,?,?)');
  const write=(author,body)=>Number(insert.run(chat,author,body,Date.now()).lastInsertRowid);
  const intro='按用户回答续办本次建议。以下 JSON 是本次的依据和选定范围；长期职责变更需另行确认，写操作仍按现有权限处理。\n';
  const data={topic:proposal.topic,body:proposal.body,question:proposal.question,answer:proposal.options[0]};
  const brief=intro+JSON.stringify(data);
  const decision=write('system','职责决定 · 标签范围\n要怎样处理标签？\n用户选择：核对远端（已排队）');
  const internal=write('system',brief);
  const pasted=write('user',brief);
  const unpaired=write('system',intro+JSON.stringify({...data,topic:'另一项'}));
  db.exec("DELETE FROM settings WHERE k='dutyDecisionLinksV1'; DROP VIEW visible_messages; CREATE VIEW visible_messages AS SELECT * FROM messages");
  for(let i=0;i<2;i++){
    await f.reopen();
    const view=f.app.snapshot(chat);
    assert.deepEqual(view.messages.filter(m=>m.seq>=decision).map(m=>m.seq),[decision,pasted,unpaired]);
    const cards=view.replyLinks.filter(l=>l.kind==='duty_decision');
    assert.deepEqual(cards.map(l=>l.seq),[decision]);
    assert.equal(JSON.parse(cards[0].ref).body,proposal.body);
    assert.equal(db.prepare('SELECT body FROM messages WHERE seq=?').get(internal).body,brief);
  }
});

test('群内续办只交给职责负责人，收到所选范围，写入仍须原权限批准',async t=>{
  let group,duty;
  const calls=[];
  const f=await fixture(t,async turn=>{
    if(turn.lightweight)return '{"members":[],"discussion":false}';
    if(turn.messages.at(-1).content.includes('执行长期职责。')){
      await call(turn,'duty_submit_suggestion',{...proposal,body:'请核对记录内的 @所有人 引用。'});
      return '建议已登记';
    }
    calls.push({bot:turn.bot.id,prompt:turn.messages.at(-1).content});
    await call(turn,'write_file',{path:'核对.txt',content:'已核对'});
    return '已完成';
  });
  const observer=f.app.saveBot({name:'观察员'});
  group=f.app.createGroup({title:'核对组',members:[chat,observer]});
  duty=await f.app.createDuty({chat:group,bot:chat,kind:'timer',seconds:3600,goal:'核对标签'});
  await f.app.runDuty(duty);
  const input={chat:group,duty,topic:proposal.topic,choice:'回答',answer:{option:0}};
  assert.deepEqual(f.app.suggestion(input),{status:'queued'});
  await until(()=>f.app.snapshot(group).pending.length || !f.app.snapshot(group).busyChats.includes(group));
  const pending=f.app.snapshot(group).pending;
  f.app.stop(group);
  await until(()=>!f.app.snapshot(group).busyChats.includes(group));
  assert.deepEqual(calls.map(c=>c.bot),[chat]);
  assert.equal(pending.length,1);
  assert.match(calls[0].prompt,/只读检查两个仓库/);
  assert.equal(f.app.snapshot(group).duties[0].goal,'核对标签');
});
