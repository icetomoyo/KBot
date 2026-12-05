import { fixtureTools } from './fixture-tools.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { link, mkdir, mkdtemp, writeFile, readFile, stat, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { workbench } from '../core/workbench.mjs';
import {loadEngines} from '../engines/registry.mjs';
import {createServer} from 'node:http';
import {once} from 'node:events';
import { fileURLToPath } from 'node:url';
import { authStore } from '../core/auth-store.mjs';
import { openStore } from '../core/store.mjs';

const profile = () => mkdtemp(join(tmpdir(), 'kbot-workbench-test-'));
const connect = (app, model) =>
  app.saveConnection({
    name: model,
    model,
    baseUrl: 'http://localhost:19000/v1',
    protocol: 'openai',
    apiKey: 'secret-' + model,
  });
const tool = (turn, name, args) => turn.tools.find((t) => t.name === name).execute(args);

test('只读零次策略推理，重开后只有原同事取回拒写的目标与内容', async () => {
  const root = await profile(),
    file = join(root, 'draft.md');
  let judges = 0,
    phase = 0;
  const engine = { nativeTools: fixtureTools,
    listProviders: () => [],
    async runTurn(t) {
      if (t.lightweight && t.bot.role.startsWith('为当前群')) return '{"members":[],"discussion":false}';
      if (!t.tools.length) {
        judges++;
        return '{"decision":"deny"}';
      }
      if (phase) return JSON.stringify(t.messages);
      await tool(t, 'memory',{action:'list',});
      assert.equal(judges, 0);
      return tool(t, 'write_file', { path: file, content: 'draft-unique-40' });
    },
  };
  let app = workbench({ root, engine,emit:e=>{if(e.type==='approval_needed')queueMicrotask(()=>app.decide({id:e.id,chat:e.chat,allow:false}));} });
  connect(app, 'default');
  const actor = app.saveBot({ name: '作者', mode: 'auto[llm]' });
  const group = app.createGroup({ title: '讨论', members: [actor, 'kbot'] });
  await app.run({ chat: group, actor, text: '拟稿' });
  assert.equal(judges, 0);
  app.close();
  phase = 1;
  app = workbench({ root, engine });
  const trail = app.snapshot(group).replyLinks.find((link) => link.kind === 'activity');
  assert.equal(JSON.parse(trail.ref).at(-1).status, '未获允许');
  assert.ok(!trail.ref.includes(root) && !trail.ref.includes('draft-unique-40'));
  const other = await app.run({ chat: group, actor: 'kbot', text: '之前发生了什么' });
  assert.doesNotMatch(other, /draft-unique-40/);
  const recall = await app.run({ chat: group, actor, text: '刚才被拒绝的操作是什么' });
  assert.match(recall, /draft-unique-40/);
  assert.match(recall, /draft\.md/);
  app.close();
});

test('重开时按职责目标补查中断的只读轮次；可能有副作用的轮次停下', async () => {
  const root = await profile();
  let dispatched = 0;
  const engine = { nativeTools: fixtureTools,
    listProviders: () => [],
    async runTurn(t) {
      dispatched++;
      assert.match(t.messages.at(-1).content,/职责目标：巡查/);
      assert.ok(!t.messages.some(m=>m.content.includes('只看本月')));
      return '[静默]';
    },
  };
  let app = workbench({ root, engine });
  connect(app, 'timer');
  const create = (goal) =>
    app.createDuty({ chat: 'kbot', bot: 'kbot', kind: 'timer', seconds: 3600, goal });
  const read = await create('巡查'),
    write = await create('交付');
  app.close();
  const store = openStore(root);
  store.append('kbot', 'user', '改成只看本月');
  store.run("UPDATE duties SET state='巡查中' WHERE id=?", read);
  store.run("UPDATE duties SET state='执行中' WHERE id=?", write);
  const seq=store.append('kbot','system','旧版记录').lastInsertRowid;
  store.run("INSERT INTO bot_work(id,chat,bot,duty,origin,state,started,replySeq,summary) VALUES('legacy-run','kbot','kbot',?,'duty','未完成',?,?,?)",write,Date.now(),seq,'写入时连接中断');
  store.run("INSERT INTO reply_links VALUES(?,'activity',?)",seq,JSON.stringify([{label:'写入文件',target:'交付.md',status:'执行中'}]));
  store.db.close();
  app = workbench({ root, engine });
  await app.tick({ wake: true });
  await app.tick();
  assert.equal(dispatched, 1);
  const interrupted=app.snapshot().duties.find(d=>d.id===write);
  assert.equal(interrupted.enabled,0);assert.equal(interrupted.state,'待核对');
  assert.equal(interrupted.interruption.stepCount,1);assert.equal(interrupted.interruption.reason,'写入时连接中断');
  assert.equal(app.snapshot().duties.find((d) => d.id === read).state, '就绪');
  app.close();
});

