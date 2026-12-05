import test from 'node:test';
import assert from 'node:assert/strict';
import {link,mkdir,mkdtemp,readdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {setTimeout as delay} from 'node:timers/promises';
import {workbench} from '../core/workbench.mjs';
import {fixtureTools} from './fixture-tools.mjs';
import {fixtureDocx} from './document-fixtures.mjs';

async function setup(t,runTurn,emit,clock) {
  const root=await mkdtemp(join(tmpdir(),'kbot-team-operations-'));
  const app=workbench({root,emit,clock,engine:{listProviders:()=>[],nativeTools:fixtureTools,runTurn}});
  t.after(()=>app.close());
  app.saveConnection({name:'本地测试',model:'text',protocol:'openai',baseUrl:'http://localhost:19000',apiKey:'fixture-key'});
  app.saveBot({id:'kbot',name:'KBot',mode:'full-access'});
  return {app,root};
}
const call=(turn,name,args)=>turn.tools.find(t=>t.name===name).execute(args);

test('工具在同一职责上创建、列出和替换规则，保留原规则进度并脱敏监听路径',async t=>{
  let args;
  const {app,root}=await setup(t,turn=>turn.tools.some(tool=>tool.name==='manage_duty')?call(turn,'manage_duty',args):'[静默]');
  const invoke=input=>{args=input;return app.run({chat:'kbot',text:'管理巡查规则'});};
  const at=Date.now()+86400000;
  const path=join(root,'fixture-key','收件箱');
  const id=await invoke({action:'create',goal:'更新消息简报',triggers:[
    {kind:'schedule',frequency:'weekly',weekdays:[3,1],times:['14:00','10:00']},
    {kind:'watch',path,marker:'伪造指纹'},{kind:'once',at,firedAt:1,due:1}
  ]});
  const [listed]=JSON.parse(await invoke({action:'list'}));
  assert.equal(listed.id,id);
  assert.deepEqual(listed.triggers[0].times,['10:00','14:00']);
  assert.deepEqual(listed.triggers[0].weekdays,[1,3]);
  assert.ok(!listed.triggers[1].path.includes('fixture-key'));
  assert.notEqual(listed.triggers[1].marker,'伪造指纹');
  assert.equal(listed.triggers[2].due,at);
  assert.equal(listed.triggers[2].firedAt,undefined);
  await invoke({action:'update',id,triggers:[
    listed.triggers[0],{kind:'timer',seconds:7200,window:{start:'10:00',end:'18:00',weekdays:[1,3]}},listed.triggers[1]
  ]});
  const [updated]=app.snapshot().duties;
  assert.equal(updated.id,id);
  assert.deepEqual(updated.triggers[0],listed.triggers[0]);
  assert.deepEqual(updated.triggers[1].window,{start:'10:00',end:'18:00',weekdays:[1,3]});
  // The redacted list can be reused for editing without redirecting a retained watch.
  await mkdir(join(root,'fixture-key'));
  await writeFile(path,'新消息');
  await app.tick();
  assert.notEqual(app.snapshot().duties[0].triggers[2].marker,listed.triggers[1].marker);
  await invoke({action:'update',id,kind:'once',at});
  assert.deepEqual(app.snapshot().duties[0].triggers.map(t=>[t.kind,t.due]),[['once',at]]);
  await assert.rejects(invoke({action:'create',goal:'还没指定规则'}),/kind.*triggers/);
});
async function until(check) {
  for(let i=0;i<200;i++) {if(check()) return;await delay(10);}
  assert.fail('超时未达到预期状态');
}

test('工具新建核对启用职责的目标与任一重叠日历规则，用户可明确要求另建',async t=>{
  let args;
  const {app}=await setup(t,turn=>call(turn,'manage_duty',args));
  const invoke=input=>{args=input;return app.run({chat:'kbot',text:'设置定期汇报'});};
  const base={action:'create',goal:'库存 Ａ  简报',triggers:[{kind:'timer',seconds:7200},
    {kind:'schedule',frequency:'weekdays',times:['10:00','14:00']}]};
  const first=await invoke(base);
  const conflicting={action:'create',goal:'检查消息',kind:'schedule',frequency:'weekly',weekdays:[2,6],times:['14:00','18:00']};
  const collision={code:'E_DUTY_ACTION',message:/manage_duty.*list.*update.*separate/};
  await assert.rejects(invoke(conflicting),collision);
  await assert.rejects(invoke({...conflicting,goal:'库存 a 简报',times:['07:30']}),collision);
  await assert.rejects(invoke(base),collision);
  const weekend=await invoke({...conflicting,weekdays:[6]});
  assert.notEqual(first,weekend);
  assert.notEqual(await invoke({...base,separate:true}),first);
  for(const row of app.snapshot().duties) await invoke({action:'pause',id:row.id});
  assert.notEqual(await invoke(base),first);
});

test('新建多触发职责时，审批同时呈现负责人、目标与每条规则',async t=>{
  let owner;
  const firstAt=+new Date(2099,10,5,12,0);
  const {app}=await setup(t,turn=>call(turn,'manage_duty',{action:'create',botId:owner,goal:'值班汇报',triggers:[
    {kind:'schedule',frequency:'weekdays',times:['10:00','16:00']},
    {kind:'timer',seconds:3600,firstAt,window:{start:'10:00',end:'18:00'}}
  ]}));
  app.saveBot({id:'kbot',name:'KBot',mode:'ask-on-write'});
  owner=app.saveBot({name:'值班员',mode:'ask-on-write'});
  const creating=app.run({chat:'kbot',text:'为值班员新增职责'});
  await until(()=>app.snapshot().pending.length);
  const pending=app.snapshot().pending[0];
  app.decide({chat:'kbot',id:pending.id,allow:true});
  await creating;
  assert.match(pending.detail.target,/值班员.*值班汇报.*工作日 10:00、16:00.*10:00–18:00 每 1 小时/);
  assert.match(pending.detail.target,/2099.*11.*05.*12:00/);
});

test('周期时段共用槽位时提示原地修改，跨夜时段以开始日计，错开相位可共存',async t=>{
  let args;
  const {app}=await setup(t,turn=>call(turn,'manage_duty',args));
  const create=(goal,start,end,weekdays)=>{
    args={action:'create',goal,kind:'timer',seconds:7200,window:{start,end,weekdays}};
    return app.run({chat:'kbot',text:'安排 '+goal});
  };
  await create('夜班交接','22:00','06:00',[6]);
  await assert.rejects(create('周日清晨','04:00','08:00',[0]),{code:'E_DUTY_ACTION'});
  await create('错开一小时','05:00','09:00',[0]);
  assert.equal(app.snapshot().duties.length,2);
});

test('审批后新建职责按单次、日历与不同周期的实际槽位拦截',async t=>{
  let args;
  const {app}=await setup(t,turn=>call(turn,'manage_duty',args));
  const create=(goal,rule)=>{
    args={action:'create',goal,triggers:[rule]};
    return app.run({chat:'kbot',text:'安排 '+goal});
  };
  const day=new Date();
  day.setDate(day.getDate()+1);
  day.setHours(10,0,0,0);
  const at=+day,collision={code:'E_DUTY_ACTION'};
  const daily=await create('每日简报',{kind:'schedule',frequency:'daily',times:['10:00']});
  await assert.rejects(create('明早核对',{kind:'once',at}),collision);
  await create('错开一秒',{kind:'once',at:at+1000});
  app.toggleDuty({id:daily,enabled:false});
  const window=(start,end,seconds)=>({kind:'timer',seconds,window:{start,end}});
  const interval=await create('早班间隔',window('10:00','11:00',1200));
  await assert.rejects(create('早班一次',{kind:'once',at:at+2400000}),collision);
  await assert.rejects(create('十点四十交班',window('10:10','11:10',1800)),collision);
  const offset=await create('同窗无共同槽位',window('10:10','10:35',1800));
  await assert.rejects(create('日历交班',{kind:'schedule',frequency:'daily',times:['10:20']}),collision);
  app.toggleDuty({id:interval,enabled:false});
  app.toggleDuty({id:offset,enabled:false});
  const fixed=await create('固定相位',{kind:'timer',seconds:1200,firstAt:at});
  await assert.rejects(create('共同相位',{kind:'timer',seconds:1800,firstAt:at+600000}),collision);
  await assert.rejects(create('固定相位提醒',{kind:'once',at:at+1200000}),collision);
  await assert.rejects(create('固定间隔日历交班',{kind:'schedule',frequency:'daily',times:['10:20']}),collision);
  await create('相位错开',{kind:'timer',seconds:1800,firstAt:at+1000*7});
  assert.ok(fixed);
});

test('跨夏令时固定间隔按实际时刻核对日历和时段规则',async t=>{
  const original=process.env.TZ;
  process.env.TZ='America/New_York';
  t.after(()=>{if(original===undefined) delete process.env.TZ; else process.env.TZ=original;});
  let args;
  const now=+new Date(2026,2,7,8),firstAt=+new Date(2026,2,7,9);
  const {app}=await setup(t,turn=>call(turn,'manage_duty',args),undefined,()=>now);
  const create=(goal,rule)=>{
    args={action:'create',goal,triggers:[rule]};
    return app.run({chat:'kbot',text:'安排 '+goal});
  };
  const id=await create('固定二十四小时',{kind:'timer',seconds:86400,firstAt});
  assert.equal(firstAt+86400000,+new Date(2026,2,8,10));
  await assert.rejects(create('每天十点',{kind:'schedule',frequency:'daily',time:'10:00'}),{code:'E_DUTY_ACTION'});
  await assert.rejects(create('周日十点交接',{kind:'timer',seconds:7200,window:{start:'10:00',end:'11:00',weekdays:[0]}}),{code:'E_DUTY_ACTION'});
  app.toggleDuty({id,enabled:false});
  await create('每七天周六交接',{kind:'timer',seconds:7*86400,firstAt});
  await create('周日十点无交集',{kind:'schedule',frequency:'weekly',weekdays:[0],time:'10:00'});
});

test('远期夏令时交集验证后续同余候选的实际季节',async t=>{
  const original=process.env.TZ;
  process.env.TZ='America/New_York';
  t.after(()=>{if(original===undefined) delete process.env.TZ; else process.env.TZ=original;});
  let args;
  const firstAt=+new Date(2026,0,31,9),interval=350*86400000;
  const {app}=await setup(t,turn=>call(turn,'manage_duty',args),undefined,()=>firstAt-3600000);
  const create=(goal,rule)=>{
    args={action:'create',goal,triggers:[rule]};
    return app.run({chat:'kbot',text:'安排 '+goal});
  };
  const rolling=await create('每五十周',{kind:'timer',seconds:interval/1000,firstAt});
  assert.deepEqual([0,1,2,3,4,5].map(i=>new Date(firstAt+i*interval).getHours()),[9,9,9,9,9,9]);
  assert.equal(firstAt+6*interval,+new Date(2031,10,1,10));
  await assert.rejects(create('周六十点',{kind:'schedule',frequency:'weekly',weekdays:[6],time:'10:00'}),{code:'E_DUTY_ACTION'});
  const other=await create('周六十点零一分',{kind:'schedule',frequency:'weekly',weekdays:[6],time:'10:01'});
  app.toggleDuty({id:rolling,enabled:false});app.toggleDuty({id:other,enabled:false});
  // The apparent UTC match repeats every 400 years in January, when New York
  // is still on standard time. A sampled daylight offset alone proves nothing.
  const step=563517;
  assert.equal(firstAt+step*(604800000/27),+new Date(2426,0,31,9));
  await create('冬季固定相位',{kind:'timer',seconds:step/1000,firstAt});
  await create('实时时刻始终错开',{kind:'schedule',frequency:'weekly',weekdays:[6],time:'10:00'});
});

test('固定偏移时区仍能识别三年后才首次相遇的周排程',async t=>{
  const original=process.env.TZ;
  process.env.TZ='Asia/Shanghai';
  t.after(()=>{if(original===undefined) delete process.env.TZ; else process.env.TZ=original;});
  let args;
  const firstAt=+new Date(2026,2,7,9),year=365*86400000;
  const {app}=await setup(t,turn=>call(turn,'manage_duty',args),undefined,()=>firstAt-3600000);
  const create=(goal,rule)=>{
    args={action:'create',goal,triggers:[rule]};
    return app.run({chat:'kbot',text:'安排 '+goal});
  };
  await create('每365天',{kind:'timer',seconds:year/1000,firstAt});
  assert.deepEqual([0,1,2,3].map(i=>new Date(firstAt+i*year).getDay()),[6,0,1,2]);
  await assert.rejects(create('周二九点',{kind:'schedule',frequency:'weekly',weekdays:[2],time:'09:00'}),{code:'E_DUTY_ACTION'});
  await assert.rejects(create('周二八点半起每半小时',{kind:'timer',seconds:1800,window:{start:'08:30',end:'10:00',weekdays:[2]}}),{code:'E_DUTY_ACTION'});
  await create('周二十点',{kind:'schedule',frequency:'weekly',weekdays:[2],time:'10:00'});
});

test('私聊查群、转发交付、群内点名回应，回看附件并限制非成员和递归通知',async t=>{
  let reviewer, outsider, group, other, file, phase='write', shared='';
  const {app,root}=await setup(t,async turn=>{
    if(turn.bot.id===reviewer){
      assert.equal(turn.tools.some(tool=>tool.name==='group_post'),false);
      const copies=JSON.parse(await call(turn,'inspect_work',{scope:'deliverables'}));
      assert.equal(copies.length,1);
      shared=copies[0].path;
      const read=JSON.parse(await call(turn,'read_file',{path:shared}));
      return '已核实 '+read.text;
    }
    if(phase==='write') {await call(turn,'write_file',{path:file,content:'合成货号 731'});return '报告已准备好';}
    if(phase==='notify') {
      await assert.rejects(call(turn,'group_post',{group,text:'无效收件人',notifyMembers:[outsider]}));
      return call(turn,'group_post',{group,text:'请核实报告中的货号',file,notifyMembers:[reviewer,reviewer]});
    }
    if(phase==='read') return call(turn,'manage_group',{action:'read_recent',group,limit:2});
    return call(turn,'manage_group',{action:'read_recent',group:other});
  });
  reviewer=app.saveBot({name:'复核员',mode:'full-access'});outsider=app.saveBot({name:'外部同事'});
  group=app.createGroup({title:'核验组',members:['kbot',reviewer]});
  other=app.createGroup({title:'其他组',members:[outsider,reviewer]});
  file=join(root,'核验报告.md');
  await app.run({chat:'kbot',text:'准备核验报告'});
  phase='notify';await app.run({chat:'kbot',text:'转给核验组，请复核员核实货号'});
  await until(()=>app.snapshot(group).messages.some(m=>m.author===reviewer));
  assert.notEqual(shared,file);
  assert.deepEqual(app.snapshot(group).messages.map(m=>m.author),['kbot',reviewer]);
  app.saveBot({id:'kbot',name:'KBot',mode:'ask-on-write'});
  phase='read';
  const rows=JSON.parse(await app.run({chat:'kbot',text:'核验组最新讨论'}));
  assert.deepEqual(rows.map(m=>m.body),['请核实报告中的货号','已核实 合成货号 731']);
  assert.deepEqual(rows[0].attachments,['核验报告.md']);
  phase='outside';
  await assert.rejects(app.run({chat:'kbot',text:'查另一个组'}),/未加入/);
});

for (const includeMain of [false,true]) test('专员建群共享 Markdown 与 Word，并发评审后回看'+(includeMain?'主 Bot':'建群者')+'收口',async t=>{
  let writer, reviewers, group, phase='prepare';
  const responses=[],started=new Set();
  const {app,root}=await setup(t,async turn=>{
    if (phase==='foreign') {
      await call(turn,'write_file',{path:join(root,'bots',writer,'workspace','其他私聊.md'),content:'私聊资料'});
      return '已写入';
    }
    if (turn.group && turn.bot.id===(includeMain?'kbot':writer)) {
      const input=JSON.stringify(turn.messages);
      assert.ok(input.includes('研发意见') && input.includes('测试意见') && input.includes('关键分歧与待拍板项'));
      assert.ok(!turn.tools.some(t=>['write_file','manage_task','group_post'].includes(t.name)));
      const files=JSON.parse(await call(turn,'inspect_work',{scope:'deliverables'}));
      const doc=files.find(file=>file.path.endsWith('.docx'));
      assert.match(await call(turn,'read_document',{path:doc.path}),/两处签名/);
      assert.throws(()=>turn.assertHostPath(doc.path,true),/只可读取|只读|写/);
      return '一致建议：核实签名再提交';
    }
    if (turn.group) {
      started.add(turn.bot.id);
      await until(()=>started.size===2);
      const prompt=turn.messages.findLast(m=>typeof m.content==='string' && m.content.includes('群内共享附件')).content;
      assert.ok(!prompt.includes(join(root,'bots',writer)));
      assert.ok(!turn.tools.some(t=>['group_post','write_file','delegate_to_bot'].includes(t.name)));
      const copies=[...prompt.matchAll(/^(说明\.md|正式稿\.docx) — (.+)$/gm)].map(m=>m[2].trim());
      assert.equal(copies.length,2);
      assert.ok(copies.every(path=>path.startsWith(join(root,'shared-files',group))));
      assert.match(await call(turn,'read_file',{path:copies[0]}),/试行三周/);
      assert.match(await call(turn,'read_document',{path:copies[1]}),/两处签名/);
      responses.push(turn.bot.id);
      return turn.bot.name+'意见：核实两处签名';
    }
    if (phase==='read') return call(turn,'manage_group',{action:'read_recent',group});
    if (phase==='prepare') {
      await call(turn,'write_file',{path:'说明.md',content:'试行三周'});
      await writeFile(join(turn.workspace,'正式稿.docx'),await fixtureDocx('两处签名'));
      return '已完成两份材料';
    }
    if (phase==='no-summary') return call(turn,'group_post',{group,text:'仅请各自评审',files:['说明.md','正式稿.docx'],notifyMembers:reviewers,summarize:false});
    const roster=await call(turn,'team_roster',{});
    for (const reviewer of reviewers) assert.ok(roster.includes(reviewer));
    group=await call(turn,'manage_group',{action:'create',title:'交付核查小组',members:includeMain?['kbot',...reviewers]:reviewers});
    const post={group,text:'请核查说明和正式稿',notifyMembers:reviewers};
    for (const path of ['缺失.md','其他私聊.md','.private/缓存.md','硬链接.md',join(root,'组外文档.md')]) {
      await assert.rejects(call(turn,'group_post',{...post,files:['说明.md',path]}),{code:'E_GROUP_ACTION'});
      assert.deepEqual(await readdir(join(root,'shared-files',group)),[]);
      assert.deepEqual(app.snapshot(group).messages,[]);
      assert.deepEqual(app.snapshot(group).queue,[]);
    }
    return call(turn,'group_post',{...post,file:'说明.md',files:[join(turn.workspace,'说明.md'),'正式稿.docx']});
  });
  writer=app.saveBot({name:'技术作者',mode:'full-access'});
  if (includeMain) app.saveBot({id:'kbot',name:'KBot',mode:'ask-on-write'});
  reviewers=['研发','测试'].map(name=>app.saveBot({name,mode:'full-access'}));
  await app.run({chat:writer,text:'准备说明和定稿'});
  const workspace=join(root,'bots',writer,'workspace');
  await writeFile(join(root,'组外文档.md'),'组外');
  await mkdir(join(workspace,'.private'));
  await writeFile(join(workspace,'.private','缓存.md'),'缓存');
  await link(join(root,'组外文档.md'),join(workspace,'硬链接.md'));
  phase='foreign';await app.run({chat:reviewers[0],text:'保存其他会话材料'});
  phase='post';
  const receipt=await app.run({chat:writer,text:'建群请两位同事评审'});
  assert.match(receipt,/交付核查小组.*研发、测试.*无需再调用 delegate_to_bot/);
  await until(()=>app.snapshot(group).messages.length===4);
  assert.deepEqual(responses.toSorted(),reviewers.toSorted());
  const snapshot=app.snapshot(group);
  assert.equal(snapshot.messages[0].author,writer);
  assert.equal(snapshot.messages.at(-1).author,includeMain?'kbot':writer);
  assert.deepEqual(snapshot.messages.slice(1,-1).map(m=>m.author).toSorted(),reviewers.toSorted());
  const files=snapshot.replyLinks.filter(l=>l.kind==='files');
  assert.equal(files.length,2);
  assert.ok(files.every(l=>l.seq===snapshot.messages[0].seq));
  assert.equal(snapshot.files.length,2);
  phase='read';
  const discussion=JSON.parse(await app.run({chat:writer,text:'大家怎么说？'}));
  assert.equal(discussion.at(-1).body,'一致建议：核实签名再提交');
  assert.deepEqual(discussion.slice(1,-1).map(m=>m.body).toSorted(),['研发意见：核实两处签名','测试意见：核实两处签名'].toSorted());
  assert.deepEqual(discussion[0].attachments.sort(),['正式稿.docx','说明.md']);
  phase='no-summary';started.clear();
  await app.run({chat:writer,text:'再发一份，仅请各自评审'});
  await until(()=>app.snapshot(group).messages.length>=7 && !app.snapshot(group).busyChats.includes(group));
  assert.deepEqual(app.snapshot(group).messages.slice(5).map(m=>m.author).toSorted(),reviewers.toSorted());
});

test('职责立即试跑在负责人会话串行执行，包括本轮自己试跑；直接私聊可处理建议',async t=>{
  let owner, ownDuty, otherDuty, phase='run-other';
  const runs=[];
  const {app}=await setup(t,async turn=>{
    if(turn.messages.some(m=>typeof m.content==='string' && m.content.startsWith('执行长期职责。'))){
      runs.push(turn.bot.id);
      assert.ok(!turn.tools.some(t=>t.name==='manage_duty'));
      return JSON.stringify({report:'巡查已核实',suggestion:{topic:'状态复查',body:'请检查合成异常'}});
    }
    if(phase==='list') return call(turn,'manage_duty',{action:'list'});
    if(phase==='decide') return call(turn,'manage_duty',{action:'decide_suggestion',id:otherDuty,topic:'状态复查',choice:'忽略'});
    const id=phase==='run-other'?otherDuty:ownDuty;
    await call(turn,'manage_duty',{action:'run_now',id});
    await call(turn,'manage_duty',{action:'run_now',id});
    return '已排队试跑';
  });
  owner=app.saveBot({name:'巡查员',mode:'full-access'});
  otherDuty=await app.createDuty({bot:owner,chat:owner,kind:'timer',seconds:3600,goal:'巡查专员资料'});
  ownDuty=await app.createDuty({bot:'kbot',chat:'kbot',kind:'timer',seconds:3600,goal:'巡查本人资料'});
  await app.run({chat:'kbot',text:'让巡查员先跑一次'});
  await until(()=>app.snapshot(owner).suggestions.length);
  phase='list';const duties=JSON.parse(await app.run({chat:'kbot',text:'核对待决定建议'}));
  assert.equal(duties.find(d=>d.id===otherDuty).suggestions[0].topic,'状态复查');
  phase='decide';await app.run({chat:'kbot',text:'忽略该建议'});
  assert.equal(app.snapshot(owner).suggestions.length,0);
  phase='run-own';await app.run({chat:'kbot',text:'现在试跑本人职责'});
  await until(()=>app.snapshot().suggestions.length);
  assert.deepEqual(runs,[owner,'kbot']);
});

test('任务状态和取消绑定到具体排队派单或在途回合，阻止自停',async t=>{
  let owner, phase='assign', assigned, started=false;
  const {app}=await setup(t,async turn=>{
    if(turn.bot.id===owner){
      started=true;
      await new Promise((_,reject)=>turn.signal.addEventListener('abort',()=>reject(Error('已停止')),{once:true}));
    }
    if(phase==='assign'){
      assigned=JSON.parse(await call(turn,'manage_task',{action:'assign',botId:owner,goal:'独立复核'})).id;
      const state=JSON.parse(await call(turn,'manage_task',{action:'status'}));
      assert.equal(state.tasks.find(t=>t.taskId===assigned).status,'排队中');
      return call(turn,'manage_task',{action:'cancel',taskId:assigned});
    }
    if(phase==='run') return call(turn,'manage_task',{action:'assign',botId:owner,goal:'第二件独立任务'});
    const state=JSON.parse(await call(turn,'manage_task',{action:'status'}));
    assert.equal(state.tasks.find(t=>t.taskId===assigned).status,'进行中');
    await assert.rejects(call(turn,'manage_task',{action:'cancel',chatId:'kbot'}),/不能停止/);
    return call(turn,'manage_task',{action:'cancel',taskId:assigned});
  });
  owner=app.saveBot({name:'复核员',mode:'full-access'});
  const removed=JSON.parse(await app.run({chat:'kbot',text:'先派出再撤回'}));
  assert.equal(removed.status,'已取消');assert.equal(started,false);
  phase='run';assigned=JSON.parse(await app.run({chat:'kbot',text:'派发第二件任务'})).id;
  await until(()=>started);
  phase='stop';const stopped=JSON.parse(await app.run({chat:'kbot',text:'停掉第二件任务'}));
  assert.equal(stopped.status,'已请求停止');
  await until(()=>!app.snapshot().busyChats.includes(owner));
});

test('等待补件的派单可以撤回，之后不会继续列为待处理',async t=>{
  let owner, assigned, phase='assign';
  const {app}=await setup(t,async turn=>{
    if(turn.bot.id===owner) {
      await call(turn,'request_assignment_input',{question:'请提供收货单'});
      return '待核对';
    }
    if(phase==='assign') return call(turn,'manage_task',{action:'assign',botId:owner,goal:'检查收货单'});
    const {tasks}=JSON.parse(await call(turn,'manage_task',{action:'status'}));
    if(phase==='cancel'){
      assert.equal(tasks.find(t=>t.taskId===assigned).status,'待补件');
      return call(turn,'manage_task',{action:'cancel',taskId:assigned});
    }
    assert.deepEqual(tasks,[]);
    assert.ok(!turn.tools.some(t=>t.name==='resume_assignment'));
    return '核对完毕';
  });
  owner=app.saveBot({name:'收货员',mode:'full-access'});
  assigned=JSON.parse(await app.run({chat:'kbot',text:'交给收货员'})).id;
  await until(()=>app.snapshot().messages.some(m=>m.body.includes('请提供收货单')));
  assert.deepEqual(app.snapshot('kbot').waitingInput,['kbot']);
  phase='cancel';await app.run({chat:'kbot',text:'不必补件，撤回'});
  assert.deepEqual(app.snapshot('kbot').waitingInput,[]);
  phase='list';await app.run({chat:'kbot',text:'核对待处理清单'});
});

test('职责忙时试跑只执行获准的版本，改完再试跑可以重新入队',async t=>{
  let id;
  const runs=[];
  const {app}=await setup(t,async turn=>{
    const last=String(turn.messages.at(-1).content);
    if(last.startsWith('执行长期职责。')) {runs.push(last);return '本次核对完成';}
    await call(turn,'manage_duty',{action:'run_now',id});
    await call(turn,'manage_duty',{action:'update',id,goal:'检查新版装箱单'});
    await call(turn,'manage_duty',{action:'run_now',id});
    return '新版已排队';
  });
  id=await app.createDuty({bot:'kbot',chat:'kbot',kind:'timer',seconds:3600,goal:'检查旧版装箱单'});
  await app.run({chat:'kbot',text:'改为新版并重新试跑'});
  await until(()=>app.snapshot().messages.some(m=>m.body==='本次核对完成'));
  assert.equal(runs.length,1);
  assert.match(runs[0],/检查新版装箱单/);
  assert.ok(app.snapshot().messages.some(m=>m.body.includes('原试跑已取消')));
});

test('职责编辑审批列明多条规则，副规则变更使待批准编辑与排队试跑失效',async t=>{
  let id,phase='edit',runs=0;
  const primary={kind:'timer',seconds:3600};
  const secondary=time=>({kind:'schedule',frequency:'daily',times:[time]});
  const {app}=await setup(t,async turn=>{
    if(String(turn.messages.at(-1).content).startsWith('执行长期职责。')) {runs++;return '核对完成';}
    if(phase==='edit') return call(turn,'manage_duty',{action:'update',id,triggers:[primary,secondary('14:00')]});
    await call(turn,'manage_duty',{action:'run_now',id});
    await app.updateDuty({id,triggers:[primary,secondary('18:00')]});
    return '试跑已排队';
  });
  id=await app.createDuty({bot:'kbot',chat:'kbot',goal:'定期简报',triggers:[primary,secondary('10:00')]});
  app.saveBot({id:'kbot',name:'KBot',mode:'ask-on-write'});
  const editing=app.run({chat:'kbot',text:'修改简报时间'});
  await until(()=>app.snapshot().pending.length);
  const pending=app.snapshot().pending[0];
  await app.updateDuty({id,triggers:[primary,secondary('16:00')]});
  app.decide({chat:'kbot',id:pending.id,allow:true});
  await assert.rejects(editing,/确认期间已变化/);
  assert.match(pending.detail.target,/每 1 小时.*每日 14:00/);
  assert.deepEqual(app.snapshot().duties[0].triggers[1].times,['16:00']);
  phase='run';
  app.saveBot({id:'kbot',name:'KBot',mode:'full-access'});
  await app.run({chat:'kbot',text:'试跑简报'});
  await until(()=>app.snapshot().messages.some(m=>m.body.includes('原试跑已取消')));
  assert.equal(runs,0);
});

test('私聊查看群引用只带文件名，保留消息文字',async t=>{
  let group;
  const {app,root}=await setup(t,async turn=>{
    if(turn.group) return '已收到';
    return call(turn,'manage_group',{action:'read_recent',group});
  });
  group=app.createGroup({title:'收件组',members:['kbot']});
  app.submit({chat:group,actor:'kbot',parts:['请核对 ',{kind:'file',value:join(root,'仅本机','材料.md')}]});
  await until(()=>!app.snapshot(group).busyChats.length);
  const result=JSON.parse(await app.run({chat:'kbot',text:'看看群里的文件引用'}));
  const user=result.find(r=>r.author==='user');
  assert.deepEqual(user.attachments,['材料.md']);
  assert.match(user.body,/请核对.*材料.md/);
  assert.ok(!JSON.stringify(result).includes('仅本机'));
});

test('普通派单回报在原会话提交后通知实际接收者',async t=>{
  let owner;
  const events=[];
  const {app}=await setup(t,turn=>turn.bot.id===owner?'检查完毕':call(turn,'manage_task',{action:'assign',botId:owner,goal:'检查文稿'}),e=>events.push(e));
  owner=app.saveBot({name:'核对员',mode:'full-access'});
  await app.run({chat:'kbot',text:'派发核对工作'});
  await until(()=>app.snapshot('kbot').replyLinks.some(row=>row.kind==='assignment'));
  const receipt=app.snapshot('kbot').replyLinks.find(row=>row.kind==='assignment');
  const results=events.filter(e=>e.type==='work_outcome' && e.result==='receiving');
  assert.deepEqual(results.map(e=>[e.chat,e.bot,e.seq]),[['kbot','kbot',receipt.seq]]);
});
