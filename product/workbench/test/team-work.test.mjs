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
async function fixture(t,runTurn,clock) {
  const root=await mkdtemp(join(tmpdir(),'kbot-team-work-'));
  const app=workbench({root,clock,engine:{nativeTools:fixtureTools,listProviders:()=>[],runTurn}});
  t.after(()=>app.close());
  app.saveConnection({name:'fixture',model:'text',protocol:'openai',baseUrl:'http://localhost:19000',apiKey:'fixture-secret'});
  return {root,app};
}

test('按需查询新旧交付的有界大纲，名册不读文件，跨会话只概括交付内容',async t=>{
  let pm,report,stage='write';
  const {root,app}=await fixture(t,async turn=>{
    if(stage==='write'){
      await call(turn,'write_file',{path:report,content:'# 年度估算\n```md\n## 示例伪标题\n```\n## 已核实范围\n待复核事项'});
      return '核心答复：两项已核实\n私聊答复正文';
    }
    if(stage==='roster') return call(turn,'list_bots');
    return JSON.stringify({
      work:JSON.parse(await call(turn,'get_bot_work',{botId:pm})).recent,
      files:JSON.parse(await call(turn,'list_team_deliverables',{botId:pm})),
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
  assert.doesNotMatch(JSON.stringify(roster.find(b=>b.id===pm)),/outline|早期估算|私聊任务目标/);
  stage='inspect';
  const {work,files}=JSON.parse(await app.run({chat:'kbot',text:'最近做了什么'}));
  assert.ok(reads.length>0 && reads.every(r=>r.position===0 && r.length<=16384));
  assert.doesNotMatch(JSON.stringify({work,files}),/fixture-secret|界外标题|示例伪标题|私聊任务目标|私聊原|核心答复|missing\.md|auth\.json/);
  const recent=work.find(r=>r.origin==='direct'),old=work.find(r=>r.origin==='legacy');
  assert.equal(recent.topic,'年度估算');
  assert.equal(recent.summary,'年度估算 · 已核实范围');
  assert.equal(recent.deliverables[0].outline,recent.summary);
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
    const roster=JSON.parse(await call(turn,'list_bots')).find(b=>b.id===pm);
    const work=JSON.parse(await call(turn,'get_bot_work',{botId:pm}));
    const files=JSON.parse(await call(turn,'list_team_deliverables',{botId:pm}));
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

test('私聊交付由本人记住，主 Bot 可查名册并请教本人，群发言沿用本人工作索引',async t=>{
  let stage='write',pm,report;
  const {root,app}=await fixture(t,async turn=>{
    if(stage==='write'){
      await call(turn,'write_file',{path:report,content:'核验结果'});
      return '内部结论：两个版本时间截点不同';
    }
    if(turn.bot.id===pm){
      assert.match(JSON.stringify(turn.messages.at(-1)),/本人近期工作索引.*?report\.md/s);
      const own=JSON.parse(await call(turn,'read_my_work',{query:'内部结论'}));
      assert.match(JSON.stringify(own),/两个版本时间截点不同/);
      return '按本次委托反馈：两个版本截点不同';
    }
    const row=JSON.parse(await call(turn,'list_bots')).find(b=>b.id===pm);
    assert.ok(row.lastActiveAt && !row.busy && row.dutyCount===0);
    assert.ok(row.recentWork.some(w=>w.deliverables.includes('report.md')));
    assert.equal(row.recentDeliveries[0].path,report);
    assert.doesNotMatch(JSON.stringify(row),/内部结论|私聊指令/);
    const own=await call(turn,'read_my_work',{chatId:pm,query:'内部结论'});
    assert.deepEqual(JSON.parse(own),{records:[],excerpts:[]});
    return call(turn,'delegate_to_bot',{botId:pm,goal:'核对这份调研的结论'});
  });
  pm=app.saveBot({name:'产品经理',mode:'full-access'});
  report=join(root,'report.md');
  await app.run({chat:pm,text:'私聊指令：做调研'});
  assert.equal(await readFile(report,'utf8'),'核验结果');
  stage='check';
  assert.match(await app.run({chat:'kbot',text:'它最近交付了什么？'}),/截点不同/);
  const group=app.createGroup({title:'评审',members:['kbot',pm]});
  assert.match(await app.run({chat:group,actor:pm,text:'请回顾调研'}),/截点不同/);
});

test('后台派单排在目标同事的当前工作之后，原私聊继续接单，实际文件可供第三位同事接力',async t=>{
  const blocker=Promise.withResolvers();
  let pm,architect,path;
  const {root,app}=await fixture(t,async turn=>{
    const text=turn.messages.at(-1).content.split('\n\n[工作台本轮上下文')[0];
    if(turn.bot.id===architect){
      const files=JSON.parse(await call(turn,'list_team_deliverables',{botId:pm,query:'handoff.md'}));
      assert.equal(files.length,1);
      return JSON.parse(await call(turn,'read_file',{path:files[0].path})).text;
    }
    if(turn.bot.id===pm){
      if(text.includes('占用专员')){await blocker.promise;return '上一件办完';}
      await call(turn,'write_file',{path,content:'独立复核为 17 台'});
      return '核实为 17 台';
    }
    if(text.includes('派个后台任务')) return call(turn,'assign_task',{botId:pm,goal:'核对交付数量'});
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
  app.decide({chat:pm,id:app.snapshot(pm).pending[0].id,allow:true});
  await until(()=>app.snapshot().messages.some(m=>m.author==='system'&&m.body.includes('handoff.md')));
  assert.equal(await app.run({chat:architect,text:'查交付并接力'}),'独立复核为 17 台');
});

test('跨同事定时职责在来源对话确认负责人和触发条件，到期由负责人自己执行',async t=>{
  let helper,ran=false,now=Date.now();
  const {app}=await fixture(t,async turn=>{
    if(turn.bot.id===helper){ran=true;return '[静默]';}
    return call(turn,'schedule_task',{botId:helper,goal:'巡查指标',kind:'timer',seconds:60});
  },()=>now);
  helper=app.saveBot({name:'巡查员',mode:'ask-on-write'});
  const run=app.run({chat:'kbot',text:'交给巡查员，每分钟看一次指标'});
  await until(()=>app.snapshot().pending.length);
  const card=app.snapshot().pending[0];
  assert.match(card.detail.target,/巡查员/); assert.match(card.detail.target,/60/);
  app.decide({chat:'kbot',id:card.id,allow:true});await run;
  const duty=app.snapshot(helper).duties[0];
  assert.equal(duty.bot,helper);
  await app.tick();
  assert.equal(ran,false);
  now+=60000;
  await app.tick();
  assert.equal(ran,true);
});

test('团队交付索引过滤已删除文件以及替换为工作台私有文件硬链接的交付',async t=>{
  let author,files;
  const {app,root}=await fixture(t,async turn=>{
    if(turn.bot.id!==author) return call(turn,'list_team_deliverables',{botId:author});
    for(const path of files) await call(turn,'write_file',{path,content:'可以交付'});
    return '两份资料已交付';
  });
  author=app.saveBot({name:'资料员',mode:'full-access'});
  files=['one.md','two.md'].map(name=>join(root,name));
  await app.run({chat:author,text:'出两份材料'});
  assert.equal(JSON.parse(await app.run({chat:'kbot',text:'查看交付'})).length,2);
  await Promise.all(files.map(p=>unlink(p)));
  await link(join(root,'auth.json'),files[0]);
  assert.deepEqual(JSON.parse(await app.run({chat:'kbot',text:'再查看交付'})),[]);
});

test('接单人在群内忙时后台派单排队，清空派单来源后不再启动',async t=>{
  const occupied=Promise.withResolvers(),release=Promise.withResolvers();
  let helper,unexpected=0;
  const {app}=await fixture(t,async turn=>{
    if(turn.group){occupied.resolve();await release.promise;return '群内已核实';}
    if(turn.bot.id===helper){unexpected++;return '收到后台派单';}
    return call(turn,'assign_task',{botId:helper,goal:'独立核验'});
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