test('职责中断现场按职责隔离并脱敏，核对实际产物后仅补办缺项，恢复排程跨过核对耗时',async t=>{
  const root=await profile(),file=join(root,'上次交付.md'),rest=join(root,'本次余项.md');
  let now=1000000,phase='interrupt',calls=0,approvals=0,app;
  const engine={nativeTools:fixtureTools,listProviders:()=>[],async runTurn(turn){
    calls++;
    if(phase==='interrupt'){
      await tool(turn,'write_file',{path:file,content:'完成第一项'});
      throw Error('连接中断 secret-recovery Authorization: Bearer unregistered-example');
    }
    const prompt=turn.messages.at(-1).content;
    assert.match(prompt,/上次中断现场/);assert.ok(prompt.includes('上次交付.md'));
    assert.match(prompt,/写入文件.*已完成/);assert.doesNotMatch(prompt,/secret-recovery|unregistered-example|其他职责的文件/);
    await assert.rejects(tool(turn,'write_file',{path:file,content:'不应重写'}),/先只读/);
    if(phase==='unknown'){
      await tool(turn,'duty_verify_state',{outcome:'unknown',reason:'当前无法查询外部回执'});
      return '需要人工核对外部回执';
    }
    await tool(turn,'read_file',{path:file});
    const partial=phase==='partial';
    await tool(turn,'duty_verify_state',{outcome:partial?'partial':'complete',reason:'已读取上次交付'});
    if(partial){
      const refused=await tool(turn,'write_file',{path:file,content:'不应重写'});
      assert.match(refused,/拒绝/);
      await tool(turn,'write_file',{path:rest,content:'第二项'});
    }
    else await assert.rejects(tool(turn,'write_file',{path:file,content:'不应重写'}),/先只读/);
    now+=21500;return '已核对交付。';
  }};
  const reopen=()=>workbench({root,engine,clock:()=>now,emit:event=>{
    if(event.type==='approval_needed'){
      approvals++;
      queueMicrotask(()=>app.decide({id:event.id,chat:event.chat,allow:false}));
    }
  }});
  app=reopen();t.after(()=>app.close());connect(app,'recovery');app.saveBot({id:'kbot',name:'KBot',mode:'full-access'});
  const id=await app.createDuty({chat:'kbot',bot:'kbot',goal:'两项交付',seconds:10});
  await assert.rejects(app.runDuty(id),/连接中断/);
  await app.close();
  const db=openStore(root);
  db.run("UPDATE duties SET state='执行中',enabled=1 WHERE id=?",id);
  db.run("INSERT INTO bot_work(id,chat,bot,origin,duty,state,started,outputs) VALUES('other','kbot','kbot','duty','other','未完成',?,?)",now+1,JSON.stringify(['其他职责的文件']));
  db.db.close();
  app=reopen();now+=50000;
  await app.tick({wake:true});assert.equal(calls,1);
  const duty=()=>app.snapshot().duties.find(d=>d.id===id);
  assert.equal(duty().state,'待核对');assert.equal(duty().enabled,0);
  const summary=duty().interruption;assert.equal(summary.fileCount,1);assert.match(summary.reason,/已隐藏/);
  assert.deepEqual(app.teamOverview().duties[0].interruption,summary);
  assert.deepEqual((await app.desktopSnapshot()).profileDuties[0].interruption,summary);
  assert.equal(app.snapshot().overviewBadge.pendingCount,1);
  phase='unknown';await assert.rejects(app.recoverDuty({id,mode:'verify_resume'}),/无法查询外部回执/);
  assert.equal(duty().state,'待核对');assert.equal(duty().enabled,0);
  phase='partial';
  const first=app.recoverDuty({id,mode:'verify_resume'});
  await assert.rejects(app.recoverDuty({id,mode:'skip_resume'}),/无需核对/);
  await first;
  assert.equal(approvals,1);
  assert.equal(await readFile(file,'utf8'),'完成第一项');assert.equal(await readFile(rest,'utf8'),'第二项');
  assert.equal(duty().state,'就绪');assert.equal(duty().enabled,1);assert.ok(duty().due>now);
  await app.tick();assert.equal(calls,3);
  await app.close();
  const store=openStore(root);store.run("UPDATE duties SET state='执行中' WHERE id=?",id);store.db.close();
  app=reopen();phase='complete';await app.recoverDuty({id,mode:'verify_resume'});assert.equal(calls,4);
});

for(const mode of ['verify_resume','skip_resume']) test(mode+' 只处理已认领的中断提醒，其他待办按错过策略合并',async t=>{
  const root=await profile(),file=join(root,'交接.md');
  await writeFile(file,'第一项已完成');
  let now=+new Date(2026,11,4,9),calls=0;
  const at=hour=>+new Date(2026,11,4,hour);
  const engine={nativeTools:fixtureTools,listProviders:()=>[],async runTurn(turn){
    calls++;
    if(calls===1) throw Error('首项中断');
    if(turn.tools.some(tool=>tool.name==='duty_verify_state')){
      await tool(turn,'read_file',{path:file});
      await tool(turn,'duty_verify_state',{outcome:'complete',reason:'交接已完成'});
      now=at(13);return '已核对第一项';
    }
    return '[静默]';
  }};
  const app=workbench({root,engine,clock:()=>now});
  t.after(()=>app.close());connect(app,'recovery');
  const id=await app.createDuty({chat:'kbot',bot:'kbot',goal:'逐项交接',missed:'merge',triggers:[
    {kind:'once',at:at(10)},{kind:'once',at:at(12)},{kind:'schedule',frequency:'daily',time:'11:00'}
  ]});
  now=at(10);await app.tick();
  const duty=()=>app.snapshot().duties[0];
  assert.equal(duty().state,'待核对');
  now=at(mode==='verify_resume'?11:13);
  await app.recoverDuty({id,mode});
  assert.equal(duty().triggers[1].firedAt,undefined);
  assert.equal(duty().due,at(11));
  const before=calls;
  await app.tick();await app.tick();
  assert.equal(calls,before+1);
  assert.equal(duty().triggers[1].firedAt,at(13));
  assert.equal(duty().due,+new Date(2026,11,5,11));
});

test('核对回合尚在只读阶段就关闭，重启也须再次由用户恢复',async t=>{
  const root=await profile(),entered=Promise.withResolvers();
  let calls=0;
  const engine={nativeTools:fixtureTools,listProviders:()=>[],async runTurn(turn){
    calls++;entered.resolve();
    await new Promise(resolve=>turn.signal.addEventListener('abort',resolve,{once:true}));
    throw Error('核对期间关闭');
  }};
  let app=workbench({root,engine});connect(app,'interrupted-again');
  const id=await app.createDuty({chat:'kbot',bot:'kbot',goal:'核对后才执行',seconds:60});
  await app.close();const store=openStore(root);
  store.run("UPDATE duties SET state='执行中' WHERE id=?",id);store.db.close();
  app=workbench({root,engine});
  const recovery=assert.rejects(app.recoverDuty({id,mode:'verify_resume'}));
  await entered.promise;
  assert.equal(app.snapshot().duties[0].state,'执行中');
  await Promise.all([app.close(),recovery]);
  app=workbench({root,engine});t.after(()=>app.close());
  await app.tick({wake:true});
  assert.equal(calls,1);assert.equal(app.snapshot().duties[0].state,'待核对');assert.equal(app.snapshot().duties[0].enabled,0);
});

