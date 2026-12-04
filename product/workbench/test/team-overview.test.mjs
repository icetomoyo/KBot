import assert from 'node:assert/strict';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { workbench } from '../core/workbench.mjs';

async function until(read) {
  for (let i=0; i<150; i++) {
    const value = read();
    if (value) return value;
    await delay(10);
  }
  assert.fail('总控状态未按预期更新');
}

test('团队总控按原会话处理并发审批、排队、待补件与职责', async t => {
  const root = await mkdtemp(join(tmpdir(),'kbot-overview-'));
  let writer, checker, inspections=0, assignmentGoal='';
  const engine = {async runTurn(turn) {
    const input = turn.messages.at(-1).content;
    const call = (name,args) => turn.tools.find(tool => tool.name===name).execute(args);
    if (input.startsWith('记入')) return call('memory',{action:'save',topic:'项目编号',content:'R-41'});
    if (input.startsWith('请派')) {
      const botId = input.startsWith('请派核对') ? checker : writer;
      return call('manage_task',{action:'assign',botId,goal:assignmentGoal});
    }
    if (input.includes('来自 KBot 的后台派单')) return call('request_assignment_input',{question:'需要原始凭证编号'});
    if (input.startsWith('等待停止')) {
      await once(turn.signal,'abort');
      turn.signal.throwIfAborted();
    }
    inspections++;
    return JSON.stringify({report:'已检查库存',suggestion:{topic:'库存核对',body:'需要再比对出库单'}});
  }};
  const app = workbench({root,engine});
  t.after(async () => { app.close(); await rm(root,{recursive:true,force:true}); });
  const connection = app.saveConnection({name:'回环',protocol:'openai',model:'demo',baseUrl:'http://127.0.0.1:1',apiKey:'test-secret'});
  app.saveBot({id:'kbot',name:'KBot',connection,mode:'full-access'});
  writer = app.saveBot({name:'票据员',connection,mode:'ask-on-write'});
  checker = app.saveBot({name:'核对员',connection,mode:'ask-on-write'});
  const duty = await app.createDuty({bot:checker,chat:checker,kind:'timer',seconds:3600,goal:'核对库存'});
  await app.runDuty(duty);
  assert.equal(inspections,1);
  for (const chat of [writer,checker]) app.submit({chat,text:'记入项目编号'});
  const overview = () => app.teamOverview();
  await until(() => overview().pending.length===2);
  app.submit({chat:writer,text:'下一个输入'});
  assignmentGoal='核算材料';
  await app.run({chat:'kbot',text:'请派票据员'});
  const view = overview();
  assert.deepEqual(app.snapshot().overviewBadge,{pendingCount:2,runningCount:2,suggestionCount:1});
  assert.deepEqual(view.running.map(r=>r.chat).sort(),[writer,checker].sort());
  assert.ok(view.running.every(r=>r.goal==='记入项目编号'));
  assert.ok(view.running.every(r=>r.turnId && r.participants.includes(r.bot) && r.started && r.chatTitle && r.label));
  assert.ok(view.pending.every(r=>r.createdAt && r.chat===r.bot && r.chatTitle===r.botName && r.label));
  const pendingFor = id => view.pending.find(p=>p.chat===id);
  assert.equal(view.suggestions[0].duty,duty);
  assert.equal(view.suggestions[0].dutyGoal,'核对库存');
  assert.equal(view.suggestions[0].chat,checker);
  assert.ok(view.duties.some(d=>d.id===duty && d.bot===checker && d.category==='启用'));
  assert.ok(view.recentWork.some(w=>w.origin==='duty' && w.bot===checker && w.ended>=w.started && w.durationMs>=0));
  const queued = view.queued.filter(q=>q.chat===writer);
  assert.equal(queued.length,2);
  assert.ok(queued.some(q=>q.taskId && q.originChat==='kbot'));
  for (const row of queued) app.removeQueued({chat:row.chat,id:row.queueId});
  assert.equal(overview().queued.length,0);
  app.decide({...pendingFor(writer),allow:true});
  app.decide({...pendingFor(checker),allow:false});
  await until(() => overview().running.length===0);
  assert.deepEqual(app.listMemories(writer).map(m=>m.content),['R-41']);
  assert.deepEqual(app.listMemories(checker),[]);
  app.suggestion({...view.suggestions[0],choice:'忽略'});
  assert.equal(overview().suggestions.length,0);
  app.toggleDuty({id:duty,enabled:false});
  assert.ok(overview().duties.some(d=>d.id===duty && d.category==='暂停'));
  await app.runDuty(duty);
  assert.equal(inspections,2);

  assignmentGoal='补查发票编号';
  await app.run({chat:'kbot',text:'请派核对员'});
  const waiting = await until(() => overview().queued.find(row=>row.state==='待补件'));
  assert.equal(waiting.originChat,'kbot');
  assert.equal(waiting.queueId,null);
  assert.ok(waiting.taskId);
  app.submit({chat:writer,text:'等待停止'});
  const current = await until(() => overview().running.find(row=>row.chat===writer));
  assert.equal(app.stop({chat:writer,turnId:'过期轮次'}),false);
  assert.equal(app.stop({chat:writer,turnId:current.turnId}),true);
  await until(() => !overview().running.some(row=>row.chat===writer));
  assert.equal(app.snapshot(writer).messages.at(-1).body,'已取消');
});


test('今日完成按本地日界统计成功记录，不受近期列表上限影响', async t => {
  const root=await mkdtemp(join(tmpdir(),'kbot-overview-day-'));
  const start=new Date(2026,11,4).getTime(), next=new Date(2026,11,5).getTime();
  let now=start+3000;
  const app=workbench({root,engine:{async runTurn(){return "完成";}},clock:()=>now});
  t.after(async()=>{await app.close();await rm(root,{recursive:true,force:true});});
  const db=new DatabaseSync(join(root,'workbench.sqlite'));
  try {
    const add=db.prepare(`INSERT INTO bot_work(id,chat,bot,origin,state,started,ended)
      VALUES(?,'kbot','kbot',?,?,?,?)`);
    for(let n=0;n<24;n++) add.run('done-'+n,'duty','已回复',start-1,start+n);
    for(const [id,origin,state,ended] of [
      ['quiet','duty','静默结束',start],['past','direct','已回复',start-1],
      ['next','assignment','已回复',next],['failure','assignment','未完成',start],
      ['cancel','group','已取消',start],['nested','delegation','已回复',start]
    ]) add.run(id,origin,state,start-10,ended);
  } finally {db.close();}
  const overview=app.teamOverview({includeCompleted:true});
  assert.equal(overview.completedCount,25);
  assert.equal(overview.completed.length,25);
  assert.equal(overview.recentWork.length,20);
  assert.equal(app.teamOverview().completed,undefined);
  now=next;
  assert.deepEqual(app.teamOverview({includeCompleted:true}).completed.map(row=>row.id),['next']);
});
