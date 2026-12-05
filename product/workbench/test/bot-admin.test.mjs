import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { workbench } from '../core/workbench.mjs';
import { isDirectUserTurn } from '../core/tool-policy.mjs';
import {DatabaseSync} from 'node:sqlite';
import {identityFrom} from '../desktop/bot-avatar/botui/themes/solids/index.js';

test('旧团队升级保留按 ID 生成的形象，包括已归档的成员', async t => {
  const root=await mkdtemp(join(tmpdir(),'kbot-legacy-portraits-'));
  const options={root,engine:{runTurn(){}}};
  let app=workbench(options);
  const id=app.saveBot({name:'原有同事'});
  await app.archiveBot(id);
  app.close();
  const legacy=new DatabaseSync(join(root,'workbench.sqlite'));
  legacy.exec('ALTER TABLE bots DROP COLUMN avatarShape; ALTER TABLE bots DROP COLUMN avatarColor');
  legacy.close();
  app=workbench(options);
  t.after(async()=>{app.close();await rm(root,{recursive:true,force:true,maxRetries:4});});
  const {bots,archived}=app.snapshot();
  const {shape,color}=identityFrom(id);
  assert.deepEqual([bots[0].avatarShape,bots[0].avatarColor],['cube','sky']);
  assert.deepEqual([archived[0].avatarShape,archived[0].avatarColor],[shape,color]);
});