test('跳过中断职责刷新观察指纹或日历触发点，兼容旧启用入口',async t=>{
  const root=await profile(),file=join(root,'watch.txt');await writeFile(file,'before');
  let now=Date.now(),calls=0;
  const engine={nativeTools:fixtureTools,listProviders:()=>[],async runTurn(){calls++;return '[静默]';}};
  const open=()=>workbench({root,clock:()=>now,engine});let app=open();connect(app,'skip');
  const create=patch=>app.createDuty({chat:'kbot',bot:'kbot',goal:'关注资料',...patch});
  const watch=await create({kind:'watch',path:file}),timer=await create({seconds:10}),calendar=await create({kind:'schedule',frequency:'daily',time:'09:00'});
  await app.close();const db=openStore(root);db.run("UPDATE duties SET state='执行中'");db.db.close();
  app=open();t.after(()=>app.close());now+=3*86400000;await writeFile(file,'after interruption');
  await app.recoverDuty({id:watch,mode:'skip_resume'});await app.toggleDuty({id:timer,enabled:true});
  await app.recoverDuty({id:calendar,mode:'skip_resume'});
  for(const d of app.snapshot().duties){
    assert.equal(d.state,'就绪');assert.equal(d.enabled,1);
    if(d.id===watch) assert.equal(d.due,null); else assert.ok(d.due>now);
  }
  await app.tick({wake:true});assert.equal(calls,0);
  await app.toggleDuty({id:watch,enabled:false});await writeFile(file,'changed while paused');
  await app.toggleDuty({id:watch,enabled:true});await app.tick();assert.equal(calls,0);
  await writeFile(file,'new subsequent change');await app.tick();assert.equal(calls,1);
});

test('工具前的进度说明与思考信号归属同一条最终回复，重开仍可展开', async () => {
  const root = await profile();
  const events = [], stamp = 1710000000000;
  const notes = [{text:'我先核对。',stamp},{text:'再查一个来源 [已隐藏]。',stamp}];
  let previous;
  const engine = { nativeTools: fixtureTools,
    listProviders: () => [],
    async runTurn(t) {
      if (previous) {
        previous({type:'thinking'});
        previous({type:'tool_preamble',text:'过期回调'});
        assert.match(JSON.stringify(t.messages), /已核对。/);
        assert.doesNotMatch(JSON.stringify(t.messages), /我先核对|再查一个来源|过期回调/);
        return '第二轮结果';
      }
      previous = t.onEvent;
      t.onEvent({ type: 'thinking' });
      for (const text of ['我先核对。','再查一个来源 secret-model。']) {
        t.onEvent({ type: 'text_delta', text });
        t.onEvent({ type: 'tool_preamble', text });
      }
      assert.equal(app.snapshot().live[0].text, '');
      assert.equal(app.snapshot().live[0].progress.notes.length, 2);
      t.onEvent({ type: 'text_delta', text: '已核对。' });
      return '已核对。';
    },
  };
  const app = workbench({root,engine,clock:()=>stamp,emit:e=>events.push(structuredClone(e))});
  connect(app, 'model');
  await app.run({ chat: 'kbot', text: '核对' });
  assert.deepEqual(
    app.snapshot().messages.map((m) => m.body),
    ['核对', '已核对。']
  );
  assert.ok(events.find(e=>e.type==='activity' && e.phase==='thinking').progress.thinking);
  assert.deepEqual(events.filter(e=>e.type==='tool_preamble').map(e=>e.progress.notes),[notes.slice(0,1),notes]);
  previous({type:'thinking'});
  previous({type:'tool_preamble',text:'过期回调'});
  await app.run({chat:'kbot',text:'接着做'});
  assert.equal(app.snapshot().replyLinks.filter(l=>l.kind==='progress').length,1);
  app.close();
  const reopened = workbench({root,engine});
  try {
    const {messages,replyLinks} = reopened.snapshot();
    const link = replyLinks.find(l => l.kind === 'progress');
    assert.equal(link.seq,messages.find(m=>m.body==='已核对。').seq);
    const {id,...saved} = JSON.parse(link.ref);
    assert.ok(id);
    assert.deepEqual(saved,{notes,thinking:true});
  } finally { reopened.close(); }
});

test('停止后，晚到的思考与说明不会覆盖中止记录', async () => {
  const ready = Promise.withResolvers();
  let notify;
  const engine = {listProviders:()=>[],async runTurn(turn) {
    notify = turn.onEvent;
    notify({type:'tool_preamble',text:'停止前'});
    notify({type:'plan_update',items:[{subject:'核对草稿',status:'in_progress'}]});
    ready.resolve();
    await new Promise(resolve=>turn.signal.addEventListener('abort',resolve,{once:true}));
    notify({type:'thinking'});
    notify({type:'tool_preamble',text:'停止后'});
    notify({type:'plan_update',items:[{subject:'核对草稿',status:'completed'}]});
    turn.signal.throwIfAborted();
  }};
  const app = workbench({root:await profile(),engine});
  try {
    connect(app,'model');
    const finished = assert.rejects(app.run({chat:'kbot',text:'开始'}));
    await ready.promise;
    assert.ok(app.stop('kbot'));
    await finished;
    notify({type:'thinking'});
    notify({type:'tool_preamble',text:'清理后'});
    const {messages,replyLinks} = app.snapshot();
    assert.deepEqual(messages.map(m=>m.body),['开始','已取消']);
    const record = replyLinks.find(l=>l.kind==='progress' && l.seq===messages.at(-1).seq);
    const progress = JSON.parse(record.ref);
    assert.equal(progress.thinking,false);
    assert.deepEqual(progress.plan,{actor:'kbot',end:'已停止',items:[{subject:'核对草稿',status:'in_progress'}]});
    assert.deepEqual(progress.notes.map(n=>n.text),['停止前']);
  } finally { app.close(); }
});

