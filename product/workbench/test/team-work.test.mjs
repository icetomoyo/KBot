import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,unlink,link} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {workbench} from '../core/workbench.mjs';
import {setTimeout as delay} from 'node:timers/promises';
import {fixtureTools} from './fixture-tools.mjs';
import fs from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import {DatabaseSync} from 'node:sqlite';

const call=(turn,name,args={})=>turn.tools.find(t=>t.name===name).execute(args);
async function until(check) {
  for(let i=0;i<250;i++){if(check()) return; await delay(10);}
  assert.fail('等待工作状态超时');
}
async function fixture(t,respond,clock,emit) {
  const runTurn=turn=>{
    if(turn.lightweight && turn.bot.role.startsWith('为当前群')){
      const {fixed}=JSON.parse(turn.messages[0].content);
      if(fixed.length) return JSON.stringify({members:fixed,discussion:false});
    }
    return respond(turn);
  };
  const root=await mkdtemp(join(tmpdir(),'kbot-team-work-'));
  const app=workbench({root,clock,emit,engine:{nativeTools:fixtureTools,listProviders:()=>[],runTurn}});
  t.after(()=>app.close());
  app.saveConnection({name:'fixture',model:'text',protocol:'openai',baseUrl:'http://localhost:19000',apiKey:'fixture-secret'});
  return {root,app};
}

test('自动选人群聊能介绍历史交付，连续失败后仍有原报告，只读范围限于群可见交付',async t=>{
  const question='之前产品经理自己调研过的内容给大家介绍一下';
  let pm, path, group, shared, routes=0;
  const {app,root}=await fixture(t,async turn=>{
    if(turn.lightweight) {routes++; return JSON.stringify({members:[pm],discussion:true});}
    assert.equal(turn.bot.id,pm);
    if (!turn.group) return call(turn,'group_post',{group,text:'经用户要求分享此版本',file:path});
    assert.deepEqual(turn.tools.map(t=>t.name).sort(),['inspect_work','read_file','team_roster']);
    assert.ok(turn.messages.at(-1).content.includes('调研样例.md'));
    const files=JSON.parse(await call(turn,'inspect_work',{scope:'deliverables',botId:pm}));
    assert.deepEqual(files.map(f=>f.path),[shared]);
    await assert.rejects(call(turn,'read_file',{path}),/共享交付/);
    await assert.rejects(call(turn,'read_file',{path:join(root,'未共享.txt')}),/共享交付/);
    await assert.rejects(call(turn,'read_file',{path:join(root,'私下委托.txt')}),/共享交付/);
    return JSON.parse(await call(turn,'read_file',{path:shared})).text;
  });
  pm=app.saveBot({name:'产品经理',mode:'full-access'});group=app.createGroup({title:'原群',members:[pm,'kbot']});
  path=join(root,'调研样例.md');fs.writeFileSync(path,'样本 37 项，其中 23 项通过');
  fs.writeFileSync(join(root,'未共享.txt'),'私有');fs.writeFileSync(join(root,'私下委托.txt'),'封存');
  const db=new DatabaseSync(join(root,'workbench.sqlite'));t.after(()=>db.close());
  const seed=db.prepare('INSERT INTO messages(chat,author,body,stamp) VALUES(?,?,?,?)');
  const old=seed.run(pm,pm,'已归档',1);
  db.prepare("INSERT INTO reply_links VALUES(?,'files',?)").run(old.lastInsertRowid,path);
  const add=db.prepare('INSERT INTO bot_work(id,chat,bot,origin,state,started,outputs) VALUES(?,?,?,?,?,?,?)');
  add.run('sealed',pm,pm,'delegation','已回复',2,JSON.stringify([join(root,'私下委托.txt')]));
  for(let i=0;i<3;i++) add.run('failed'+i,group,pm,'group','未完成',3+i,'[]');
  await app.run({chat:pm,text:'把调研样例发给原群'});
  shared=app.snapshot(group).files[0].path;
  assert.notEqual(shared,path);
  fs.writeFileSync(path,'尚未共享的私下修改');
  assert.equal(await app.run({chat:group,text:question}),'样本 37 项，其中 23 项通过');
  assert.equal(routes,1);assert.equal(app.snapshot(group).messages.at(-1).author,pm);
});

