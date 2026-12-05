import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { workbench } from '../core/workbench.mjs';
import { openStore } from '../core/store.mjs';
import { engineRegistry } from '../engines/registry.mjs';
import { fixtureTools } from './fixture-tools.mjs';

async function office(t,runTurn,seed) {
  const root=await mkdtemp(join(tmpdir(),'kbot-retry-'));
  if(seed) {
    const store=openStore(root);
    try {seed(store);} finally {store.db.close();}
  }
  const engines=engineRegistry([
    {id:'kodax',name:'KodaX',capabilities:{providerManaged:true},listProviders:()=>[],nativeTools:fixtureTools,runTurn},
    {id:'cli',name:'CLI',capabilities:{providerManaged:false},runTurn},
  ]);
  const open=()=>workbench({root,engines});
  let app=open();
  t.after(async()=>{app.close();await rm(root,{recursive:true,force:true,maxRetries:5});});
  app.saveConnection({name:'fixture',model:'fixture',protocol:'openai',baseUrl:'http://localhost',apiKey:'test-key',imageInput:true});
  return {root,app,reopen(){app.close();return app=open();}};
}

async function idle(app,chat) {
  for(let i=0;i<200 && app.snapshot(chat).busyChats.includes(chat);i++)await delay(5);
  assert.ok(!app.snapshot(chat).busyChats.includes(chat));
}

test('重开私聊重试失败轮次，保留一次原输入、引用布局及原图',async t=>{
  let fail=true;
  const {app,root,reopen}=await office(t,()=>{if(fail)throw Error('暂时离线');return '重新完成';});
  const chat='kbot', sourcePath=join(root,'照片.png'),data='iVBORw0KGgo=';
  await app.submit({chat,parts:['请审阅',{kind:'file',value:join(root,'报告.md')},
    {kind:'image',value:'照片.png',sourcePath,data,thumb:'data:image/jpeg;base64,YQ=='},{kind:'bot',value:'kbot'}]});
  await idle(app,chat);
  const before=app.snapshot(chat);
  const seq=before.messages[0].seq;
  assert.match(before.messages.at(-1).body,/暂时离线/);
  const again=reopen();
  assert.deepEqual(again.snapshot(chat).retryableTurn,{seq});
  fail=false;
  await again.retryTurn({chat,seq});
  await idle(again,chat);
  const after=again.snapshot(chat);
  assert.deepEqual(after.messages.map(m=>m.author),['user','kbot']);
  assert.equal(after.messages[1].body,'重新完成');
  assert.deepEqual(after.messageParts,before.messageParts);
  assert.equal(again.messageImage({chat,seq,pos:2}),data);
  assert.equal(after.retryableTurn,null);
  await assert.rejects(async()=>again.retryTurn({chat,seq}));
});

test('群聊全员失败可重新调度，保留原指定接单人，已有成员成功时不可重试',async t=>{
  let chosen,mode='失败';
  const speakers=[];
  const {app}=await office(t,turn=>{
    if(turn.lightweight)return JSON.stringify({members:[chosen],discussion:true});
    speakers.push(turn.bot.id);
    if(mode==='失败' || mode==='部分成功' && turn.bot.id===chosen)throw Error('未连接');
    return '已回复';
  });
  const peer=app.saveBot({name:'同事',engine:'cli'});
  const chat=app.createGroup({title:'审阅',members:['kbot',peer]});
  chosen='kbot';
  for(const actor of [peer,undefined]) {
    mode='失败';
    await assert.rejects(app.run({chat,actor,text:'介绍进度'}),/未连接/);
    const seq=app.snapshot(chat).messages.findLast(m=>m.author==='user').seq;
    assert.deepEqual(app.snapshot(chat).retryableTurn,{seq,...(actor && {actor})});
    mode='成功';chosen=actor?'kbot':peer;
    await app.retryTurn({chat,seq});
    await idle(app,chat);
    assert.equal(speakers.at(-1),peer);
    assert.equal(app.snapshot(chat).retryableTurn,null);
    chosen='kbot';
  }
  mode='失败';
  await app.run({chat,text:'@所有人 简单介绍'});
  const seq=app.snapshot(chat).messages.findLast(m=>m.author==='user').seq;
  assert.deepEqual(app.snapshot(chat).retryableTurn,{seq});
  mode='部分成功';
  await app.retryTurn({chat,seq});
  await idle(app,chat);
  const snapshot=app.snapshot(chat);
  assert.equal(snapshot.retryableTurn,null);
  assert.equal(snapshot.messages.filter(m=>m.seq>seq && m.author==='system').length,1);
});

test('CLI 私聊停止后可重试，忙态、暂停队列和归档会话均不能重试',async t=>{
  const started=Promise.withResolvers();
  let stopped=false;
  const {app}=await office(t,async turn=>{
    if(stopped)return '完成';
    started.resolve();
    await new Promise((_,reject)=>turn.signal.addEventListener('abort',()=>reject(Error('中断')),{once:true}));
  });
  const chat=app.saveBot({name:'命令行',engine:'cli'});
  const run=app.run({chat,text:'执行'});
  await started.promise;
  const seq=app.snapshot(chat).messages[0].seq;
  await assert.rejects(app.retryTurn({chat,seq}));
  await app.submit({chat,text:'排队'});
  app.stop(chat);
  await assert.rejects(run);
  assert.equal(app.snapshot(chat).retryableTurn,null);
  await assert.rejects(app.retryTurn({chat,seq}));
  app.removeQueued({chat,id:app.snapshot(chat).queue[0].id});
  assert.deepEqual(app.snapshot(chat).retryableTurn,{seq});
  await app.archiveBot(chat);
  assert.equal(app.snapshot(chat).retryableTurn,null);
  await assert.rejects(app.retryTurn({chat,seq}));
  app.restoreBot(chat);stopped=true;
  await app.retryTurn({chat,seq});
  await idle(app,chat);
  assert.deepEqual(app.snapshot(chat).messages.map(m=>m.body),['执行','完成']);
});

test('旧档案最后一条私聊输入可以重试，升级后仍保留先前轮次的系统提示',async t=>{
  const {app}=await office(t,()=> '恢复',s=>{
    s.db.exec('CREATE TABLE inflight(chat TEXT PRIMARY KEY,bot TEXT,action TEXT)');
    s.append('kbot','user','上一条');
    s.append('kbot','system','已取消');
    s.append('kbot','user','复核文件');
    s.append('kbot','system','未完成 · 暂时离线');
  });
  const chat='kbot';
  assert.deepEqual(app.snapshot(chat).retryableTurn,{seq:3});
  await app.retryTurn({chat,seq:3});
  await idle(app,chat);
  assert.deepEqual(app.snapshot(chat).messages.map(m=>m.body),['上一条','已取消','复核文件','恢复']);
});