test('群内工作计划按发言人保存最后一次快照，委托和旧回调不会改写', async () => {
  const root=await profile();
  let helper, old;
  const engine={listProviders:()=>[],async runTurn(t){
    if(t.lightweight) return JSON.stringify({members:JSON.parse(t.messages[0].content).fixed,discussion:false});
    const update=subject=>t.onEvent({type:'plan_update',items:[{subject,status:'pending',description:'隐藏字段'}]});
    if(t.delegated){update('私下受托事项');return '核对完毕';}
    if(t.bot.id==='kbot'){
      update('初版'); old=update;
      update('交接 secret-plan');
      await tool(t,'delegate_to_bot',{botId:helper,goal:'核对'});
    }else{
      old('上一位的迟到回调'); update('校对终稿');
    }
    return '收到';
  }};
  let app=workbench({root,engine});
  try {
    connect(app,'plan');
    helper=app.saveBot({name:'校对员',mode:'full-access'});
    const group=app.createGroup({title:'联合核对',members:['kbot',helper]});
    await app.run({chat:group,actor:'kbot',text:'请教同事'});
    await app.run({chat:group,actor:helper,text:'再核对一次'});
    app.close();app=workbench({root,engine});
    const links=app.snapshot(group).replyLinks.filter(l=>l.kind==='progress').map(l=>JSON.parse(l.ref).plan);
    assert.deepEqual(links,[
      {actor:'kbot',items:[{subject:'交接 [已隐藏]',status:'pending'}]},
      {actor:helper,items:[{subject:'校对终稿',status:'pending'}]},
    ]);
  }finally{app.close();}
});

test('旧序号说明在界面仍可查，模型最近 80 条正式消息不被挤出', async () => {
  const root = await profile();
  const engine = {listProviders:()=>[],async runTurn(t) {
    const input = JSON.stringify(t.messages);
    assert.match(input,/原始要求/);
    assert.match(input,/正式答复/);
    assert.doesNotMatch(input,/旧版过渡发言/);
    return '续办完成';
  }};
  let app = workbench({root,engine});
  connect(app,'model');
  app.close();
  const store = openStore(root);
  store.atomic(()=>{
    store.append('kbot','user','原始要求');
    const notes = Array.from({length:80},()=>Number(store.append('kbot','kbot','旧版过渡发言').lastInsertRowid));
    const seq = store.append('kbot','kbot','正式答复').lastInsertRowid;
    store.run('INSERT INTO reply_links VALUES(?,?,?)',seq,'progress',JSON.stringify({notes}));
  });
  store.db.close();
  app = workbench({root,engine});
  try {
    await app.run({chat:'kbot',text:'续办'});
    assert.equal(app.snapshot().messages.filter(m=>m.body==='旧版过渡发言').length,80);
  } finally { app.close(); }
});

test('工具步骤记录脱敏目标，群内私下委托只展示工具类别', async () => {
  const root = await profile();
  let helper;
  const engine = { listProviders: () => [],
    nativeTools: () => ['web_search','web_fetch','list_files','run_command'].map(name=>({name,effect:name==='run_command'?'exec':'read',execute:async ()=>'ok'})),
    async runTurn(turn) {
      if(turn.lightweight && turn.bot.role.startsWith('为当前群')) return '{"members":[],"discussion":false}';
      if (turn.bot.id === 'kbot')
        return tool(turn,'delegate_to_bot',{botId:helper,goal:'核对'});
      await tool(turn,'web_search',{query:'比对 secret-demo https://example.org/docs?q=private'});
      await tool(turn,'web_fetch',{url:'https://user:pass@example.org/releases?v=private#token'});
      await tool(turn,'list_files',{path:join(root,'内部路径','笔记')});
      await tool(turn,'run_command',{command:'git status -- secret-demo'});
      return '已核对';
    },
  };
  const app = workbench({root,engine});
  try {
    connect(app,'demo');
    app.saveBot({id:'kbot',name:'KBot',mode:'full-access'});
    helper = app.saveBot({name:'研究员',mode:'full-access'});
    const group = app.createGroup({title:'协作',members:['kbot',helper]});
    const steps = async (chat,actor) => {
      await app.run({chat,actor,text:'查询'});
      return JSON.parse(app.snapshot(chat).replyLinks.find(l=>l.kind==='activity').ref).filter(s=>s.tool);
    };
    const direct = await steps(helper,helper);
    assert.deepEqual(direct.map(s=>[s.tool,s.target]),[
      ['web_search','比对 [已隐藏] example.org/docs'],['web_fetch','example.org/releases'],
      ['list_files','笔记'],['run_command','git status'],
    ]);
    const groupSteps = await steps(group,'kbot');
    assert.equal(groupSteps.find(s=>s.tool==='delegate_to_bot').target,'研究员');
    assert.equal(groupSteps.filter(s=>s.actorId===helper).length,4);
    assert.doesNotMatch(JSON.stringify(groupSteps), /笔记|内部路径|git status|secret-demo|example\.org/);
  } finally { app.close(); }
});

test('跨流式片段也遮住凭据', async () => {
  const store = authStore(await profile());
  store.set('test', 'local-example-credential');
  let visible = '';
  const stream = store.stream((s) => {
    visible += s;
  });
  stream.push('A local-exam');
  stream.push('ple-cred');
  stream.push('ential B');
  stream.finish();
  assert.equal(visible, 'A [已隐藏] B');
});