test('按需查询新旧交付的有界大纲，名册不读文件，跨会话只概括交付内容',async t=>{
  let pm,report,stage='write';
  const {root,app}=await fixture(t,async turn=>{
    if(stage==='write'){
      await call(turn,'write_file',{path:report,content:'# 年度估算\n```md\n## 示例伪标题\n```\n## 已核实范围\n待复核事项'});
      return '核心答复：两项已核实\n私聊答复正文';
    }
    if(stage==='roster') return call(turn,'team_roster');
    return JSON.stringify({
      work:JSON.parse(await call(turn,'inspect_work',{scope:'bot',botId:pm})).recent,
      files:JSON.parse(await call(turn,'inspect_work',{scope:'deliverables',botId:pm})),
    });
  });
  pm=app.saveBot({name:'产品经理',mode:'full-access'});
  report=join(root,'report.md');
  await app.run({chat:pm,text:'私聊任务目标\n私聊原始材料'});
  const db=new DatabaseSync(join(root,'workbench.sqlite'));
  t.after(()=>db.close());
  const seq=db.prepare("INSERT INTO messages(chat,author,body,stamp) VALUES(?,?,?,?)").run(pm,pm,'历史私聊原文',Date.now()).lastInsertRowid;
  const linkFile=db.prepare("INSERT INTO reply_links(seq,kind,ref) VALUES(?,'files',?)");
  function legacy(name,content) {
    const path=join(root,name);
    if(content!==null) fs.writeFileSync(path,content);
    linkFile.run(seq,path);
  }
  legacy('old.md','# 早期估算\n## fixture-secret\n'+ 'a'.repeat(16360)+'\n## 界外标题\n');
  legacy('brief.txt','\n第一项\n第二项\n第三项');
  legacy('invalid.md',Buffer.from([35,32,65,10,255]));
  legacy('binary.txt',Buffer.from([65,0,66]));
  legacy('long.md',Array.from({length:15},(_,i)=>'## '+String(i).padStart(2,'0')+'长'.repeat(30)).join('\n'));
  legacy('missing.md',null);
  linkFile.run(seq,join(root,'auth.json'));
  const reads=[];
  const read=fs.readSync;
  const spy=t.mock.method(fs,'readSync',function(fd,buffer,offset,length,position){
    reads.push({length,position});
    return read.call(this,fd,buffer,offset,length,position);
  });
  syncBuiltinESMExports();
  t.after(()=>{spy.mock.restore();syncBuiltinESMExports();});
  stage='roster';
  const roster=JSON.parse(await app.run({chat:'kbot',text:'查看名册'}));
  assert.equal(reads.length,0);
  assert.doesNotMatch(JSON.stringify(roster.bots.find(b=>b.id===pm)),/outline|早期估算|私聊任务目标/);
  stage='inspect';
  const external=JSON.parse(await app.run({chat:'kbot',text:'最近做了什么'}));
  assert.deepEqual(external.files,[]);assert.doesNotMatch(JSON.stringify(external),/年度估算|report\.md|私聊任务目标/);
  const {work,files}=JSON.parse(await app.run({chat:pm,text:'查看本次与历史交付'}));
  assert.ok(reads.length>0 && reads.every(r=>r.position===0 && r.length<=16384));
  assert.doesNotMatch(JSON.stringify({work,files}),/fixture-secret|界外标题|示例伪标题|私聊原|missing\.md|auth\.json/);
  const recent=work.find(r=>r.origin==='direct' && r.deliverables.length),old=work.find(r=>r.origin==='legacy');
  assert.equal(recent.topic,'私聊任务目标');
  assert.equal(recent.summary,'核心答复：两项已核实');
  assert.equal(recent.deliverables[0].outline,'年度估算 · 已核实范围');
  assert.equal(old.attribution,'早期记录');
  const byName=Object.fromEntries(files.map(f=>[f.name,f]));
  assert.equal(byName['old.md'].outline,'早期估算 · [已隐藏]');
  assert.equal(byName['old.md'].topic,'早期估算');
  assert.equal(byName['old.md'].summary,byName['old.md'].outline);
  assert.equal(byName['old.md'].attribution,'早期记录');
  assert.equal(byName['old.md'].botId,null);
  assert.equal(old.deliverables.find(f=>f.name==='old.md').outline,byName['old.md'].outline);
  assert.equal(byName['brief.txt'].outline,'第一项 · 第二项');
  assert.equal(byName['invalid.md'].outline,'');
  assert.equal(byName['binary.txt'].outline,'');
  assert.ok(byName['long.md'].outline.length===240 && byName['long.md'].summary.length<=160);
  const own=JSON.parse(await app.run({chat:pm,text:'回顾自己的交付'})).files.find(f=>f.name==='report.md');
  assert.equal(own.topic,'私聊任务目标');
  assert.equal(own.summary,'核心答复：两项已核实');
});

test('在群内查名册、工作和交付时隐藏私下委托的标题、答复、文件名与大纲',async t=>{
  let pm,group;
  const {root,app}=await fixture(t,async turn=>{
    const roster=JSON.parse(await call(turn,'team_roster')).bots.find(b=>b.id===pm);
    const work=JSON.parse(await call(turn,'inspect_work',{scope:'bot',botId:pm}));
    const files=JSON.parse(await call(turn,'inspect_work',{scope:'deliverables',botId:pm}));
    return JSON.stringify({roster,work,files});
  });
  pm=app.saveBot({name:'审阅员',mode:'full-access'});
  group=app.createGroup({title:'公开组',members:['kbot',pm]});
  const db=new DatabaseSync(join(root,'workbench.sqlite'));
  t.after(()=>db.close());
  const path=join(root,'私下交付.md');
  fs.writeFileSync(path,'# 私下大纲');
  const insert=db.prepare("INSERT INTO bot_work(id,chat,bot,origin,requester,state,started,topic,summary,outputs) VALUES(?,?,?,'delegation',?,'已完成',1,'私下题目','私下答复',?)");
  for(const chat of [pm,group]) insert.run(chat,chat,pm,'kbot',JSON.stringify([path]));
  const reply=await app.run({chat:group,actor:'kbot',text:'近期工作'});
  assert.ok(JSON.parse(reply).work.recent.some(r=>r.origin==='delegation'));
  assert.doesNotMatch(reply,/私下(交付|大纲|题目|答复)/);
});