test('直接私聊管理团队：同级批量授权、默认偏好跨重开、无效批次回滚和低权限提权确认',async t=>{
  const root=await mkdtemp(join(tmpdir(),'kbot-bot-admin-'));
  let script, allow=false, model, app;
  const approvals=[];
  const opts={root,engine:{runTurn:turn=>script(turn)},emit(e){
    if(e.type!=='approval_needed') return;
    approvals.push(app.snapshot().pending.find(p=>p.id===e.id).detail);
    queueMicrotask(()=>app.decide({id:e.id,chat:e.chat,allow}));
  }};
  app=workbench(opts);
  t.after(async()=>{app.close();await rm(root,{recursive:true,force:true,maxRetries:4});});
  model=app.saveConnection({name:'模拟',model:'local',protocol:'openai',baseUrl:'http://127.0.0.1:1',apiKey:'fixture-secret'});
  const main=mode=>app.saveBot({id:'kbot',name:'KBot',role:'协调',connection:model,mode});
  main('full-access');
  const ids=['甲','乙','丙'].map(name=>app.saveBot({name,role:'初始',connection:model}));
  const run=async(fn,id='kbot')=>{
    script=async turn=>{
      const invoke=(name,args)=>turn.tools.find(t=>t.name===name).execute(args);
      await fn((action,args={})=>invoke('manage_bot',{action,...args}),args=>invoke('team_roster',args),turn);
      return '已核对';
    };
    return app.run({chat:id,text:'检查同事设置'});
  };
  let created;
  await run(async(admin,roster)=>{
    const current=JSON.parse(await roster({includeDefaults:true,includeConnections:true}));
    assert.equal(current.defaultNewBotMode,'ask-on-write');
    assert.equal(current.connections[0].id,model);
    for(const id of ids){
      const row=current.bots.find(b=>b.id===id);
      assert.equal(row.connection,model); assert.equal(row.effort,'default');
    }
    await admin('set_defaults',{defaultNewBotMode:'full-access'});
    const batch=JSON.parse(await admin('batch_update',{items:ids.map(botId=>({botId,mode:'full-access'}))}));
    assert.deepEqual(batch.items.map(x=>x.before.mode),Array(3).fill('ask-on-write'));
    assert.deepEqual(batch.items.map(x=>x.after.mode),Array(3).fill('full-access'));
    created=await admin('create',{name:'新同事',role:'接单',avatarShape:'star',avatarColor:'violet'});
    assert.equal(app.snapshot().bots.find(b=>b.id===created).avatarColor,'violet');
    await admin('update',{botId:created,role:'审阅文件',model:'local',avatarShape:'gear'});
    const portrait=JSON.parse(await roster({})).bots.find(b=>b.id===created);
    assert.deepEqual([portrait.avatarShape,portrait.avatarColor],['gear','violet']);
    await assert.rejects(()=>admin('update',{botId:created,avatarColor:'invalid'}),/头像颜色/);
    await assert.rejects(()=>admin('batch_update',{items:[
      {botId:ids[0],role:'不可部分生效'},{botId:ids[1],connection:model,model:'不存在的模型'}]}),/模型/);
    await admin('archive',{botId:created});
    assert.ok(!JSON.parse(await roster({})).bots.some(b=>b.id===created));
    assert.ok(JSON.parse(await roster({includeArchived:true})).bots.find(b=>b.id===created).archived);
    await admin('restore',{botId:created});
    await assert.rejects(()=>admin('archive',{botId:'kbot'}),/同事/);
  });
  assert.equal(approvals.length,0);
  assert.deepEqual(app.snapshot().bots.filter(b=>ids.includes(b.id)).map(b=>b.role),Array(3).fill('初始'));
  assert.equal(app.snapshot().bots.find(b=>b.id===created).role,'审阅文件');
  app.close();app=workbench(opts);
  assert.equal(app.snapshot().bots.find(b=>b.id===created).avatarShape,'gear');
  const originalTeam=app.snapshot().bots.filter(b=>ids.includes(b.id) || b.id==='kbot');
  assert.equal(new Set(originalTeam.map(b=>b.avatarShape)).size,originalTeam.length);
  assert.equal(new Set(originalTeam.map(b=>b.avatarColor)).size,originalTeam.length);
  assert.equal(app.snapshot().settings.defaultNewBotMode,'full-access');
  const manual=app.saveBot({name:'从表单新建',role:'',connection:model});
  assert.equal(app.snapshot().bots.find(b=>b.id===manual).mode,'full-access');
  main('ask-on-write');
  await run(async admin=>{
    await admin('update',{botId:'kbot',mode:'full-access'});
  });
  assert.equal(app.snapshot().bots.find(b=>b.id==='kbot').mode,'ask-on-write');
  assert.equal(approvals.length,1);
  allow=true;
  await run(async admin=>{await admin('update',{botId:'kbot',mode:'full-access'});});
  assert.equal(approvals.length,2);
  await app.importMcp({mcpServers:{design:{url:'http://localhost/design'}}});
  const batch={items:ids.map(botId=>({botId,addMcp:['design']}))};
  await run(async(admin,roster)=>{
    const catalog=JSON.parse(await roster({includeCapabilities:true}));
    assert.equal(catalog.capabilities.mcp[0].name,'design');
    assert.deepEqual(catalog.bots.find(b=>b.id===ids[0]).enabledMcp,[]);
    await assert.rejects(admin('batch_update',{items:[batch.items[0],{botId:ids[1],addMcp:['unknown']}]}),/目录/);
    allow=false;await admin('batch_update',batch);
    assert.deepEqual((await app.desktopSnapshot()).enabledMcp[ids[0]],[]);
  });
  await run(async admin=>{
    allow=true;await admin('batch_update',batch);
    const {enabledMcp}=await app.desktopSnapshot();
    for(const id of ids) assert.deepEqual(enabledMcp[id],['design']);
    assert.match(approvals.at(-1).target,/甲.*\+ MCP\(design\).*乙.*丙/);
  });
  assert.equal(app.snapshot().bots.find(b=>b.id==='kbot').mode,'full-access');
  await run(async(_a,_r,turn)=>assert.ok(!turn.tools.some(tool=>tool.name==='manage_bot')),manual);
});