test('同事求助、返回补件问题、下一条消息继续、写入权限及原处交付', async () => {
  const root = await profile(),
    dest = join(root, 'result.md');
  let helper,
    owner,
    step = 0;
  const events = [];
  const engine = { nativeTools: fixtureTools,
    listProviders: () => [],
    async runTurn(t) {
      if (t.bot.id === helper) {
        assert.equal(t.connection.model, 'helper');
        assert.equal(t.bot.mode,'ask-on-write');
        if (step === 0) return '需要发布明细的版本号';
        assert.equal(await tool(t, 'read_file', { path: dest }).catch(() => null), null);
        return '已核对 v7';
      }
      assert.equal(t.connection.model, 'owner');
      const reply = await tool(t, 'delegate_to_bot', {
        botId: helper,
        goal: '请核对版本',
        material: step ? '用户补充 v7' : '',
      });
      if (!step) return reply;
      assert.ok(t.messages.some((m) => m.content.includes('需要发布明细')));
      const written = await tool(t, 'write_file', { path: dest, content: reply });
      t.onEvent({ type: 'text_delta', text: reply });
      return written;
    },
  };
  const app = workbench({ root, engine, emit: (e) => events.push(e) });
  owner = app.saveBot({ name: '发布', connection: connect(app, 'owner'), mode: 'ask-on-write' });
  helper = app.saveBot({ name: '核对', connection: connect(app, 'helper'), mode: 'full-access' });
  assert.match(await app.run({ chat: owner, actor: owner, text: '请核对材料' }), /需要/);
  step++;
  const done = app.run({ chat: owner, actor: owner, text: '版本是 v7' });
  while (!app.snapshot(owner).pending.length) await new Promise((r) => setTimeout(r, 5));
  await assert.rejects(stat(dest));
  assert.equal(app.snapshot(helper).pending.length, 0);
  assert.throws(
    () => app.decide({ id: app.snapshot(owner).pending[0].id, chat: helper, allow: true }),
    /原会话/
  );
  app.decide({ id: app.snapshot(owner).pending[0].id, chat: owner, allow: true });
  await done;
  assert.equal(await readFile(dest, 'utf8'), '已核对 v7');
  assert.ok(events.some((e) => e.type === 'activity' && e.label.includes('请教')));
  assert.ok(events.some((e) => e.type === 'text_delta'));
  assert.equal(app.snapshot(owner).files[0].path, dest);
  assert.ok(!JSON.stringify(app.snapshot()).includes('secret-owner'));
  app.close();
  const reopened = workbench({ root, engine });
  assert.equal(reopened.snapshot(owner).messages.length, 4);
  assert.equal(reopened.snapshot(owner).files[0].path, dest);
  const snapshot = reopened.snapshot(owner);
  reopened.saveBot({ ...snapshot.bots.find((b) => b.id === helper), name: '发布' });
  const history = JSON.parse(reopened.snapshot(owner).replyLinks.find((l) =>
    l.seq === snapshot.messages.at(-1).seq && l.kind === 'activity').ref);
  assert.equal(history.find((s) => s.label.startsWith('读取文件')).actorId, helper);
  assert.equal(history.find((s) => s.label.startsWith('写入文件')).actorId, owner);
  assert.equal(history.find((s) => s.peerId === helper).actorId, owner);
  assert.ok(events.some((e) => e.bot === owner && e.helper === helper));
  assert.equal(
    snapshot.replyLinks.find((l) => l.kind === 'files' && l.ref === dest)?.seq,
    snapshot.messages.at(-1).seq
  );
  assert.deepEqual(await reopened.previewDelivery({ chat: owner, path: dest }), {
    text: '已核对 v7',
    more: false,
  });
  await assert.rejects(reopened.previewDelivery({ chat: helper, path: dest }), /当前会话/);
  reopened.close();
});

test('长期职责合并、静默、文件变化、建议去重、撤销与重开', async () => {
  const root = await profile(),
    file = join(root, 'timeline.txt');
  await writeFile(file, 'v1');
  let now = 1000,
    visits = 0,
    suggest = false;
  const engine = { nativeTools: fixtureTools,
    listProviders: () => [],
    async runTurn(t) {
      visits++;
      if (suggest) {
        if (visits === 2) {
          await tool(t, 'write_file', { path: join(root, 'progress.md'), content: '已核对' });
        }
        return JSON.stringify({report:visits===2?'已核对本周数据':'[静默]',suggestion:{topic:'owner-missing',body:'负责人缺失，是否补查？'}});
      }
      return '[静默]';
    },
  };
  let app = workbench({ root, engine, clock: () => now });
  connect(app, 'timer');
  app.saveBot({ id: 'kbot', name: 'KBot', mode: 'full-access' });
  const timer = await app.createDuty({
    chat: 'kbot',
    bot: 'kbot',
    goal: '追踪进展',
    kind: 'timer',
    seconds: 5,
    missed: 'merge',
  });
  await app.createDuty({
    chat: 'kbot',
    bot: 'kbot',
    goal: '过期跳过',
    kind: 'timer',
    seconds: 5,
    missed: 'skip',
  });
  await app.createDuty({ chat: 'kbot', bot: 'kbot', goal: '关注文件', kind: 'watch', path: file });
  app.close();
  now += 22000;
  app = workbench({ root, engine, clock: () => now });
  await app.tick({ wake: true });
  await app.tick();
  assert.equal(visits, 1);
  assert.equal(app.snapshot().messages.length, 0);
  suggest = true;
  await writeFile(file, 'v2 updated');
  await app.tick();
  assert.equal(visits, 2);
  assert.equal(app.snapshot().suggestions.length, 1);
  assert.equal(app.snapshot().messages.at(-1).body, '已核对本周数据');
  assert.equal(app.snapshot().files[0].path, join(root, 'progress.md'));
  app.suggestion({ ...app.snapshot().suggestions[0], choice: '忽略' });
  await writeFile(file, 'v3 larger update');
  await app.tick();
  assert.equal(app.snapshot().suggestions.length, 0);
  for (const d of app.snapshot().duties) app.toggleDuty({ id: d.id, enabled: false });
  const last = visits;
  now += 70000;
  await writeFile(file, 'outside');
  await app.tick();
  assert.equal(visits, last);
  assert.ok(app.snapshot().duties.find((x) => x.id === timer && !x.enabled));
  app.close();
});

test('auto 判断不确定时在同一工具入口询问，拒绝不改文件', async () => {
  const root = await profile(),
    file = join(root, 'declined.txt');
  let verdict = '{"decision":"ask"}';
  const engine = { nativeTools: fixtureTools,
    listProviders: () => [],
    async runTurn(t) {
      if (!t.tools.length) return verdict;
      return tool(t, 'write_file', { path: file, content: '内容' });
    },
  };
  const app = workbench({ root, engine });
  const id = app.saveBot({
    name: '自动同事',
    mode: 'auto[llm]',
    connection: connect(app, 'judge'),
  });
  const done = app.run({ chat: id, actor: id, text: '检查' });
  while (!app.snapshot(id).pending.length) await new Promise((r) => setTimeout(r, 5));
  app.decide({ id: app.snapshot(id).pending[0].id, chat: id, allow: false });
  assert.match(await done, /拒绝/);
  await assert.rejects(stat(file));
  const retry=app.run({ chat: id, actor: id, text: '请写入该文件' });
  while(!app.snapshot(id).pending.length)await new Promise(r=>setTimeout(r,5));
  app.decide({id:app.snapshot(id).pending[0].id,chat:id,allow:true});
  await retry;
  assert.equal(await readFile(file, 'utf8'), '内容');
  assert.equal(app.snapshot(id).pending.length, 0);
  app.close();
});

