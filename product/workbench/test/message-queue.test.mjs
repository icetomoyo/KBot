import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { workbench } from '../core/workbench.mjs';
import { openStore } from '../core/store.mjs';

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(),'kbot-queue-'));
  const calls = [];
  const engine = {listProviders: () => [], async runTurn(turn) {
    const result = Promise.withResolvers();
    turn.signal.addEventListener('abort',()=>result.reject(Error('已停止')),{once:true});
    const input = turn.messages.at(-1).content.split('\n\n[工作台本轮上下文')[0];
    calls.push({input, ...result});
    return result.promise;
  }};
  let app = workbench({root,engine});
  app.saveConnection({name:'test',model:'test',baseUrl:'http://localhost:19000/v1',protocol:'openai',apiKey:'queue-secret'});
  t.after(async()=>{ app.close(); await rm(root,{recursive:true,force:true}); });
  return {app,root,calls,reopen() { app.close(); return app = workbench({root,engine}); }};
}

const flush = () => new Promise(resolve => setImmediate(resolve));
const send = (app,text,other) => app.submit({chat:'kbot',text,...other});

test('引导没有抵达模型时保留为暂停的队列项，重开后也不自动重发',async t=>{
  const root=await mkdtemp(join(tmpdir(),'kbot-steer-dropped-'));
  const entered=Promise.withResolvers(), finish=Promise.withResolvers();
  let runs=0;
  const engine={async runTurn(turn){
    runs++;
    const binding=turn.bindSteer({session:'session',run:'run',submit:async()=>({state:'queued'}),read:async()=>({state:'dropped'})});
    entered.resolve();
    await finish.promise;
    await binding.close();
    return '完成';
  }};
  let app=workbench({root,engine});
  t.after(async()=>{finish.resolve();await app.close();await rm(root,{recursive:true,force:true});});
  app.saveConnection({name:'local',model:'local',baseUrl:'http://127.0.0.1:1',protocol:'openai',apiKey:'fixture'});
  const original=app.run({chat:'kbot',text:'原问题'});
  await entered.promise;
  send(app,'稍后补充');
  const [item]=app.snapshot().queue;
  await app.steerQueued({chat:'kbot',id:item.id,run:item.steerRun});
  finish.resolve();await original;
  assert.equal(app.snapshot().queue[0].paused,'引导未送达，待继续');
  assert.deepEqual(app.snapshot().messages.map(m=>m.body),['原问题','完成']);
  await app.close();app=workbench({root,engine});
  assert.ok(app.snapshot().queue[0].paused);
  assert.equal(runs,1);
});

test('移除单独暂停的队首会继续发送下一条待发消息',async t=>{
  const {app,calls,root} = await fixture(t);
  send(app,'原问题'); await flush();
  send(app,'未送达的引导'); send(app,'后续问题');
  const [head]=app.snapshot().queue;
  const db=openStore(root);
  try {
    db.run("UPDATE queued_inputs SET paused=? WHERE id=?", '引导未送达，待继续', head.id);
  } finally { db.db.close(); }
  calls[0].resolve('完成'); await flush();
  assert.equal(calls.length,1);
  app.removeQueued({chat:'kbot',id:head.id}); await flush();
  assert.equal(calls[1]?.input,'后续问题');
  calls[1].resolve('完成'); await flush();
  assert.deepEqual(app.snapshot().queue,[]);
});

test('早期私聊引导按原问题归到历史回复，缺少关联的记录保留在原位',async t=>{
  const {app,root,reopen}=await fixture(t);
  const store=openStore(root);
  const seq=(author,body)=>Number(store.append('kbot',author,body).lastInsertRowid);
  let guide,reply,orphan;
  try {
    store.sessionBinding('kbot','kbot').save('old-session');
    const input=seq('user','原问题');
    guide=seq('user','补充说明');
    reply=seq('kbot','早期答复');
    store.run("INSERT INTO reply_links VALUES(?,'guidance','old-request')",guide);
    store.run("INSERT INTO branch_receipts VALUES(?,'old-session',?)",guide,input);
    store.run("INSERT INTO branch_turns(seq,reply,family,session,parent,head) VALUES(?,?,'family','old-session',0,'end')",input,reply);
    orphan=seq('user','另一条引导');
    store.run("INSERT INTO reply_links VALUES(?,'guidance','other-request')",orphan);
  } finally {store.db.close();}
  const expected=[{seq:guide,reply,work:null},{seq:orphan,reply:null,work:null}];
  assert.deepEqual(app.snapshot().guidance.map(row=>({...row})),expected);
  assert.deepEqual(reopen().snapshot().guidance.map(row=>({...row})),expected);
});

