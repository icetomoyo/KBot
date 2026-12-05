import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { workbench } from '../core/workbench.mjs';
import { dutyTrigger } from '../desktop/duty-schedule.mjs';
import { openStore } from '../core/store.mjs';
import { engineRegistry } from '../engines/registry.mjs';

async function setup(t, prepare) {
  const root=await mkdtemp(join(tmpdir(),'kbot-long-term-'));
  prepare?.(root);
  const log=[]; let now=+new Date(2026,11,4,9,1); // Friday, local time
  const adapter=id=>({id,name:id,capabilities:{providerManaged:false},async runTurn(turn){
    log.push(turn); return '[静默]';
  }});
  const opts={root,engines:engineRegistry([adapter('kodax'),adapter('cli')]),clock:()=>now};
  let app=workbench(opts);
  t.after(async()=>{app.close();await rm(root,{recursive:true,force:true});});
  return {root,log,get app(){return app},reopen(){app.close();app=workbench(opts)},at(day,h,m){now=+new Date(2026,11,day,h,m)}};
}
test('旧档案重开后保留日历、定时相位、观察指纹与中断核对记录',async t=>{
  const due=+new Date(2026,11,4,9,0,15);
  const s=await setup(t,root=>{
    const db=new DatabaseSync(join(root,'workbench.sqlite'));
    db.exec('CREATE TABLE duties(id TEXT PRIMARY KEY,chat TEXT,bot TEXT,goal TEXT,kind TEXT,period INTEGER,path TEXT,due INTEGER,marker TEXT,missed TEXT,enabled INTEGER,state TEXT,lastAdvice TEXT,calendar TEXT,reviewNote TEXT)');
    const add=db.prepare("INSERT INTO duties VALUES(?,'kbot','kbot','核对',?,?,?, ?,?,'merge',?,?,'',?,?)");
    add.run('interval','timer',30000,'',due,'',1,'就绪',null,null);
    add.run('calendar','schedule',3600000,'',due,'',0,'已暂停',JSON.stringify({frequency:'weekly',weekday:5,time:'10:30'}),null);
    add.run('file','watch',3600000,join(root,'notes'),due,'old-marker',0,'待核对',null,'核对目录');
    db.close();
  });
  const rows=()=>Object.fromEntries(s.app.snapshot().duties.map(d=>[d.id,d]));
  const original=rows();
  assert.ok(original.interval.triggers?.[0].id);
  assert.equal(original.interval.triggers[0].due,due);
  assert.equal(original.interval.triggers[0].seconds,30);
  assert.deepEqual(original.calendar.triggers[0].weekdays,[5]);
  assert.deepEqual(original.calendar.triggers[0].times,['10:30']);
  assert.equal(original.calendar.due,due);
  assert.equal(original.calendar.enabled,0);
  assert.equal(original.file.triggers[0].marker,'old-marker');
  assert.equal(original.file.due,null);
  assert.equal(original.file.state,'待核对');
  assert.equal(original.file.reviewNote,'核对目录');
  s.reopen();
  assert.deepEqual(rows(),original);
  await s.app.tick({wake:true});
  assert.equal(s.log.length,1);
  assert.equal(rows().interval.due,+new Date(2026,11,4,9,1,15));
  assert.equal(rows().interval.triggers[0].due,rows().interval.due);
});
test('local calendar rolls over midnight and weekends, merging or skipping missed runs once',async t=>{
  const s=await setup(t), specs=[['daily',5],['weekdays',7],['weekly',8]];
  for(const [frequency,first] of specs){
    await s.app.createDuty({bot:'kbot',chat:'kbot',goal:frequency,kind:'schedule',frequency,time:'09:00',weekday:2,missed:frequency==='weekdays'?'skip':'merge'});
    assert.equal(s.app.snapshot().duties.find(d=>d.goal===frequency).due,+new Date(2026,11,first,9));
  }
  s.at(8,12,0); s.reopen(); await s.app.tick({wake:true});await s.app.tick({wake:true});
  assert.equal(s.log.length,2);
  for(const d of s.app.snapshot().duties) assert.equal(d.due,+new Date(2026,11,d.goal==='weekly'?15:9,9));
  s.at(9,9,0);await s.app.tick();await s.app.tick();assert.equal(s.log.length,4);
});
test('一条职责合并同刻日历规则，保留各自的下次时间，跨周末继续',async t=>{
  const s=await setup(t), local=(day,hour)=>+new Date(2026,11,day,hour);
  const id=await s.app.createDuty({bot:'kbot',chat:'kbot',goal:'定点核对',triggers:[
    {kind:'schedule',frequency:'daily',times:['18:00','10:00','12:00','10:00']},
    {kind:'schedule',frequency:'weekly',times:['10:00'],weekdays:[5,1,5]}
  ]});
  const duty=()=>s.app.snapshot().duties[0];
  const original=duty().triggers;
  assert.equal(original.length,2);
  assert.deepEqual(original[0].times,['10:00','12:00','18:00']);
  assert.deepEqual(original[1].weekdays,[1,5]);
  assert.deepEqual(s.app.teamOverview().duties[0].triggers,original);
  assert.equal(dutyTrigger(duty()),'每日 10:00、12:00、18:00（本机时间）；每周一、五 10:00（本机时间）');
  await s.app.updateDuty({id,goal:'定点核对更新',missed:'skip'});
  s.reopen();assert.deepEqual(duty().triggers,original);
  s.at(4,10,0);await s.app.tick();await s.app.tick();
  assert.equal(s.log.length,1);
  assert.equal(duty().due,local(4,12));
  assert.deepEqual(duty().triggers.map(t=>t.due),[local(4,12),local(7,10)]);
  s.at(7,10,0);await s.app.tick({wake:true});
  assert.equal(s.log.length,2);
  assert.deepEqual(duty().triggers.map(t=>t.due),[local(7,12),local(11,10)]);
  s.at(8,0,0);await s.app.tick({wake:true});assert.equal(s.log.length,2);
  assert.equal(duty().due,local(8,10));
});
test('directory watch observes nested creates, size changes and removals, ignores private files and dependencies',async t=>{
  const s=await setup(t),dir=join(s.root,'materials'), path=join(dir,'notes','one.txt');
  await mkdir(join(dir,'notes'),{recursive:true});
  await s.app.createDuty({bot:'kbot',chat:'kbot',goal:'观察',kind:'watch',path:dir});
  for(const d of ['.git','node_modules']) {await mkdir(join(dir,d));await writeFile(join(dir,d,'a'),'x');}
  await writeFile(join(dir,'auth.json'),'synthetic');await s.app.tick();assert.equal(s.log.length,0);
  await writeFile(path,'one');await s.app.tick();await writeFile(path,'extended');await s.app.tick();
  await rm(path);await s.app.tick();await s.app.tick();assert.equal(s.log.length,3);
  await assert.rejects(s.app.createDuty({bot:'kbot',chat:'kbot',goal:'禁止',kind:'watch',path:join(dir,'auth.json')}));
});
test('编辑定时职责时留空首次执行保持相位，替换多规则时仅重排修改项',async t=>{
  const s=await setup(t),local=(h,m,sec)=>+new Date(2026,11,4,h,m,sec);
  const id=await s.app.createDuty({chat:'kbot',bot:'kbot',goal:'汇报',kind:'timer',seconds:90,firstAt:local(9,1,30)});
  const duty=()=>s.app.snapshot().duties[0];
  const timer=duty().triggers[0];
  s.at(4,9,2);await s.app.tick();
  await s.app.updateDuty({id,kind:'timer',goal:'汇报进展',seconds:90,firstAt:''});
  assert.equal(duty().due,local(9,3,0));
  assert.equal(duty().triggers[0].id,timer.id);
  await s.app.updateDuty({id,triggers:[{kind:'schedule',frequency:'weekly',weekday:5,time:'12:00'},duty().triggers[0]]});
  const [calendar,interval]=duty().triggers;
  await s.app.updateDuty({id,triggers:[interval,{...calendar,times:['11:00']}]});
  assert.deepEqual(duty().triggers[0],interval);
  assert.equal(duty().triggers[1].id,calendar.id);
  assert.deepEqual(duty().triggers.map(t=>t.due),[local(9,3,0),local(11,0,0)]);
});
test('legacy memory migrates once; each engine receives only its own topic updates',async t=>{
  const s=await setup(t), helper=s.app.saveBot({name:'外部',engine:'cli',mode:'full-access'});
  const old=openStore(s.root);old.run("UPDATE bots SET memory='旧要求' WHERE id='kbot'");old.db.close();s.reopen();
  const legacy=s.app.listMemories('kbot')[0];
  assert.equal(legacy.content,'旧要求');
  for(const [bot,topic,content] of [['kbot','格式','草稿'],['kbot','格式','定版'],[helper,'风格','简短']]) s.app.saveMemory({bot,topic,content});
  s.app.deleteMemory({bot:'kbot',topic:legacy.topic});s.reopen();
  assert.deepEqual(s.app.listMemories('kbot').map(m=>m.content),['定版']);
  for(const bot of ['kbot',helper]) await s.app.run({chat:bot,text:'核对记忆'});
  for (const turn of s.log) assert.doesNotMatch(turn.bot.role,/本人长期记忆|本机时间/);
  assert.match(s.log[0].messages.at(-1).content,/定版/);assert.doesNotMatch(s.log[0].messages.at(-1).content,/简短|旧要求/);
  assert.match(s.log[1].messages.at(-1).content,/简短/);assert.doesNotMatch(s.log[1].messages.at(-1).content,/定版/);
});

test('改目标保留原触发点；暂停时改时间再恢复只在新时刻触发一次',async t=>{
  const s=await setup(t);
  const id=await s.app.createDuty({chat:'kbot',bot:'kbot',goal:'旧目标',kind:'schedule',frequency:'daily',time:'10:00'});
  s.app.toggleDuty({id,enabled:false});
  await s.app.updateDuty({id,goal:'新目标',time:'11:00'});
  s.reopen();
  assert.equal(s.app.snapshot().duties[0].enabled,0);
  s.app.toggleDuty({id,enabled:true});
  s.at(4,10,0); await s.app.tick();assert.equal(s.log.length,0);
  s.at(4,11,0); await s.app.tick();await s.app.tick();
  assert.equal(s.log.length,1);assert.match(s.log[0].messages.at(-1).content,/新目标/);
  assert.equal(s.app.snapshot().duties[0].id,id);
  s.app.deleteDuty(id);s.reopen();s.at(7,11,0);await s.app.tick();assert.equal(s.log.length,1);
});