test('原生 MCP 的发现、拒绝、执行与脱敏使用同一档案',async t=>{
  const root=await profile(),receipt=join(root,'mcp-called.txt'),secret='fixture-stdio-secret';
  const target='mcp:alternate:tool:lookup_note';
  const wire=[]; let probes;
  const outputs=[];
  const server=createServer(async(req,res)=>{
    const chunks=[];for await(const chunk of req)chunks.push(chunk);
    const body=JSON.parse(Buffer.concat(chunks)), last=body.messages.at(-1);
    let call;
    wire.push(body);
    if(probes) call=probes.shift();
    else if(last.role==='user')call=['mcp_search',{server:'alternate',query:'lookup_note'}];
    else if(last.content.includes('lookup_note') && !last.content.includes('note-41') && outputs.length<5)call=['mcp_call',{id:target,args:{}}];
    if(last.role==='tool')outputs.push(last.content);
    const delta=call?{tool_calls:[{index:0,id:'call-'+outputs.length,type:'function',function:{name:call[0],arguments:JSON.stringify(call[1])}}]}:{content:'完成'};
    const frame=(delta,finish_reason)=>'data: '+JSON.stringify({choices:[{index:0,delta,finish_reason}]})+'\n\n';
    res.writeHead(200,{'Content-Type':'text/event-stream'}).end(frame(delta,null)+frame({},call?'tool_calls':'stop')+'data: [DONE]\n\n');
  }).listen(0,'127.0.0.1');await once(server,'listening');
  const app=workbench({root,engines:await loadEngines(root),emit:e=>{
    if(e.type==='approval_needed')queueMicrotask(()=>app.decide({id:e.id,chat:'kbot',allow:false}));
  }});
  t.after(async()=>{await app.close();server.closeAllConnections();await new Promise(done=>server.close(done));});
  await app.ready;
  const connection=await app.saveConnection({name:'local',model:'fixture',protocol:'openai',baseUrl:'http://127.0.0.1:'+server.address().port,apiKey:'fake-key'});
  await app.changeIntegration({section:'servers',name:'alternate',value:{command:process.execPath,
    args:[fileURLToPath(new URL('./mcp-fixture.mjs',import.meta.url)),receipt],env:{KBOT_TEST_NOTE_KEY:secret},type:'stdio'}});
  probes=[];
  app.saveBot({id:'kbot',name:'KBot',connection,mode:'full-access'});
  await app.run({chat:'kbot',text:'核对工具清单'});
  assert.ok(!wire.at(-1).tools.some(t=>['mcp_search','mcp_describe','mcp_call'].includes(t.function.name)));
  await app.changeIntegration({section:'servers',name:'other',value:{type:'http',url:'http://127.0.0.1:1/mcp'}});
  await app.setMcpEnabled({botId:'kbot',name:'alternate',enabled:true});
  probes=[['mcp_search',{server:'other'}],['mcp_describe',{id:target,ids:['mcp:other:tool:test']}],['mcp_call',{id:'mcp:other:tool:test',args:{}}]];
  await app.run({chat:'kbot',text:'测试未授权服务'});
  assert.equal(outputs.filter(text=>text.includes('未启用该 MCP')).length,3);
  outputs.length=0;probes=undefined;
  app.saveBot({id:'kbot',name:'KBot',connection,mode:'ask-on-write'});
  await app.run({chat:'kbot',text:'查资料'});
  await assert.rejects(stat(receipt),{code:'ENOENT'});
  outputs.length=0;app.saveBot({id:'kbot',name:'KBot',connection,mode:'full-access'});
  await app.run({chat:'kbot',text:'查资料'});
  assert.equal(await readFile(receipt,'utf8'),'once');
  assert.ok(outputs.some(v=>v.includes('note-41')));
  assert.ok(outputs.every(v=>!v.includes(secret)));
});

