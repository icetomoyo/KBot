import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { workbench } from '../core/workbench.mjs';
import { openStore } from '../core/store.mjs';
import { engineRegistry } from '../engines/registry.mjs';

async function setup(t) {
  const root=await mkdtemp(join(tmpdir(),'kbot-long-term-'));
  const log=[]; let now=+new Date(2026,11,4,9,1); // Friday, local time
  const adapter=id=>({id,name:id,capabilities:{providerManaged:false},async runTurn(turn){
    log.push(turn); return '[静默]';
  }});
  const opts={root,engines:engineRegistry([adapter('kodax'),adapter('cli')]),clock:()=>now};
  let app=workbench(opts);
  t.after(async()=>{app.close();await rm(root,{recursive:true,force:true});});
  return {root,log,get app(){return app},reopen(){app.close();app=workbench(opts)},at(day,h,m){now=+new Date(2026,11,day,h,m)}};
}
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
