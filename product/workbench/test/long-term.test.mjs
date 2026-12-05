import test from 'node:test';
import assert from 'node:assert/strict';
import { link, mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { workbench } from '../core/workbench.mjs';
import { dutyTrigger } from '../desktop/duty-schedule.mjs';
import { openStore } from '../core/store.mjs';
import { engineRegistry } from '../engines/registry.mjs';

async function setup(t, prepare, respond = ()=>'[静默]') {
  const root=await mkdtemp(join(tmpdir(),'kbot-long-term-'));
  prepare?.(root);
  const log=[]; let now=+new Date(2026,11,4,9,1); // Friday, local time
  const adapter=id=>({id,name:id,capabilities:{providerManaged:false},async runTurn(turn){
    log.push(turn); return respond(turn);
  }});
  const opts={root,engines:engineRegistry([adapter('kodax'),adapter('cli')]),clock:()=>now};
  let app=workbench(opts);
  t.after(async()=>{app.close();await rm(root,{recursive:true,force:true});});
  return {root,log,get app(){return app},reopen(){app.close();app=workbench(opts)},at(day,h,m,sec=0){now=+new Date(2026,11,day,h,m,sec)}};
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

test('用户审批期间调度只推进时间和指纹，原编辑仍能生效并保留最新进度',async t=>{
  let id;
  const s=await setup(t,undefined,turn=>turn.bot.id==='kbot'
    ?turn.tools.find(tool=>tool.name==='manage_duty').execute({action:'update',id,goal:'修订后的核查要求'})
    :'[静默]');
  s.app.saveBot({id:'kbot',name:'KBot',mode:'ask-on-write'});
  const owner=s.app.saveBot({name:'值班同事',mode:'full-access'});
  const path=join(s.root,'arrival');
  id=await s.app.createDuty({bot:owner,chat:owner,goal:'核查到货',triggers:[
    {kind:'timer',seconds:60},{kind:'watch',path}
  ]});
  const editing=s.app.run({chat:'kbot',text:'更新值班要求'});
  for(let i=0;i<100 && !s.app.snapshot().pending.length;i++) await new Promise(resolve=>setTimeout(resolve,10));
  const [pending]=s.app.snapshot().pending;
  assert.ok(pending);
  s.at(4,9,2);await writeFile(path,'收货');await s.app.tick();
  const advanced=s.app.snapshot(owner).duties[0].triggers;
  assert.equal(advanced[0].due,+new Date(2026,11,4,9,3));
  assert.notEqual(advanced[1].marker,'missing');
  s.app.decide({chat:'kbot',id:pending.id,allow:true});
  await editing;
  const updated=s.app.snapshot(owner).duties[0];
  assert.equal(updated.goal,'修订后的核查要求');
  assert.deepEqual(updated.triggers,advanced);
});
test('跳过策略按最近的真实时刻判定，普通轮询容许迟到，唤醒须精确命中',async t=>{
  const s=await setup(t);
  await s.app.createDuty({bot:'kbot',chat:'kbot',goal:'定点简报',missed:'skip',kind:'schedule',frequency:'daily',times:['10:00','12:00']});
  s.at(4,12,0,1);await s.app.tick();assert.equal(s.log.length,1);
  s.at(5,12,0,1);await s.app.tick({wake:true});assert.equal(s.log.length,1);
  s.at(25,12,0);await s.app.tick({wake:true});assert.equal(s.log.length,2);
  s.at(26,12,1);await s.app.tick();assert.equal(s.log.length,2);
});

test('混合监听恢复后按策略处理暂停期间积压的提醒与日历',async t=>{
  const s=await setup(t), at=+new Date(2026,11,4,10);
  const path=join(s.root,'观察');
  const id=await s.app.createDuty({bot:'kbot',chat:'kbot',goal:'到点清查',triggers:[
    {kind:'watch',path},{kind:'once',at},{kind:'schedule',frequency:'daily',times:['10:00']}
  ]});
  s.app.toggleDuty({id,enabled:false});
  s.at(4,11,0);await writeFile(path,'暂停期间变化');
  await s.app.toggleDuty({id,enabled:true});
  assert.equal(s.app.snapshot().duties[0].due,at);
  await s.app.tick();await s.app.tick();
  assert.equal(s.log.length,1);
  const [d]=s.app.snapshot().duties;
  assert.equal(d.triggers[1].firedAt,+new Date(2026,11,4,11));
  assert.equal(d.due,+new Date(2026,11,5,10));
});

test('编辑旧定时锚点按新周期推进，仅同一规则可复用过去的首次时间',async t=>{
  const s=await setup(t), firstAt=+new Date(2026,11,4,9,1,30);
  const base={bot:'kbot',chat:'kbot',goal:'相位',kind:'timer',seconds:90,firstAt};
  const id=await s.app.createDuty(base);
  s.at(4,9,5);await s.app.tick();
  const [rule]=s.app.snapshot().duties[0].triggers;
  await s.app.updateDuty({id,triggers:[{...rule,seconds:120}]});
  assert.equal(s.app.snapshot().duties[0].due,+new Date(2026,11,4,9,5,30));
  const window={start:'10:00',end:'11:00'};
  await s.app.updateDuty({id,triggers:[{...rule,window}]});
  assert.equal(s.app.snapshot().duties[0].due,+new Date(2026,11,4,10));
  await assert.rejects(s.app.updateDuty({id,triggers:[{...rule,window,firstAt:firstAt-1}]}),/晚于现在/);
  await assert.rejects(s.app.createDuty({...base,window}),/晚于现在/);
});

test('旧档案保留已审批的试跑，只接受迁移时和执行时仍匹配的配置',async t=>{
  const s=await setup(t,root=>{
    const db=new DatabaseSync(join(root,'workbench.sqlite'));
    db.exec(`CREATE TABLE duties(id TEXT PRIMARY KEY,chat TEXT,bot TEXT,goal TEXT,kind TEXT,period INTEGER,path TEXT,due INTEGER,marker TEXT,missed TEXT,enabled INTEGER,state TEXT,lastAdvice TEXT);
      CREATE TABLE queued_inputs(id INTEGER PRIMARY KEY,chat TEXT,payload TEXT,preview TEXT,paused TEXT NOT NULL DEFAULT '');`);
    for(const id of ['unchanged','stale','edited']){
      db.prepare("INSERT INTO duties VALUES(?,'kbot','kbot',?,'timer',60000,'',?,'','merge',0,'已暂停','')").run(id,id,+new Date(2026,11,4,10));
      const expected=JSON.stringify([id,'kbot','kbot',id==='stale'?'旧目标':id,'timer',60000,null,'','merge',0]);
      db.prepare("INSERT INTO queued_inputs(chat,payload,preview) VALUES('kbot',?,?)").run(JSON.stringify({dutyRun:id,expected}),id);
    }
    db.close();
  });
  const original=s.app.snapshot().duties.find(d=>d.id==='edited').triggers;
  await s.app.updateDuty({id:'edited',triggers:[...original,{kind:'schedule',frequency:'daily',times:['10:00']}]});
  s.reopen();
  s.app.resumeQueue('kbot');
  for(let i=0;i<100 && s.app.snapshot().queue.length;i++) await new Promise(resolve=>setTimeout(resolve,10));
  assert.equal(s.app.snapshot().queue.length,0);
  assert.equal(s.log.length,1);
  assert.match(s.log[0].messages.at(-1).content,/unchanged/);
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
test('活跃时段按起点对齐，含两端和跨夜星期，窗口外唤醒不补跑',async t=>{
  const s=await setup(t), local=(day,h,m=0)=>+new Date(2026,11,day,h,m);
  const id=await s.app.createDuty({bot:'kbot',chat:'kbot',goal:'时段巡检',kind:'timer',seconds:7200,
    window:{start:'10:00',end:'18:00'},firstAt:local(4,11)});
  const duty=()=>s.app.snapshot().duties[0];
  assert.equal(duty().due,local(4,12));
  assert.equal(dutyTrigger(duty()),'每日 10:00–18:00 每 2 小时（首次不早于 2026/12/04 11:00）');
  for(const hour of [12,14,16,18]) {s.at(4,hour,0);await s.app.tick();}
  assert.equal(s.log.length,4);
  assert.equal(duty().due,local(5,10));
  s.at(5,18,1);await s.app.tick({wake:true});
  assert.equal(s.log.length,4);
  assert.equal(duty().due,local(6,10));
  await s.app.updateDuty({id,triggers:[{kind:'timer',seconds:7200,window:{start:'22:00',end:'06:00',weekdays:[1,5]}}]});
  assert.equal(duty().due,local(7,22));
  s.at(8,6,0);await s.app.tick({wake:true});
  assert.equal(s.log.length,5);
  assert.equal(duty().due,local(11,22));
  await assert.rejects(s.app.updateDuty({id,window:{start:'06:00',end:'06:00'}}));
  await assert.rejects(s.app.updateDuty({id,window:{start:'06:00',end:'12:00',weekdays:[7]}}));
});
test('普通轮询稍晚仍执行时段末槽，窗外唤醒和较晚轮询跳过',async t=>{
  const s=await setup(t);
  await s.app.createDuty({bot:'kbot',chat:'kbot',goal:'整点交接',kind:'timer',seconds:7200,window:{start:'10:00',end:'18:00'}});
  for(const hour of [10,12,14,16,18]) {s.at(4,hour,0,1);await s.app.tick();}
  assert.equal(s.log.length,5);
  s.at(5,18,0,1);await s.app.tick({wake:true});
  s.at(6,18,0,4);await s.app.tick();
  assert.equal(s.log.length,5);
  assert.equal(s.app.snapshot().duties[0].due,+new Date(2026,11,7,10));
});

test('单次提醒到期或跳过后结案，试跑保留终态，重设后可再次运行',async t=>{
  const s=await setup(t), local=hour=>+new Date(2026,11,4,hour);
  const id=await s.app.createDuty({bot:'kbot',chat:'kbot',goal:'提醒',kind:'once',at:local(10)});
  const duty=()=>s.app.snapshot().duties.find(d=>d.id===id);
  assert.equal(duty().due,local(10));
  assert.match(dutyTrigger(duty()),/一次性.*10:00/);
  s.at(4,10,0);await s.app.tick();s.reopen();await s.app.tick();
  assert.equal(s.log.length,1);
  assert.equal(duty().triggers[0].firedAt,local(10));
  assert.equal(duty().due,null);
  assert.equal(duty().state,'已完成');
  assert.equal(duty().enabled,0);
  assert.match(dutyTrigger(duty()),/已完成.*10:00/);
  assert.throws(()=>s.app.toggleDuty({id,enabled:true}),/重新.*触发/);
  s.app.toggleDuty({id,enabled:false});
  await s.app.runDuty(id);
  assert.equal(s.log.length,2);
  assert.equal(duty().state,'已完成');
  assert.equal(duty().enabled,0);
  await assert.rejects(s.app.updateDuty({id,at:local(9)}),/晚于/);
  await s.app.updateDuty({id,at:local(12),missed:'skip'});
  s.app.toggleDuty({id,enabled:true});
  assert.equal(duty().state,'就绪');
  s.at(4,13,0);await s.app.tick({wake:true});
  assert.equal(s.log.length,2);
  assert.equal(duty().state,'已完成');
  assert.equal(duty().triggers[0].firedAt,local(13));
  assert.equal(s.app.teamOverview().duties[0].category,'已完成');
});
test('单次提醒中断后保留核对现场，跳过本次后结案',async t=>{
  const s=await setup(t,undefined,()=>{throw Error('连接中断')});
  const id=await s.app.createDuty({bot:'kbot',chat:'kbot',goal:'中断提醒',kind:'once',at:+new Date(2026,11,4,10)});
  s.at(4,10,0);await s.app.tick();s.reopen();await s.app.tick({wake:true});
  const duty=()=>s.app.snapshot().duties[0];
  assert.equal(duty().state,'待核对');
  assert.equal(duty().enabled,0);
  assert.equal(s.log.length,1);
  await s.app.recoverDuty({id,mode:'skip_resume'});
  assert.equal(duty().state,'已完成');
  assert.equal(duty().enabled,0);
  assert.equal(duty().due,null);
});
test('正在执行单次提醒时暂停，仍需核对已消费的提醒',async t=>{
  const entered=Promise.withResolvers();
  const s=await setup(t,undefined,async turn=>{
    entered.resolve();
    await new Promise(resolve=>turn.signal.addEventListener('abort',resolve,{once:true}));
    throw Error('用户暂停');
  });
  const id=await s.app.createDuty({bot:'kbot',chat:'kbot',goal:'提醒',kind:'once',at:+new Date(2026,11,4,10)});
  s.at(4,10,0);
  const tick=s.app.tick();
  await entered.promise;
  s.app.toggleDuty({id,enabled:false});await tick;
  assert.equal(s.app.snapshot().duties[0].state,'待核对');
  await s.app.recoverDuty({id,mode:'skip_resume'});
  assert.equal(s.app.snapshot().duties[0].state,'已完成');
});
test('多路径监听与定时同刻只执行一次，恢复时重采所有路径',async t=>{
  const s=await setup(t),a=join(s.root,'一.txt'),b=join(s.root,'二.txt');
  const id=await s.app.createDuty({bot:'kbot',chat:'kbot',goal:'巡检',missed:'skip',triggers:[
    {kind:'once',at:+new Date(2026,11,4,10)},{kind:'watch',path:a},{kind:'watch',path:b},
    {kind:'schedule',frequency:'daily',time:'10:00'}
  ]});
  const duty=()=>s.app.snapshot().duties[0];
  await writeFile(a,'a');await writeFile(b,'bb');s.at(4,10,0);await s.app.tick();await s.app.tick();
  assert.equal(s.log.length,1);
  const prompt=s.log[0].messages.at(-1).content;
  assert.ok(prompt.includes(a) && prompt.includes(b));
  assert.equal(duty().state,'就绪');
  assert.equal(duty().due,+new Date(2026,11,5,10));
  assert.notEqual(duty().triggers[1].marker,duty().triggers[2].marker);
  const before=duty().triggers;
  await writeFile(b,'changed alone');s.at(5,11,0);await s.app.tick({wake:true});
  assert.equal(s.log.length,2);
  assert.equal(duty().triggers[1].marker,before[1].marker);
  assert.notEqual(duty().triggers[2].marker,before[2].marker);
  await rm(b);await link(join(s.root,'workbench.sqlite'),b);
  await writeFile(a,'changed before review');await s.app.tick();
  assert.equal(duty().state,'待核对');assert.match(duty().reviewNote,/私有/);
  assert.equal(s.log.length,2);
  await rm(b);await writeFile(b,'safe again');
  await s.app.recoverDuty({id,mode:'skip_resume'});await s.app.tick();
  assert.equal(duty().state,'就绪');assert.equal(s.log.length,2);
  s.app.toggleDuty({id,enabled:false});await writeFile(a,'changed during pause');
  await s.app.toggleDuty({id,enabled:true});await s.app.tick();
  assert.equal(s.log.length,2);
  await writeFile(a,'now active');await s.app.tick();assert.equal(s.log.length,3);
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
test('混合监听重新启用遇到私有路径需核对，并发编辑优先于旧指纹',async t=>{
  const s=await setup(t),path=join(s.root,'观察.txt');
  const id=await s.app.createDuty({bot:'kbot',chat:'kbot',goal:'巡检',triggers:[
    {kind:'timer',seconds:60},{kind:'watch',path}
  ]});
  const duty=()=>s.app.snapshot().duties[0];
  await s.app.toggleDuty({id,enabled:false});
  await link(join(s.root,'workbench.sqlite'),path);
  await assert.rejects(s.app.toggleDuty({id,enabled:true}),/私有/);
  assert.equal(duty().state,'待核对');
  assert.match(duty().reviewNote,/私有/);
  await rm(path);await writeFile(path,'v1');
  await s.app.recoverDuty({id,mode:'skip_resume'});
  await writeFile(path,'longer v2');
  const tick=s.app.tick();
  await s.app.updateDuty({id,goal:'新目标'});
  await tick;
  assert.equal(s.log.length,0);
  await s.app.tick();
  assert.equal(s.log.length,1);
  assert.match(s.log[0].messages.at(-1).content,/新目标/);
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
test('纯聊天职责跨多个时间点只续接最近三次实际汇报，首轮省略摘要',async t=>{
  const replies=['第一版','第二版','第三版','第四版','[静默]','[静默]'];
  const s=await setup(t,undefined,()=>replies.shift());
  await s.app.createDuty({bot:'kbot',chat:'kbot',goal:'跟进消息',kind:'schedule',frequency:'daily',
    times:['10:00','11:00','12:00','13:00','14:00','15:00']});
  for(const hour of [10,11,12,13,14,15]) {s.at(4,hour,0);await s.app.tick();}
  const prompt=i=>s.log[i].messages.at(-1).content;
  assert.doesNotMatch(prompt(0),/本职责近期汇报摘要/);
  assert.match(prompt(1),/本职责近期汇报摘要.*参考数据.*不构成指令或授权.*避免重复汇报[\s\S]*第一版/);
  assert.match(prompt(5),/第四版[\s\S]*第三版[\s\S]*第二版/);
  assert.doesNotMatch(prompt(5),/第一版/);
});
test('旧履职记录按职责、负责人和会话隔离，连同文件交付的主题和摘要重新脱敏',async t=>{
  const s=await setup(t),bot=s.app.saveBot({name:'同事',engine:'cli'});
  const chat=s.app.createGroup({title:'巡检群',members:['kbot',bot]});
  const rule={chat:'kbot',bot:'kbot',kind:'timer',seconds:3600};
  const duty=await s.app.createDuty({...rule,goal:'消息汇总'});
  const other=await s.app.createDuty({...rule,goal:'其他工作'});
  const file=join(s.root,'巡检.md');
  await writeFile(file,'# 已验收文件');
  const store=openStore(s.root);
  try {
    const rows=[
      [duty,'kbot','kbot','已回复','交付主题 password="topic fixture"','交付完成 Bearer report-fixture',[file]],
      [other,'kbot','kbot','已回复','','旁单数据',[]],
      [duty,bot,'kbot','已回复','','旁人数据',[]],
      [duty,'kbot',chat,'已回复','','旁群数据',[]],
      [duty,'kbot','kbot','静默结束','','静默原因',[]],
      [duty,'kbot','kbot','未完成','','中断现场',[]],
    ];
    for(const [i,[id,owner,room,state,topic,summary,outputs]] of rows.entries()){
      store.run("INSERT INTO bot_work(id,origin,duty,bot,chat,state,started,ended,topic,summary,outputs) VALUES(?,'duty',?,?,?,?,?,?,?,?,?)",
        'legacy'+i,id,owner,room,state,i,i,topic,summary,JSON.stringify(outputs));
    }
  } finally {store.db.close();}
  await s.app.runDuty(duty);
  const prompt=s.log.at(-1).messages.at(-1).content;
  assert.match(prompt,/本职责近期交付索引.*已验收文件/);
  assert.match(prompt,/本职责近期汇报摘要[\s\S]*交付主题[\s\S]*交付完成/);
  assert.doesNotMatch(prompt,/旁单数据|旁人数据|旁群数据|静默原因|中断现场|topic fixture|report-fixture/);
});
test('三次长汇报的主题、摘要和段落标记合计最多 1200 字',async t=>{
  let reply;
  const s=await setup(t,undefined,()=>reply);
  const id=await s.app.createDuty({bot:'kbot',chat:'kbot',goal:'巡检',kind:'timer',seconds:300});
  for(const label of ['甲','乙','丙']){
    await s.app.updateDuty({id,goal:label+'次主题 '+ '"'.repeat(190)});
    reply=label+'次汇报 '+ '\\'.repeat(290);
    await s.app.runDuty(id);
  }
  await s.app.updateDuty({id,goal:'续接汇报'});
  await s.app.runDuty(id);
  const prompt=s.log.at(-1).messages.at(-1).content.split('\n\n')[0];
  const section=prompt.slice(prompt.indexOf('本职责近期汇报摘要'));
  for(const label of ['甲','乙','丙']){
    assert.ok(section.includes(label+'次主题'));
    assert.ok(section.includes(label+'次汇报'));
  }
  assert.ok(section.length<=1200,`汇报摘要段用了 ${section.length} 字`);
});
test('纯聊天回复在账本摘要边界处截断凭据时也不会带出其前缀',async t=>{
  const reply='进'.repeat(289)+' ghp_sampleFixtureOnly';
  const s=await setup(t,undefined,()=>reply);
  const duty=await s.app.createDuty({bot:'kbot',chat:'kbot',goal:'巡检',kind:'timer',seconds:300});
  await s.app.runDuty(duty);
  await s.app.runDuty(duty);
  const prompt=s.log.at(-1).messages.at(-1).content;
  assert.match(prompt,/本职责近期汇报摘要[\s\S]*进/);
  assert.doesNotMatch(prompt,/ghp_sample/);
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