test('私聊草稿只留在原会话，点名转发只共享给指定群且保留原版',async t=>{
  let action;
  const {root,app}=await fixture(t,turn=>action(turn));
  const pm=app.saveBot({name:'产品经理',mode:'full-access'});
  const file=join(root,'未发表.md');
  const group=app.createGroup({title:'目标群',members:[pm,'kbot']});
  const other=app.createGroup({title:'无关群',members:['kbot']});
  action=t=>call(t,'write_file',{path:file,content:'# 内部材料 · 第一版'});
  await app.run({chat:pm,text:'先起草，只给我看'});
  async function verifyHidden(t, background = false) {
    const inspect = t.tools.find(tool=>tool.name==='inspect_work');
    if(background){
      assert.deepEqual(inspect.inputSchema.properties.scope.enum,['self']);
      assert.ok(!t.tools.some(tool=>tool.name==='team_roster'));
      assert.doesNotMatch(await call(t,'inspect_work',{scope:'self',chatId:pm}),/未发表|内部材料/);
      await assert.rejects(async()=>call(t,'inspect_work',{scope:'bot',botId:pm}),{code:'E_TEAM_ACTION'});
    }else{
      for (const [name,args] of [['team_roster',{}],['inspect_work',{scope:'bot',botId:pm}],['inspect_work',{scope:'deliverables',botId:pm}],['inspect_work',{scope:'self',chatId:pm}]]){
        assert.doesNotMatch(await call(t,name,args),/未发表|内部材料/);
      }
    }
    await assert.rejects(call(t,'read_file',{path:file}),/共享交付/);
    assert.doesNotMatch(JSON.stringify(t.messages.at(-1)),/未发表|内部材料/);
    return '当前没有共享此材料';
  }
  action=verifyHidden;
  await app.run({chat:'kbot',text:'同事最近有材料吗？'});
  await app.run({chat:group,actor:pm,text:'有资料吗'});
  action=t=>t.bot.id===pm ? verifyHidden(t,true) : call(t,'delegate_to_bot',{botId:pm,goal:'有资料吗？'});
  await app.run({chat:'kbot',text:'询问本人'});
  action=t=>call(t,'group_post',{group,text:'请查收此版本',file});
  await app.run({chat:pm,text:'把草稿发给目标群'});
  const shared=app.snapshot(group).files[0].path;
  assert.notEqual(shared,file);
  action=t=>call(t,'write_file',{path:file,content:'# 私下第二版'});
  await app.run({chat:pm,text:'只改私稿'});
  action=async t=>{
    const files=JSON.parse(await call(t,'inspect_work',{scope:'deliverables',botId:pm}));
    assert.deepEqual(files.map(f=>f.path),[shared]);assert.equal(files[0].outline,'内部材料 · 第一版');
    await assert.rejects(call(t,'read_file',{path:file}),/共享交付/);
    return JSON.parse(await call(t,'read_file',{path:shared})).text;
  };
  assert.match(await app.run({chat:group,actor:'kbot',text:'看刚才转发的材料'}),/第一版/);
  action=async t=>{await assert.rejects(call(t,'read_file',{path:shared}),/共享交付/);return verifyHidden(t);};
  await app.run({chat:other,actor:'kbot',text:'查资料'});
  action=async t=>{
    const {text}=JSON.parse(await call(t,'read_file',{path:file}));
    await assert.rejects(call(t,'write_file',{path:file,content:'覆盖私稿'}),/共享交付/);
    assert.deepEqual(JSON.parse(await call(t,'inspect_work',{scope:'deliverables',botId:pm})),[]);
    return '本轮只读核对：'+text;
  };
  app.submit({chat:other,actor:'kbot',parts:['我选中原稿供本轮核对',{kind:'file',value:file}]});
  await until(()=>app.snapshot(other).messages.at(-1)?.body.includes('本轮只读核对：# 私下第二版'));
  action=async t=>{await assert.rejects(call(t,'read_file',{path:file}),/共享交付/);return '本次未授权';};
  await app.run({chat:other,actor:'kbot',text:'再核对一次'});
  app.saveBot({id:'kbot',name:'KBot',mode:'full-access'});
  await app.createDuty({bot:pm,chat:pm,goal:'核对未发表草稿',kind:'timer',seconds:3600});
  action=async t=>{
    if(t.bot.id==='kbot') return call(t,'manage_task',{action:'assign',botId:pm,goal:'介绍本群的资料'});
    await verifyHidden(t,true);
    assert.ok(!t.tools.some(tool=>tool.name==='manage_duty'));
    return '本次委托没有附上私稿。';
  };
  await app.run({chat:other,actor:'kbot',text:'委托专员介绍本群资料'});
  await until(()=>app.snapshot(other).messages.at(-1)?.body.includes('本次委托没有附上私稿'));
  await app.archiveBot(pm);
  action=async t=>{
    assert.deepEqual(JSON.parse(await call(t,'inspect_work',{scope:'deliverables',botId:pm})).map(x=>x.path),[shared]);
    return JSON.parse(await call(t,'read_file',{path:shared})).text;
  };
  assert.match(await app.run({chat:group,actor:'kbot',text:'查看已归档作者转来的版本'}),/第一版/);
  await app.deleteBot({id:pm});
  assert.equal(await readFile(file,'utf8'),'# 私下第二版');
  action=async t=>{
    await assert.rejects(call(t,'read_file',{path:file}),/共享交付/);
    return '已保护';
  };
  assert.equal(await app.run({chat:other,actor:'kbot',text:'检查私稿归属'}),'已保护');
  action=async t=>{
    const files=JSON.parse(await call(t,'inspect_work',{scope:'deliverables',botId:pm}));
    assert.deepEqual(files.map(f=>[f.path,f.botName]),[[shared,'产品经理']]);
    return JSON.parse(await call(t,'read_file',{path:shared})).text;
  };
  assert.equal(await app.run({chat:group,actor:'kbot',text:'查阅已删除作者转来的版本'}),'# 内部材料 · 第一版');
});

test('后台派单排在目标同事的当前工作之后，原私聊继续接单，实际文件回到原私聊、第三位同事不可见',async t=>{
  const blocker=Promise.withResolvers();
  let pm,architect,path;
  const {root,app}=await fixture(t,async turn=>{
    const text=turn.messages.at(-1).content.split('\n\n[工作台本轮上下文')[0];
    if(turn.bot.id===architect){
      const files=JSON.parse(await call(turn,'inspect_work',{scope:'deliverables',botId:pm,query:'handoff.md'}));
      assert.deepEqual(files,[]);return '未收到转发';
    }
    if(turn.bot.id===pm){
      if(text.includes('占用专员')){await blocker.promise;return '上一件办完';}
      await call(turn,'write_file',{path,content:'独立复核为 17 台'});
      return '核实为 17 台';
    }
    if(text.includes('派个后台任务')) return call(turn,'manage_task',{action:'assign',botId:pm,goal:'核对交付数量'});
    if(text.includes('查看派单交付')) return call(turn,'inspect_work',{scope:'deliverables',botId:pm});
    return '我还能接单';
  });
  pm=app.saveBot({name:'产品经理',mode:'full-access'});
  architect=app.saveBot({name:'架构师',mode:'ask-on-write'});
  path=join(root,'handoff.md');
  const occupying=app.run({chat:pm,text:'占用专员'});
  const assign=app.run({chat:'kbot',text:'派个后台任务'});
  await until(()=>app.snapshot().pending.length);
  app.decide({chat:'kbot',id:app.snapshot().pending[0].id,allow:true});
  assert.match(await assign,/已派单/);
  assert.equal(app.snapshot(pm).queue.length,1);
  assert.equal(await app.run({chat:'kbot',text:'还有空吗'}),'我还能接单');
  blocker.resolve(); await occupying;
  await until(()=>app.snapshot(pm).pending.length>0);
  assert.match(app.snapshot(pm).pending[0].detail.policyReason,/KBot.*写入需确认/);
  app.decide({chat:pm,id:app.snapshot(pm).pending[0].id,allow:true});
  await until(()=>app.snapshot().messages.some(m=>m.author==='system'&&m.body.includes('handoff.md')));
  assert.equal(JSON.parse(await app.run({chat:'kbot',text:'查看派单交付'}))[0].path,path);
  assert.equal(await app.run({chat:architect,text:'查交付并接力'}),'未收到转发');
});