test('排队按提交顺序只发送一次；可移除，其他私聊独立，过期停止键不影响下一轮',async t=>{
  const {app,calls} = await fixture(t);
  const peer = app.saveBot({name:'审阅员',mode:'ask-on-write'});
  send(app,'第一条');
  const turnId = app.snapshot().live[0].turnId;
  send(app,'第二条',{afterTurn:turnId});
  send(app,'撤下这一条');
  app.submit({chat:'kbot',parts:['第四条']});
  const removed = app.snapshot().queue[1].id;
  app.removeQueued({chat:peer,id:removed});
  assert.equal(app.snapshot().queue.length,3);
  app.removeQueued({chat:'kbot',id:removed});
  send(app,'独立私聊',{chat:peer});
  await flush();
  assert.deepEqual(calls.map(x=>x.input),['第一条','独立私聊']);
  assert.deepEqual(app.snapshot().messages.map(m=>m.body),['第一条']);
  calls[1].resolve('独立完成'); calls[0].resolve('第一份'); await flush();
  assert.equal(app.stop({chat:'kbot',turnId}),false);
  assert.equal(calls[2].input,'第二条');
  calls[2].resolve('第二份'); await flush();
  assert.equal(calls[3].input,'第四条');
  calls[3].resolve('第四份'); await flush();
  assert.deepEqual(app.snapshot().queue,[]);
  assert.deepEqual(app.snapshot().messages.map(m=>m.body),['第一条','第一份','第二条','第二份','第四条','第四份']);
});

test('停止或失败保留待发内容，手动继续；过期的排队动作不能立即开始新工作',async t=>{
  const {app,calls} = await fixture(t);
  send(app,'首轮'); await flush();
  const turnId = app.snapshot().live[0].turnId;
  send(app,'下一轮'); send(app,'再下一轮');
  assert.equal(app.stop({chat:'kbot',turnId}),true);
  await flush();
  assert.deepEqual(app.snapshot().queue.map(r=>r.paused),['本轮已停止','本轮已停止']);
  assert.equal(calls.length,1);
  send(app,'换个方向'); await flush();
  assert.equal(calls[1].input,'换个方向');
  calls[1].resolve('单独完成'); await flush();
  assert.equal(app.snapshot().queue.length,2);
  app.resumeQueue('kbot'); await flush();
  calls[2].reject(Error('服务中断')); await flush();
  assert.equal(app.snapshot().queue[0].paused,'上一轮未完成');
  app.resumeQueue('kbot'); await flush();
  calls[3].resolve('完成'); await flush();
  send(app,'稍后发送',{afterTurn:turnId});
  assert.equal(calls.length,4);
  assert.match(app.snapshot().queue[0].paused,/原轮次已结束/);
});

test('重开后待发消息保持暂停，移除或清空均不触发模型请求', async t=>{
  const {root,reopen,calls} = await fixture(t);
  // Simulate two rows committed before shutdown; neither has an inflight receipt.
  const db = openStore(root);
  for (const text of ['第一条','第二条'])
    db.run("INSERT INTO queued_inputs(chat,payload,preview) VALUES('kbot',?,?)",JSON.stringify({text}),text);
  db.db.close();
  const reopened = reopen();
  const rows = reopened.snapshot().queue;
  assert.deepEqual(rows.map(r=>r.paused),['重新打开后待继续','重新打开后待继续']);
  reopened.removeQueued({chat:'kbot',id:rows[0].id});
  await reopened.clearChat('kbot');
  assert.deepEqual(reopened.snapshot().queue,[]);
  assert.equal(calls.length,0);
});

test('工作结束与排队点击同时发生，成功后自然发送，停止后等待用户继续',async t=>{
  const {app,calls} = await fixture(t);
  send(app,'正在完成'); await flush();
  const first = app.snapshot().live[0].turnId;
  calls[0].resolve('已交付'); await flush();
  send(app,'接着办',{afterTurn:first}); await flush();
  assert.equal(calls[1].input,'接着办');
  const second = app.snapshot().live[0].turnId;
  app.stop({chat:'kbot',turnId:second}); await flush();
  send(app,'原本准备排队',{afterTurn:second}); await flush();
  assert.equal(calls.length,2);
  assert.equal(app.snapshot().queue[0].preview,'原本准备排队');
  assert.ok(app.snapshot().queue[0].paused);
});