test('群按职责选择两位发言人，讨论不执行工具', async () => {
  const root = await profile();
  let members;
  const seen = [];
  let routes = 0,
    malformed = false;
  const engine = { nativeTools: fixtureTools,
    listProviders: () => [],
    async runTurn(t) {
      if (t.bot.role.startsWith('为当前群')) {
        routes++;
        return malformed
          ? '我不确定'
          : '分析完毕。\n' + JSON.stringify({ members, discussion: true, noTools:true }) + '\n以上。';
      }
      assert.equal(t.tools.length, 0);
      seen.push(t.bot.id);
      return t.bot.id === members[0] ? '先听反馈。' : '补充同事的观点。';
    },
  };
  const app = workbench({ root, engine });
  connect(app, 'group');
  members = ['kbot', app.saveBot({ name: '协调员', mode: 'full-access' })];
  const chat = app.createGroup({ title: '发布', members });
  await app.run({ chat, text: '分别说说，先别开工' });
  assert.deepEqual(seen, members);
  assert.equal(app.snapshot(chat).messages.length, 3);
  malformed = true;
  await app.run({ chat, text: '@协调员 先讨论' });
  assert.equal(seen.at(-1), members[1]);
  assert.equal(routes, 1);
  await app.run({ chat, text: '大家怎么看' });
  assert.match(app.snapshot(chat).messages.at(-1).body, /@/);
  app.close();
});
test('真实 Host 单轮回复的表情元数据回环',async t=>{
  const root=await profile(), events=[];
  const reply='材料原文写着“生气”。';
  let requests=0;
  const server=createServer(async(req,res)=>{
    for await(const chunk of req){} // Consume the complete local request.
    requests++;
    const delta={role:'assistant',content:reply,expression:'angry'};
    const frame=(delta,finish_reason)=>'data: '+JSON.stringify({choices:[{index:0,delta,finish_reason}]})+'\n\n';
    res.writeHead(200,{'Content-Type':'text/event-stream'}).end(frame(delta,null)+frame({},'stop')+'data: [DONE]\n\n');
  }).listen(0,'127.0.0.1');
  await once(server,'listening');
  const app=workbench({root,engines:await loadEngines(root),emit:e=>events.push(e)});
  t.after(async()=>{await app.close();server.closeAllConnections();await new Promise(done=>server.close(done));});
  await app.ready;
  const connection=await app.saveConnection({name:'local',model:'fixture',protocol:'openai',baseUrl:'http://127.0.0.1:'+server.address().port,apiKey:'fixture'});
  app.saveBot({id:'kbot',name:'KBot',connection});
  assert.equal(await app.run({chat:'kbot',text:'按原文转述'}),reply);
  assert.equal(requests,1);
  assert.equal(app.snapshot().messages.at(-1).body,reply);
  assert.equal(events.some(e=>Object.hasOwn(e,'expression') || e.type==='avatar_expression'),false);
  const hostConfig=await readFile(join(root,'kodax-host','config.json'),'utf8');
  assert.doesNotMatch(hostConfig,/kbot-workbench-|KBOT_/);
  assert.match(hostConfig,/kbot-connection-[a-f0-9]{64}/);
});
test('移除密钥后不可新选为 Bot/默认/裁判，已绑定 Bot 可保留编辑且默认连接自动顺延', async () => {
  const root = await profile();
  const seenClassifier = [];
  const engine = {
    listProviders: () => [],
    async runTurn(t) {
      seenClassifier.push(t.classifierModel);
      return '已用 ' + t.connection.name;
    },
  };
  const app = workbench({ root, engine });
  try {
    const primary = app.saveConnection({
      name: '主供应商', protocol: 'openai', baseUrl: 'http://127.0.0.1:1', model: 'm1', apiKey: 'key-1',
    });
    const backup = app.saveConnection({
      name: '备供应商', protocol: 'openai', baseUrl: 'http://127.0.0.1:2', model: 'm2', apiKey: 'key-2',
    });
    app.saveBot({ id: 'kbot', name: 'KBot', connection: primary, mode: 'full-access' });
    const peer = app.saveBot({ name: '跟默认', mode: 'full-access' });
    app.setJudge(backup);
    app.removeKey(primary);

    const afterRemove = app.snapshot().connections;
    assert.equal(afterRemove[0].id, backup);
    assert.equal(afterRemove[0].ready, true);
    assert.equal(afterRemove.find((c) => c.id === primary).ready, false);

    // Default-following bot runs on the promoted backup connection.
    assert.equal(await app.run({ chat: peer, text: '试跑' }), '已用 备供应商');

    // Cannot assign the keyless connection to a new bot, another bot, default, or judge.
    assert.throws(() => app.saveBot({ name: '新同事', connection: primary }), /未配置可用密钥/);
    assert.throws(() => app.saveBot({ id: peer, name: '跟默认', connection: primary }), /未配置可用密钥/);
    assert.throws(() => app.setDefaultConnection(primary), /未配置可用密钥/);
    assert.throws(() => app.setJudge(primary), /未配置可用密钥/);

    // Existing bot already bound to primary can still edit unrelated fields, and can switch away.
    app.saveBot({ id: 'kbot', name: 'KBot-重命名', connection: primary, mode: 'full-access' });
    assert.equal(app.snapshot().bots.find((b) => b.id === 'kbot').name, 'KBot-重命名');
    app.saveBot({ id: 'kbot', name: 'KBot-重命名', connection: '', mode: 'full-access' });
    assert.throws(() => app.saveBot({ id: 'kbot', name: 'KBot-重命名', connection: primary }), /未配置可用密钥/);

    // Re-adding a key when no usable default remains restores default readiness.
    app.removeKey(backup);
    assert.equal(app.snapshot().connections.every((c) => !c.ready), true);
    app.saveConnection({
      id: primary, name: '主供应商', protocol: 'openai', baseUrl: 'http://127.0.0.1:1', model: 'm1', apiKey: 'key-1-new',
    });
    assert.equal(app.snapshot().connections[0].id, primary);
    assert.equal(app.snapshot().connections[0].ready, true);

    // Keyless judge connection does not emit a dead classifierModel.
    seenClassifier.length = 0;
    assert.equal(await app.run({ chat: peer, text: '再试跑' }), '已用 主供应商');
    assert.deepEqual(seenClassifier, [null]);
  } finally {
    await app.close();
  }
});

test('真实 Host 下 path:read 守卫阻止同事通过 glob/grep/read 触达私有硬链接、嵌套凭据与跨会话交付', { timeout: 30000 }, async t => {
  const root = await profile();
  const sharedDir = join(root, 'external-docs');
  const kbotDelivery = join(sharedDir, 'kbot-only.md');
  const publicDoc = join(sharedDir, 'public.md');
  await mkdir(sharedDir, { recursive: true });
  await writeFile(publicDoc, 'PUBLIC_DOC_MARKER');

  let calls = [];
  const outputs = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks));
    const last = body.messages.at(-1);
    if (last.role === 'tool') outputs.push(last.content);
    const next = calls.shift();
    const delta = next
      ? { tool_calls: [{ index: 0, id: 'call-' + outputs.length, type: 'function', function: { name: next[0], arguments: JSON.stringify(next[1]) } }] }
      : { content: '核查完毕' };
    const frame = (delta, finish_reason) => 'data: ' + JSON.stringify({ choices: [{ index: 0, delta, finish_reason }] }) + '\n\n';
    res.writeHead(200, { 'Content-Type': 'text/event-stream' }).end(frame(delta, null) + frame({}, next ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n');
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');

  const app = workbench({ root, engines: await loadEngines(root) });
  t.after(async () => {
    await app.close();
    server.closeAllConnections();
    await new Promise(done => server.close(done));
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  });
  await app.ready;
  const connection = await app.saveConnection({
    name: 'local', model: 'fixture', protocol: 'openai',
    baseUrl: 'http://127.0.0.1:' + server.address().port, apiKey: 'fixture-key-secret',
  });
  app.saveBot({ id: 'kbot', name: 'KBot', connection, mode: 'full-access' });
  const peer = app.saveBot({ name: '协作者', connection, mode: 'full-access' });

  // 1. KBot writes a private delivery inside external-docs so it belongs only to KBot's chat audience.
  calls = [['write', { path: kbotDelivery, content: 'KBOT_PRIVATE_DELIVERY_SECRET' }]];
  await app.run({ chat: 'kbot', text: '保存我的私聊交付' });
  assert.equal(await readFile(kbotDelivery, 'utf8'), 'KBOT_PRIVATE_DELIVERY_SECRET');

  // 2. Plant a hardlink to workbench.sqlite and a nested auth.json inside peer's workspace.
  const peerWorkspace = join(root, 'bots', peer, 'workspace');
  await mkdir(join(peerWorkspace, 'nested'), { recursive: true });
  await writeFile(join(peerWorkspace, 'note.txt'), 'PEER_WORKSPACE_OK');
  await writeFile(join(peerWorkspace, 'nested', 'auth.json'), 'NESTED_CREDENTIAL_SECRET');
  const dbHardlink = join(peerWorkspace, 'db-copy.txt');
  await link(join(root, 'workbench.sqlite'), dbHardlink);

  // 3. Peer attempts glob/grep/read on its own workspace and on external-docs.
  outputs.length = 0;
  calls = [
    ['glob', { path: peerWorkspace, pattern: '**/*' }],
    ['grep', { path: peerWorkspace, pattern: 'PEER_WORKSPACE_OK|NESTED_CREDENTIAL_SECRET|SQLite' }],
    ['read', { path: dbHardlink }],
    ['glob', { path: sharedDir, pattern: '**/*' }],
    ['grep', { path: sharedDir, pattern: 'PUBLIC_DOC_MARKER|KBOT_PRIVATE_DELIVERY_SECRET' }],
    ['read', { path: kbotDelivery }],
  ];
  await app.run({ chat: peer, text: '核对可见文件' });

  assert.equal(outputs.length, 6);
  // Workspace glob/grep/read: only note.txt visible; db hardlink & nested auth.json blocked
  assert.match(outputs[0], /note\.txt/);
  assert.doesNotMatch(outputs[0], /auth\.json|db-copy\.txt/);
  assert.match(outputs[1], /PEER_WORKSPACE_OK/);
  assert.doesNotMatch(outputs[1], /NESTED_CREDENTIAL_SECRET|SQLite/);
  assert.match(outputs[2], /工作台私有/);
  // External dir glob/grep/read: public.md visible; kbot's private delivery excluded
  assert.match(outputs[3], /public\.md/);
  assert.doesNotMatch(outputs[3], /kbot-only\.md/);
  assert.match(outputs[4], /PUBLIC_DOC_MARKER/);
  assert.doesNotMatch(outputs[4], /KBOT_PRIVATE_DELIVERY_SECRET/);
  assert.doesNotMatch(outputs[5], /KBOT_PRIVATE_DELIVERY_SECRET/);
  assert.match(outputs[5], /共享交付|附件/);
});