test('跨同事定时职责在来源对话确认负责人和触发条件，到期由负责人自己执行',async t=>{
  let helper,ran=false,now=Date.now();
  const {app}=await fixture(t,async turn=>{
    if(turn.bot.id===helper){ran=true;return '[静默]';}
    return call(turn,'manage_duty',{action:'create',botId:helper,goal:'巡查指标',kind:'timer',seconds:60});
  },()=>now);
  helper=app.saveBot({name:'巡查员',mode:'ask-on-write'});
  const run=app.run({chat:'kbot',text:'交给巡查员，每分钟看一次指标'});
  await until(()=>app.snapshot().pending.length);
  const card=app.snapshot().pending[0];
  assert.match(card.detail.target,/巡查员/); assert.match(card.detail.target,/每 1 分钟/);
  app.decide({chat:'kbot',id:card.id,allow:true});await run;
  const duty=app.snapshot(helper).duties[0];
  assert.equal(duty.bot,helper);
  await app.tick();
  assert.equal(ran,false);
  now+=60000;
  await app.tick();
  assert.equal(ran,true);
});

test('派单的汇总排队后清空专员私聊，实际消费时只取仍保留的回执',async t=>{
  let worker;
  const releaseWorker=Promise.withResolvers(), releaseOwner=Promise.withResolvers();
  const summaries=[];
  const tail='专员已删除的末尾记录';
  const {app,root}=await fixture(t,async turn=>{
    const input=turn.messages.at(-1).content;
    if(turn.bot.id===worker) {
      await releaseWorker.promise;
      return '专员已核对批次。'+'复核行。'.repeat(120)+tail;
    }
    if(input.includes('同事回报：')) {summaries.push(input);return '已汇总回执。';}
    if(input.startsWith('继续聊天')) {await releaseOwner.promise;return '已答复。';}
    await call(turn,'manage_task',{action:'assign',botId:worker,goal:'核对批次',summarize:true});
    return '[静默]';
  });
  app.saveBot({id:'kbot',name:'KBot',mode:'full-access'});
  worker=app.saveBot({name:'复核员',mode:'full-access'});
  await app.run({chat:'kbot',text:'请专员核对批次并汇总'});
  const conversation=app.run({chat:'kbot',text:'继续聊天'});
  try {
    releaseWorker.resolve();
    await until(()=>app.snapshot('kbot').queue.length && !app.snapshot('kbot').busyChats.includes(worker));
    const db=new DatabaseSync(join(root,'workbench.sqlite'),{readOnly:true});
    try {assert.deepEqual(Object.keys(JSON.parse(db.prepare("SELECT payload FROM queued_inputs WHERE chat='kbot'").get().payload)).sort(),['actor','synthesis']);}
    finally {db.close();}
    await app.clearChat(worker);
  } finally {releaseOwner.resolve();await conversation;}
  await until(()=>app.snapshot('kbot').messages.at(-1)?.body==='已汇总回执。');
  assert.equal(summaries.length,1);
  assert.ok(summaries[0].includes('专员已核对批次'));
  assert.ok(summaries[0].includes('原答复全文已不可用'));
  assert.ok(!summaries[0].includes(tail));
});

test('同步被咨询的专员无权新建职责，用户在本人私聊交办后到期执行',async t=>{
  let worker,now=Date.now(),ran=0;
  const {app}=await fixture(t,async turn=>{
    if(turn.bot.id==='kbot') return call(turn,'delegate_to_bot',{botId:worker,goal:'请安排你自己的定时巡查'});
    if(turn.delegated){assert.ok(!turn.tools.some(tool=>tool.name==='manage_duty'));return '请在我的私聊交办';}
    if(turn.messages.at(-1).content.startsWith('新建巡查')) return call(turn,'manage_duty',{action:'create',kind:'timer',seconds:60,goal:'核对到货记录'});
    ran++;return '[静默]';
  },()=>now);
  app.saveBot({id:'kbot',name:'KBot',mode:'full-access'});
  worker=app.saveBot({name:'验收员',mode:'full-access'});
  await app.run({chat:'kbot',text:'请验收员自行安排巡查'});
  assert.equal(app.snapshot(worker).duties.length,0);
  await app.run({chat:worker,text:'新建巡查'});
  assert.equal(app.snapshot(worker).duties[0].chat,worker);
  assert.equal(app.snapshot('kbot').duties.length,0);
  now+=60000;await app.tick();
  assert.equal(ran,1);
});

test('团队交付索引过滤已删除文件以及替换为工作台私有文件硬链接的交付',async t=>{
  let author,files;
  const {app,root}=await fixture(t,async turn=>{
    if(turn.messages.at(-1).content.startsWith('查看交付') || turn.messages.at(-1).content.startsWith('再查看交付')) return call(turn,'inspect_work',{scope:'deliverables',botId:author});
    for(const path of files) await call(turn,'write_file',{path,content:'可以交付'});
    return '两份资料已交付';
  });
  author=app.saveBot({name:'资料员',mode:'full-access'});
  files=['one.md','two.md'].map(name=>join(root,name));
  await app.run({chat:author,text:'出两份材料'});
  assert.equal(JSON.parse(await app.run({chat:author,text:'查看交付'})).length,2);
  await Promise.all(files.map(p=>unlink(p)));
  await link(join(root,'auth.json'),files[0]);
  assert.deepEqual(JSON.parse(await app.run({chat:author,text:'再查看交付'})),[]);
});