test('能力名册只给主 Bot 可读的技能入口，常规共享路径只报告一次',async t=>{
  const root=await mkdtemp(join(tmpdir(),'kbot-roster-skills-'));
  const shared=join(root,'shared');
  async function file(name,source,dir) {
    const entryPath=join(dir,'SKILL.md');
    await mkdir(dir,{recursive:true});
    await writeFile(entryPath,'skill body '+name);
    return {name,source,description:name,path:dir,entryPath};
  }
  const common=await Promise.all(['huashu-design','frontend-slides','vismith'].map(name=>file(name,'shared',join(shared,name))));
  const nested=await file('alias','shared',join(shared,'collection','folder'));
  const builtin=await file('builtin-review','builtin',join(root,'builtin','review'));
  const disabled=await file('disabled','shared',join(shared,'disabled'));
  const peerOnly=await file('local','project',join(root,'peer-project','local'));
  const shadow=await file('vismith','project',join(root,'peer-project','vismith'));
  const privateFile=await file('protected','legacy',join(root,'engine-state','protected'));
  let plain, result, bodies;
  const engine={
    discoverSkillCatalog:async({workspace})=>({
      sharedDir:shared,roots:[],skills:workspace===join(root,'bots','kbot','workspace')
        ? [...common,nested,builtin,disabled,privateFile] : [peerOnly,shadow],
    }),
    async runTurn(turn) {
      const roster=turn.tools.find(tool=>tool.name==='team_roster');
      plain=JSON.parse(await roster.execute({}));
      result=JSON.parse(await roster.execute({includeCapabilities:true})).capabilities;
      const entries=result.skills.filter(s=>s.entry!==null);
      bodies=await Promise.all(entries.map(s=>readFile(turn.assertPath(resolve(result.skillFiles.sharedRoot,
        s.entry ?? join(s.name,'SKILL.md'))),'utf8')));
      return 'ok';
    },
  };
  const app=workbench({root,engine});
  t.after(async()=>{await app.close();await rm(root,{recursive:true,force:true,maxRetries:4});});
  const connection=app.saveConnection({name:'模拟',model:'local',protocol:'openai',baseUrl:'http://127.0.0.1:1',apiKey:'fixture'});
  app.saveBot({id:'kbot',name:'KBot',connection,mode:'full-access'});
  app.saveBot({name:'同事'});
  await app.setBotCapabilities({botId:'kbot',kind:'skill',enabledNames:[...common,nested,builtin,privateFile].map(s=>s.name)});
  await app.run({chat:'kbot',text:'查阅技能名册'});
  assert.equal(plain.capabilities,undefined);
  assert.equal(result.skillFiles.sharedRoot,shared);
  const byName=new Map(result.skills.map(s=>[s.name,s]));
  for(const s of common) {
    assert.equal(byName.get(s.name).source,'shared');
    assert.ok(!Object.hasOwn(byName.get(s.name),'entry'));
  }
  assert.equal(byName.get('alias').entry,join('collection','folder','SKILL.md'));
  assert.equal(byName.get('builtin-review').entry,builtin.entryPath);
  for(const s of [disabled,peerOnly,privateFile]) assert.equal(byName.get(s.name).entry,null);
  assert.deepEqual(bodies.sort(),[...common,nested,builtin].map(s=>'skill body '+s.name).sort());
  assert.ok(!JSON.stringify(result).includes('skill body'));
});

test('自动唤醒、受托、派单、职责、群聊及汇总回合不具备直接用户来源',()=>{
  const b={id:'kbot'},ctx={chat:b.id};
  assert.equal(isDirectUserTurn(ctx,b),true);
  for(const patch of [{userInitiated:false},{nested:true},{assignment:{}},{duty:'d'},{group:true},{synthesis:{}},{chat:'other'}])
    assert.equal(isDirectUserTurn({...ctx,...patch},b),false);
});

test('改资料保留原审批，实际修改权限才取消挂起的写入',async t=>{
  const root=await mkdtemp(join(tmpdir(),'kbot-pending-profile-'));
  let approval;
  const ready=new Promise(resolve=>{approval=resolve;});
  const app=workbench({root,engine:{runTurn:turn=>turn.tools.find(t=>t.name==='memory')
    .execute({action:'save',topic:'交接',content:'待确认'})},emit:e=>{if(e.type==='approval_needed') approval(e);}});
  t.after(async()=>{app.close();await rm(root,{recursive:true,force:true,maxRetries:4});});
  const connection=app.saveConnection({name:'测试',model:'local',protocol:'openai',baseUrl:'http://localhost:1',apiKey:'fixture'});
  const profile={id:'kbot',name:'KBot',role:'助理',connection,mode:'ask-on-write'};
  app.saveBot(profile);
  const turn=app.run({chat:'kbot',text:'请记下来'});
  const {id}=await ready;
  app.saveBot({...profile,name:'新名字',role:'新职责'});
  assert.equal(app.snapshot().pending[0]?.id,id);
  app.saveBot({...profile,mode:'full-access'});
  await turn;
  assert.equal(app.snapshot().pending.length,0);
  assert.equal(app.listMemories('kbot').length,0);
});