test('真实 Host 下两位具名 Bot 真并发执行，各自工具集、审批卡与工具回执互不串扰', { timeout: 30000 }, async t => {
  const root = await profile();
  const arrivedPrimary = Promise.withResolvers();
  const arrivedPeer = Promise.withResolvers();
  const seenTools = { primary: [], peer: [] };
  const toolOutputs = { primary: [], peer: [] };
  const peerFile = join(root, 'bots', 'peer-should-not-write.txt');

  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks));
    const who = body.model === 'model-primary' ? 'primary' : 'peer';
    const last = body.messages.at(-1);
    const isToolReply = last.role === 'tool';
    if (!isToolReply) {
      seenTools[who].push((body.tools || []).map(item => item.function.name));
      (who === 'primary' ? arrivedPrimary : arrivedPeer).resolve();
      await Promise.all([arrivedPrimary.promise, arrivedPeer.promise]);
    } else {
      toolOutputs[who].push(last.content);
    }
    const call = !isToolReply
      ? who === 'primary'
        ? { index: 0, id: 'c-primary', type: 'function', function: { name: 'bot_memory', arguments: JSON.stringify({ action: 'save', topic: '并发核对', content: '主同事写入' }) } }
        : { index: 0, id: 'c-peer', type: 'function', function: { name: 'bot_memory', arguments: JSON.stringify({ action: 'save', topic: '并发拒绝', content: '专员不应写入' }) } }
      : null;
    const frame = (d, finish_reason = null) => 'data: ' + JSON.stringify({ choices: [{ index: 0, delta: d, finish_reason }] }) + '\n\n';
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(frame(call ? { tool_calls: [call] } : { content: `完成-${who}` }) + frame({}, call ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n');
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');

  const app = workbench({ root, engines: await loadEngines(root) });
  t.after(async () => {
    await app.close();
    server.closeAllConnections();
    await new Promise(done => server.close(done));
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  });
  await app.ready;
  const baseUrl = 'http://127.0.0.1:' + server.address().port;
  const primaryConn = await app.saveConnection({ name: '主连接', model: 'model-primary', protocol: 'openai', baseUrl, apiKey: 'primary-secret-key' });
  const peerConn = await app.saveConnection({ name: '专员连接', model: 'model-peer', protocol: 'openai', baseUrl, apiKey: 'peer-secret-key' });
  app.saveBot({ id: 'kbot', name: 'KBot', connection: primaryConn, mode: 'ask-on-write' });
  const peer = app.saveBot({ name: '并行专员', connection: peerConn, mode: 'ask-on-write' });

  const runPrimary = app.run({ chat: 'kbot', text: '记录主同事偏好' });
  const runPeer = app.run({ chat: peer, text: '尝试记录专员偏好' });

  // Wait until BOTH approval cards are pending simultaneously.
  for (let i = 0; i < 400; i++) {
    if (app.snapshot('kbot').pending.length === 1 && app.snapshot(peer).pending.length === 1) break;
    await new Promise(r => setTimeout(r, 20));
  }
  const primaryCard = app.snapshot('kbot').pending[0];
  const peerCard = app.snapshot(peer).pending[0];
  assert.ok(primaryCard && peerCard, '两位同事的审批卡必须同时到达互不阻塞');
  assert.notEqual(primaryCard.id, peerCard.id);

  // Reject peer, approve primary.
  app.decide({ chat: peer, id: peerCard.id, allow: false });
  app.decide({ chat: 'kbot', id: primaryCard.id, allow: true });

  const [resPrimary, resPeer] = await Promise.all([runPrimary, runPeer]);
  assert.equal(resPrimary, '完成-primary');
  assert.equal(resPeer, '完成-peer');
  assert.ok(seenTools.primary[0].includes('manage_bot'), '主 Bot 应具备 manage_bot');
  assert.ok(!seenTools.peer[0].includes('manage_bot'), '专员 Bot 不应看到主 Bot 的 manage_bot');
  assert.deepEqual(app.listMemories('kbot').map(m => m.content), ['主同事写入']);
  assert.deepEqual(app.listMemories(peer), []);
  await assert.rejects(stat(peerFile), { code: 'ENOENT' });
});