test('接单人在群内忙时后台派单排队，清空派单来源后不再启动',async t=>{
  const occupied=Promise.withResolvers(),release=Promise.withResolvers();
  let helper,unexpected=0;
  const {app}=await fixture(t,async turn=>{
    if(turn.group){occupied.resolve();await release.promise;return '群内已核实';}
    if(turn.bot.id===helper){unexpected++;return '收到后台派单';}
    return call(turn,'manage_task',{action:'assign',botId:helper,goal:'独立核验'});
  });
  helper=app.saveBot({name:'审阅员',mode:'full-access'});
  const room=app.createGroup({title:'核对事项',members:[helper,'kbot']});
  const busy=app.run({chat:room,actor:helper,text:'请在群里查阅原件'});
  await occupied.promise;
  try{
    const run=app.run({chat:'kbot',text:'另派一件事'});
    await until(()=>app.snapshot().pending.length);
    app.decide({chat:'kbot',id:app.snapshot().pending[0].id,allow:true});
    assert.match(await run,/已派单/);
    await delay(10);
    assert.equal(app.snapshot(helper).queue.length,1);
    await app.clearChat('kbot');
    assert.equal(app.snapshot(helper).queue.length,0);
  }finally{release.resolve();await busy;}
  assert.equal(unexpected,0);
  assert.equal(app.snapshot().messages.length,0);
});

test('建群默认带上接单同事，重复请求复用原 ID；成员增减与改名保留原消息', async t => {
  let action;
  const {app} = await fixture(t, turn => action(turn));
  const actor = app.saveBot({id:'kbot',name:'KBot',mode:'full-access'});
  const pm = app.saveBot({name:'产品经理',mode:'full-access'});
  const member = app.saveBot({name:'研发工程师',mode:'full-access'});
  const run = (name,args) => {
    action = turn => call(turn,name,args);
    return app.run({chat:actor,text:'处理群聊'});
  };
  const group = await run('manage_group',{action:'create',title:'研发协作',members:[member]});
  assert.equal(await run('manage_group',{action:'create',title:'研发协作',members:[actor,member]}),group);
  await run('group_post',{group,text:'保留原始交接'});
  action = async turn => {
    await assert.rejects(call(turn,'manage_group',{action:'create',title:'研发协作',members:[pm]}),/已有同名群/);
    return call(turn,'manage_group',{action:'update',group,title:'发布协作',addMembers:[pm],removeMembers:[member]});
  };
  const result=JSON.parse(await app.run({chat:actor,text:'修改原群'}));
  assert.deepEqual(result,{id:group,title:'发布协作',members:[actor,pm]});
  const steps=app.snapshot(actor).replyLinks.filter(l=>l.kind==='activity').flatMap(l=>JSON.parse(l.ref));
  assert.match(steps.find(s=>s.tool==='manage_group' && s.target.includes(' → ')).target,/研发协作 → 发布协作.*加入 产品经理.*移出 研发工程师/);
  assert.equal(steps.find(s=>s.tool==='group_post').target,'研发协作');
  assert.equal(app.snapshot(group).messages[0].body,'保留原始交接');
  const separate=await run('manage_group',{action:'create',title:'仅工程师',members:[member],includeSelf:false});
  assert.deepEqual(app.snapshot().chats.find(c=>c.id===separate).members,[member]);
});

test('群档案升级保留历史，建群按指定、主 Bot、发起人、成员顺序确定群主',async t=>{
  const root=await mkdtemp(join(tmpdir(),'kbot-room-upgrade-'));
  const legacy=new DatabaseSync(join(root,'workbench.sqlite'));
  legacy.exec(`CREATE TABLE chats(id TEXT PRIMARY KEY,title TEXT,kind TEXT,members TEXT);
    INSERT INTO chats VALUES('old','旧群','group','["worker","kbot"]'),('other','旧小组','group','["worker"]');
    CREATE TABLE messages(seq INTEGER PRIMARY KEY,chat TEXT,author TEXT,body TEXT,stamp INTEGER);
    INSERT INTO messages VALUES(1,'old','user','历史消息',1)`);
  legacy.close();
  const options={root,engine:{runTurn:()=>''}};
  let app=workbench(options);
  t.after(()=>app.close());
  const room=id=>app.snapshot().chats.find(c=>c.id===id);
  assert.equal(room('old').owner,'kbot');
  assert.equal(room('old').charter,'');
  assert.equal(room('other').owner,'worker');
  assert.equal(app.snapshot('old').messages[0].body,'历史消息');
  const a=app.saveBot({name:'甲'}), b=app.saveBot({name:'乙'});
  const make=(members,options)=>app.createGroup({title:'小组',members,...options});
  assert.equal(room(make([a,b])).owner,a);
  assert.equal(room(make([a,b],{creator:b})).owner,b);
  assert.equal(room(make([a,'kbot'],{creator:a})).owner,'kbot');
  assert.throws(()=>make([a,b],{owner:'kbot'}),/群主必须是所选成员/);
  const explicit=make(['kbot',b],{owner:b,charter:'协调版本'});
  await app.close();app=workbench(options);
  assert.equal(room(explicit).owner,b);
  assert.equal(room(explicit).charter,'协调版本');
});

test('群主保留、转让与自动继任只看本群发言，空群可再加入成员',async t=>{
  let target;
  const {app}=await fixture(t,turn=>call(turn,'group_post',{group:target,text:'公开意见'}));
  const [a,b,c]=['甲','乙','丙'].map(name=>app.saveBot({name,mode:'full-access'}));
  const room=id=>app.snapshot().chats.find(g=>g.id===id);
  const create=()=>app.createGroup({title:'小组',members:[a,b,c]});
  const group=create(), other=create();
  assert.throws(()=>app.updateGroup({id:group,members:[]}),/成员/);
  const silent=create();
  app.updateGroup({id:silent,members:[c,b]});
  assert.equal(room(silent).owner,c);
  assert.throws(()=>app.updateGroup({id:silent,owner:a}),/成员/);
  const initial=room(group);
  app.updateGroup({id:group,charter:'评审',owner:c,expected:initial});
  assert.throws(()=>app.updateGroup({id:group,charter:'覆盖',expected:initial}),/变化/);
  app.updateGroup({id:group,members:['kbot',a,b,c]});
  assert.equal(room(group).owner,c);
  app.updateGroup({id:group,members:[a,b,'kbot']});
  assert.equal(room(group).owner,'kbot');
  assert.equal(app.snapshot(group).messages.at(-1).body,'原群主已离开，群主已自动变更为 KBot');
  let stamp=2000000000000;
  t.mock.method(Date,'now',()=>stamp);
  target=group;await app.run({chat:b,text:'发到本群'});
  target=other;stamp++;await app.run({chat:a,text:'发到另一群'});
  app.updateGroup({id:group,members:[a,b,c]});
  assert.equal(room(group).owner,b);
  target=group;stamp++;await app.run({chat:a,text:'发言'});await app.run({chat:c,text:'同时间发言'});
  app.updateGroup({id:group,members:[c,a,b]});
  await app.archiveBot(b);
  assert.equal(room(group).owner,c);
  assert.equal(app.snapshot(group).messages.at(-1).body,'乙 已归档。原群主已离开，群主已自动变更为 丙');
  await app.archiveBot(c);await app.archiveBot(a);
  assert.equal(room(group).owner,null);
  assert.deepEqual(room(group).members,[]);
  assert.match(app.snapshot(group).messages.at(-1).body,/原群主已离开/);
  app.updateGroup({id:group,members:['kbot']});
  assert.equal(room(group).owner,'kbot');
  assert.equal(room(group).charter,'评审');
});

test('专员仅修改本人主责群，私聊的建群和共享操作遵守写入确认',async t=>{
  let action;
  const {app}=await fixture(t,turn=>action(turn));
  const writer=app.saveBot({name:'文档专员',mode:'ask-on-write'});
  const outsider=app.createGroup({title:'独立小组',members:['kbot']});
  const run=(tool,args)=>{
    action=turn=>call(turn,tool,args);
    return app.run({chat:writer,text:'办理群操作'});
  };
  async function decide(allow,expectedTarget) {
    await until(()=>app.snapshot(writer).pending.length===1);
    const pending=app.snapshot(writer).pending[0];
    if(expectedTarget) assert.match(pending.detail.target,expectedTarget);
    app.decide({chat:writer,id:pending.id,allow});
  }
  const create={action:'create',title:'专员评审',members:['kbot']};
  const refused=run('manage_group',create);
  await decide(false);
  assert.match(await refused,/拒绝/);
  assert.ok(!app.snapshot().chats.some(c=>c.title===create.title));
  const approved=run('manage_group',create);
  await decide(true);
  const group=await approved;
  const [joined]=JSON.parse(await run('manage_group',{action:'list'}));
  assert.equal(joined.id,group);
  assert.ok(joined.members.includes(writer));
  assert.equal(JSON.parse(await run('manage_group',{action:'list'})).length,1);
  assert.deepEqual(JSON.parse(await run('manage_group',{action:'read_recent',group})),[]);
  assert.equal(joined.owner,'kbot');
  await assert.rejects(run('manage_group',{action:'update',group,title:'越权改名'}),{code:'E_GROUP_ACTION'});
  const helper=app.saveBot({name:'评审员'});
  const second=run('manage_group',{action:'create',title:'文档组',members:[helper],charter:'整理文档'});
  await decide(true);
  const owned=await second;
  assert.equal(app.snapshot().chats.find(g=>g.id===owned).owner,writer);
  const change=run('manage_group',{action:'update',group:owned,title:'专员复核',charter:'发布文档'});
  await decide(true,/公告.*发布文档/);
  assert.equal(JSON.parse(await change).title,'专员复核');
  assert.equal(app.snapshot().chats.find(g=>g.id===owned).charter,'发布文档');
  const post=run('group_post',{group,text:'请审阅',notifyMembers:['kbot']});
  await decide(false);
  assert.match(await post,/拒绝/);
  assert.deepEqual(app.snapshot(group).messages,[]);
  assert.deepEqual(app.snapshot(group).queue,[]);
  await assert.rejects(run('manage_group',{action:'list',scope:'workspace'}),{code:'E_GROUP_ACTION',message:/主 Bot/});
  await assert.rejects(run('manage_group',{action:'update',group:outsider,addMembers:[writer]}),{code:'E_GROUP_ACTION'});
  await assert.rejects(run('manage_group',{action:'delete',group}),{code:'E_TEAM_ACTION'});
  await assert.rejects(run('manage_group',{action:'create',title:'独立小组',members:['kbot'],includeSelf:false}),
    {code:'E_GROUP_ACTION',message:/改用更具体的群名.*主 Bot/});
});

test('群内改群仅给现任群主，交接后旧的操作也须重新授权',async t=>{
  let action;
  const {app}=await fixture(t,turn=>action(turn));
  const peer=app.saveBot({name:'接任者',mode:'full-access'});
  app.saveBot({id:'kbot',name:'KBot',mode:'full-access'});
  const group=app.createGroup({title:'交接',members:[peer,'kbot']});
  action=async turn=>{
    const tool=turn.tools.find(t=>t.name==='manage_group');
    assert.deepEqual(tool.inputSchema.properties.action.enum,['read_recent']);
    await assert.rejects(async()=>tool.execute({action:'update',group,charter:'越权'}),{code:'E_TEAM_ACTION'});
    return '只读';
  };
  assert.equal(await app.run({chat:group,actor:peer,text:'查看群'}),'只读');
  action=async turn=>{
    const tool=turn.tools.find(t=>t.name==='manage_group');
    await assert.rejects(tool.execute({action:'update',group,removeMembers:['kbot',peer]}),{code:'E_GROUP_ACTION',message:/成员/});
    const pending=await tool.admit({action:'update',group,title:'旧请求'});
    await tool.execute({action:'update',group,owner:peer,charter:'新目标'});
    await assert.rejects(pending.perform(),{code:'E_GROUP_ACTION'});
    return '已交接';
  };
  assert.equal(await app.run({chat:group,actor:'kbot',text:'交接'}),'已交接');
  assert.equal(app.snapshot().chats.find(g=>g.id===group).owner,peer);
});

test('不同查询、文件分页和记忆主题在工作过程中可区分', async t=>{
  const {app,root}=await fixture(t,async turn=>{
    for(const query of ['日报','简报']) await call(turn,'search_files',{path:root,query});
    const path=join(root,'记录.txt');
    await call(turn,'read_file',{path,offset:5,length:4});
    for(const topic of ['交付格式','交付时间']) await call(turn,'memory',{action:'save',topic,content:'内部记忆正文'});
    await call(turn,'memory',{action:'list'});
    return '完成';
  });
  fs.writeFileSync(join(root,'记录.txt'),'0123456789');
  app.saveBot({id:'kbot',name:'KBot',mode:'full-access'});
  await app.run({chat:'kbot',text:'整理资料'});
  const steps=JSON.parse(app.snapshot().replyLinks.find(l=>l.kind==='activity').ref);
  assert.deepEqual(steps.slice(0,2).map(s=>s.target.split(' · ').at(-1)),['日报','简报']);
  assert.match(steps[2].target,/记录.txt.*偏移 5/);
  assert.deepEqual(steps.slice(3,5).map(s=>[s.label,s.target]),[['保存记忆','交付格式'],['保存记忆','交付时间']]);
  assert.doesNotMatch(JSON.stringify(steps),/内部记忆正文/);
});

test('私聊查同名群、获准加入旧群、逐 ID 删除；拒绝或确认前有新消息均保留数据', async t => {
  let action;
  const {app} = await fixture(t,turn=>action(turn));
  const helper=app.saveBot({name:'产品经理',mode:'full-access'});
  const title='产品研发协作群';
  const original=app.createGroup({title,members:[helper]});
  const duplicate=app.createGroup({title,members:['kbot',helper]});
  action=turn=>call(turn,'group_post',{group:original,text:'仅在原群里的交接'});
  await app.run({chat:helper,text:'交接'});
  action=async turn=>{
    assert.deepEqual(JSON.parse(await call(turn,'manage_group',{action:'list'})).map(g=>g.id),[duplicate]);
    const catalog=JSON.parse(await call(turn,'manage_group',{action:'list',scope:'workspace',query:title}));
    assert.equal(catalog.length,2);
    assert.equal(catalog.find(g=>g.id===original).messages,1);
    assert.doesNotMatch(JSON.stringify(catalog),/仅在原群里的交接/);
    await assert.rejects(call(turn,'group_post',{group:original,text:'越权发言'}),/未加入/);
    return call(turn,'manage_group',{action:'update',group:original,addMembers:['kbot']});
  };
  async function decide(group,allow) {
    await until(()=>app.snapshot().pending.length===1);
    const [{id,detail}]=app.snapshot().pending;
    assert.ok(detail.target.includes(group));
    app.decide({chat:'kbot',id,allow});
  }
  const joining=app.run({chat:'kbot',text:'你加入原群'});
  await decide(original,true);
  assert.deepEqual(JSON.parse(await joining).members,[helper,'kbot']);
  action=turn=>call(turn,'manage_group',{action:'delete',group:duplicate});
  const refusing=app.run({chat:'kbot',text:'清理重复的群'});
  await decide(duplicate,false);
  assert.match(await refusing,/拒绝/);
  action=async turn=>{
    await assert.rejects(call(turn,'manage_group',{action:'delete',group:duplicate}),/已有变化/);
    return '需要重新核对';
  };
  const stale=app.run({chat:'kbot',text:'重新清理'});
  await until(()=>app.snapshot().pending.length===1);
  action=turn=>call(turn,'group_post',{group:duplicate,text:'确认期间到达'});
  await app.run({chat:helper,text:'补一条记录'});
  await decide(duplicate,true);
  assert.equal(await stale,'需要重新核对');
  action=turn=>call(turn,'manage_group',{action:'delete',group:duplicate});
  const deletion=app.run({chat:'kbot',text:'核对后仅删除第二个'});
  await decide(duplicate,true);
  assert.match(await deletion,/已删除群/);
  assert.deepEqual(app.snapshot().chats.filter(c=>c.title===title).map(c=>c.id),[original]);
  assert.equal(app.snapshot(original).messages[0].body,'仅在原群里的交接');
  action=async turn=>{
    await assert.rejects(async()=>call(turn,'manage_group',{action:'list',scope:'workspace'}),{code:'E_TEAM_ACTION'});
    await assert.rejects(async()=>call(turn,'manage_group',{action:'delete',group:original}),{code:'E_TEAM_ACTION'});
    return '已核对群内边界';
  };
  assert.equal(await app.run({chat:original,actor:helper,text:'核对群目录范围'}),'已核对群内边界');
});

test('普通群编辑遵守本人权限，完全访问可在原群加入并更名',async t=>{
  let action, judgments=0;
  const {app}=await fixture(t,turn=>{
    if (turn.lightweight) { judgments++; return '{"decision":"allow"}'; }
    return call(turn,'manage_group',{action:'update',...action});
  });
  const owner=app.saveBot({name:'工程师',mode:'full-access'});
  for(const mode of ['full-access','auto[llm]','ask-on-write']){
    const actor=app.saveBot({id:'kbot',name:'KBot',mode});
    const group=app.createGroup({title:mode,members:[owner]});
    action={group,addMembers:[owner,actor]};
    const run=app.run({chat:actor,text:'加入原群'});
    if(mode!=='full-access'){
      await until(()=>app.snapshot(actor).pending.length===1);
      assert.deepEqual(app.snapshot().chats.find(c=>c.id===group).members,[owner]);
      app.decide({chat:actor,id:app.snapshot(actor).pending[0].id,allow:true});
    }
    assert.deepEqual(JSON.parse(await run).members,[owner,actor]);
    assert.equal(judgments,0);
  }
  app.saveBot({id:'kbot',name:'KBot',mode:'full-access'});
  const group=app.createGroup({title:'私聊核对',members:[owner]});
  action={group,addMembers:['kbot'],title:'同时更名'};
  const mixed=app.run({chat:'kbot',text:'加入并更名'});
  assert.equal(JSON.parse(await mixed).title,'同时更名');
  assert.equal(app.snapshot().chats.find(c=>c.id===group).title,'同时更名');
});


test('群状态已满足时只核对；审批与执行之间状态改变时不会把免审批的核对变成写入',async t=>{
  let run;
  const {app}=await fixture(t,turn=>run(turn));
  const worker=app.saveBot({name:'工程师',mode:'ask-on-write'});
  const group=app.createGroup({title:'协作',members:[worker]});
  run=async turn=>{
    const absent={group,removeMembers:['kbot']};
    const result=JSON.parse(await call(turn,'manage_group',{action:'update',...absent}));
    assert.equal(result.changed,false);
    assert.equal(await call(turn,'manage_group',{action:'create',title:'协作',members:[worker],includeSelf:false}),group);
    const update=await turn.tools.find(t=>t.name==='manage_group').admit({action:'update',...absent});
    app.updateGroup({id:group,title:'协作',members:[worker,'kbot']});
    await assert.rejects(update.perform(),/重新核对/);
    const create=await turn.tools.find(t=>t.name==='manage_group').admit({action:'create',title:'协作',members:[worker]});
    app.updateGroup({id:group,title:'新名称',members:[worker,'kbot']});
    await assert.rejects(create.perform(),/重新核对/);
    return '核对完毕';
  };
  assert.equal(await app.run({chat:'kbot',text:'核对群状态'}),'核对完毕');
  const groups=app.snapshot().chats.filter(c=>c.kind==='group');
  assert.equal(groups.length,1);
  assert.deepEqual(groups[0].members,[worker,'kbot']);
});

test('职责在原 ID 编辑，同时间的新建不会隐式复制，授权变更后不覆盖并发修改',async t=>{
  let handle;
  const {app}=await fixture(t,turn=>handle(turn));
  const owner=app.saveBot({id:'kbot',name:'KBot',mode:'full-access'}), colleague=app.saveBot({name:'巡查专员',mode:'full-access'});
  const rule={botId:colleague,kind:'schedule',frequency:'daily',time:'10:00',goal:'核对入库量',missed:'merge'};
  handle=turn=>call(turn,'manage_duty',{action:'create',...rule});
  const id=await app.run({chat:owner,text:'为专员创建入库核对职责'});
  await assert.rejects(app.run({chat:owner,text:'重复投递'}),{code:'E_DUTY_ACTION'});
  const original=app.snapshot(colleague).duties[0];
  handle=async turn=>{
    for(let i=0;i<2;i++) await call(turn,'manage_duty',{action:'list'});
    await call(turn,'manage_duty',{id,action:'pause'});
    await call(turn,'manage_duty',{action:'list'});
    await call(turn,'manage_duty',{id,action:'resume'});
    return '已核对';
  };
  await app.run({chat:owner,text:'核对启停状态'});
  const snap=app.snapshot(owner);
  const steps=JSON.parse(snap.replyLinks.find(l=>l.kind==='activity' && l.seq===snap.messages.at(-1).seq).ref);
  assert.match(steps[0].target || '',/1 条.*1 条启用/);
  assert.equal(steps[1].sameResult,true);
  assert.match(steps[2].label,/暂停/);
  assert.match(steps[2].target,/巡查专员.*核对入库量/);
  assert.match(steps[3].target,/0 条启用/);
  assert.equal(steps[3].change,'变更 1 条');
  assert.match(steps[4].label,/恢复/);
  handle=async turn=>{
    assert.equal(JSON.parse(await call(turn,'manage_duty',{action:'list'}))[0].id,id);
    await assert.rejects(call(turn,'manage_duty',{action:'create',...rule,goal:'核对入库量及退货数量'}),/相同触发条件/);
    await assert.rejects(call(turn,'manage_duty',{id,action:'update',seconds:60}),/不支持修改 seconds/);
    return call(turn,'manage_duty',{id,action:'update',goal:'核对入库量及退货数量'});
  };
  await app.run({chat:owner,text:'原职责增加退货核对'});
  let [d]=app.snapshot(colleague).duties;
  assert.equal(app.snapshot(colleague).duties.length,1);assert.equal(d.goal,'核对入库量及退货数量');
  for(const key of ['id','chat','bot','due','calendar','missed','enabled','marker'])assert.equal(d[key],original[key]);
  const group=app.createGroup({title:'另一个群',members:[owner,colleague]});
  handle=async turn=>{
    if(turn.group){assert.ok(!turn.tools.some(t=>t.name==='manage_duty'));return '群内不可管理职责';}
    assert.deepEqual(JSON.parse(await call(turn,'manage_duty',{action:'list'})),[]);
    await assert.rejects(call(turn,'manage_duty',{action:'delete',id}),/当前范围找不到/);
    return '无可见职责';
  };
  await app.run({chat:group,actor:owner,text:'试着管理那个私聊任务'});
  const other=app.saveBot({name:'无关同事',mode:'full-access'});await app.run({chat:other,text:'查职责'});
  handle=turn=>call(turn,'manage_duty',{action:'pause',id});
  app.saveBot({...app.snapshot().bots.find(x=>x.id===owner),mode:'ask-on-write'});
  const running=app.run({chat:owner,text:'暂停巡查'});
  await until(()=>app.snapshot(owner).pending.length);
  const pending=app.snapshot(owner).pending[0];assert.match(pending.label,/暂停.*巡查专员/);
  await app.updateDuty({id, goal:'用户刚改过的职责'});
  app.decide({chat:owner,id:pending.id,allow:true});
  await assert.rejects(running,/确认期间已变化/);
  assert.equal(app.snapshot(colleague).duties[0].enabled,1);
});
test('头像只在工作结案后收到一次结果，读取快照不重播',async t=>{
  const events=[];
  let fail=false;
  const {app}=await fixture(t,()=>{if(fail)throw Error('fixture');return '完成';},undefined,e=>events.push(e));
  await app.run({chat:'kbot',text:'测试'});
  fail=true;await assert.rejects(app.run({chat:'kbot',text:'再试'}));
  app.snapshot();app.snapshot();
  assert.deepEqual(events.filter(e=>e.type==='work_outcome').map(e=>[e.bot,e.result]),[['kbot','finished'],['kbot','error']]);
});
test('同事生命周期只在成功变更时播报，快照和重复恢复不播报',async t=>{
  const events=[];
  const {app}=await fixture(t,()=>'',undefined,e=>events.push(e));
  const id=app.saveBot({name:'生命周期同事'});
  await app.archiveBot(id);app.restoreBot(id);app.restoreBot(id);app.snapshot();
  assert.deepEqual(events.filter(e=>e.type==='bot_lifecycle').map(e=>[e.bot,e.action]),[[id,'created'],[id,'archived'],[id,'restored']]);
});
