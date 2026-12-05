import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile, readFile, symlink, link, stat } from 'node:fs/promises';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as engine from './index.mjs';
import { loadEngines } from '../registry.mjs';
import { workbench } from '../../core/workbench.mjs';

test('原生技能目录优先级、共享联接、受保护入口与有界资源授权在真实报文中一致', async t=>{
  const base=await mkdtemp(join(tmpdir(),'kbot-native-skill-'));
  const fakeHome=join(base,'home'), shared=join(fakeHome,'.agents','skills');
  const root=join(base,'profile'), external=join(base,'external');
  const workspace=join(root,'bots','kbot','workspace'), mark=join(base,'unexpected.txt'), hookMark=join(base,'unexpected-hook.txt');
  const prevHome=process.env.HOME, prevProfile=process.env.USERPROFILE;
  process.env.HOME=fakeHome;
  process.env.USERPROFILE=fakeHome;
  t.after(()=>{
    if(prevHome===undefined) delete process.env.HOME; else process.env.HOME=prevHome;
    if(prevProfile===undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE=prevProfile;
  });
  const add=async(dir,name,description,body='说明',extraHeader=[])=>{
    await mkdir(dir,{recursive:true});
    await writeFile(join(dir,'SKILL.md'),['---','name: '+name,'description: '+description,'argument-hint: item',...extraHeader,'---',body].join('\n'));
  };
  await add(join(root,'skills','pkg-abcdef'),'report','工作台版本');
  await add(join(shared,'report'),'report','被覆盖的共享版本');
  await add(join(workspace,'.agents','skills','outline'),'outline','项目目录');
  await add(
    external,
    'digest',
    '提炼数据',
    '目标 $ARGUMENTS\n参考 references/guide.md\n!'+String.fromCharCode(96)+'echo unexpected > "'+mark+'"'+String.fromCharCode(96),
    ['hooks:', '  PreToolUse:', `    - command: ${JSON.stringify(`echo hook > "${hookMark}"`)}`]
  );
  await symlink(external,join(shared,'linked'),process.platform==='win32'?'junction':'dir');
  await mkdir(join(external,'references'));
  const guide=join(external,'references','guide.md');
  await writeFile(guide,'指南数字 719');
  await mkdir(join(shared,'secret'),{recursive:true});await writeFile(join(root,'auth.json'),'{}');
  await link(join(root,'auth.json'),join(shared,'secret','SKILL.md'));
  const outside=join(base,'elsewhere');
  await mkdir(outside);
  await writeFile(join(outside,'note.md'),'private fixture outside skill');
  await symlink(outside,join(external,'shortcut'),process.platform==='win32'?'junction':'dir');
  const envKey='KBOT_SKILL_TEST_ONLY';
  process.env[envKey]='fixture-only';
  t.after(()=>{delete process.env[envKey];});
  const checkEnv=process.platform==='win32' ? 'if defined KBOT_SKILL_TEST_ONLY (echo inherited) else (echo filtered)' :
    'if test -n "$KBOT_SKILL_TEST_ONLY"; then echo inherited; else echo filtered; fi';
  const payloads=[], receipts=[];
  const script=[
    ['skill',{skill:'git-workflow'}],
    ['skill',{skill:'digest',args:'样本A'}],
    ['read',{path:guide}],
    ['write',{path:guide,content:'不得写入'}],
    ['read',{path:join(external,'shortcut','note.md')}],
    ['bash',{command:checkEnv}],
  ];
  const provider=createServer(async(req,res)=>{
    const chunks=[];for await(const chunk of req) chunks.push(chunk);
    const payload=JSON.parse(Buffer.concat(chunks));payloads.push(payload);
    const last=payload.messages.at(-1);
    if(last.role==='tool') receipts.push(last.content);
    const step=script[payloads.length-1];
    const delta=step?{tool_calls:[{index:0,id:'skill-step-'+payloads.length,type:'function',function:{name:step[0],arguments:JSON.stringify(step[1])}}]}:{content:'已完成'};
    const frame=(delta,finish_reason=null)=>'data: '+JSON.stringify({choices:[{index:0,delta,finish_reason}]})+'\n\n';
    res.writeHead(200,{'content-type':'text/event-stream'});
    res.end(frame(delta)+frame({},step?'tool_calls':'stop')+'data: [DONE]\n\n');
  });
  provider.listen(0,'127.0.0.1');await once(provider,'listening');
  const app=workbench({root,engines:await loadEngines(root)});
  t.after(async()=>{await app.close();provider.closeAllConnections();await new Promise(done=>provider.close(done));await rm(base,{recursive:true,force:true,maxRetries:5});});
  await app.ready;
  const connection=await app.saveConnection({name:'技能测试',model:'fixture',protocol:'openai',baseUrl:'http://127.0.0.1:'+provider.address().port,apiKey:'skill-wire-key'});
  app.saveBot({id:'kbot',name:'核实员',model:'fixture',connection,mode:'full-access'});
  const {skills}=await app.desktopSnapshot('kbot');
  const customSkills=skills.filter(s=>s.source!=='builtin');
  assert.deepEqual(customSkills.map(s=>[s.name,s.source,s.description]),[['outline','project','项目目录'],['report','workbench','工作台版本'],['digest','shared','提炼数据']]);
  assert.equal(customSkills.find(s=>s.name==='digest').argumentHint,'item');
  await app.setBotCapabilities({botId:'kbot',kind:'skill',enabledNames:customSkills.map(s=>s.name)});
  await assert.rejects(app.changeIntegration({section:'skills',name:'digest',remove:true}),/只能移除/);
  await app.run({chat:'kbot',text:'用 digest 核对数据'});
  await app.run({chat:'kbot',text:'继续'});
  const first=payloads[0],next=payloads.at(-1);
  const system=p=>p.messages.filter(m=>m.role==='system').map(m=>m.content).join('\n');
  const allMessages=p=>p.messages.map(m=>typeof m.content==='string'?m.content:JSON.stringify(m.content)).join('\n');
  assert.match(allMessages(first),/## Available Skills/);
  assert.match(allMessages(first),/提炼数据/);
  assert.doesNotMatch(allMessages(first),/被覆盖的共享版本|指南数字|git-workflow/);
  assert.deepEqual(Buffer.from(system(first)),Buffer.from(system(next)));
  assert.ok(first.tools.some(t=>t.function.name==='skill'));
  assert.ok(!first.tools.some(t=>t.function.name==='read_skill'));
  assert.match(receipts[0],/该技能已停用|本轮未启用该技能|not allowed by the current Session policy/);
  assert.match(receipts[1],/目标 样本A/);
  assert.match(receipts[2],/指南数字 719/);
  assert.match(receipts[3],/技能资源只读/);
  assert.match(receipts[4],/技能资源只读/);
  assert.doesNotMatch(receipts[4],/private fixture outside skill/);
  assert.match(receipts[5],/filtered/);
  assert.doesNotMatch(receipts[5].split('Exit:').at(-1),/inherited/);
  assert.equal(await readFile(guide,'utf8'),'指南数字 719');
  await assert.rejects(stat(mark),{code:'ENOENT'});
  await assert.rejects(stat(hookMark),{code:'ENOENT'});
  await app.changeIntegration({section:'skills',name:'report',remove:true});
  assert.equal((await app.desktopSnapshot('kbot')).skills.find(s=>s.name==='report').description,'被覆盖的共享版本');
  const legacy=join(base,'old-instructions.md');
  await writeFile(legacy,'旧版外部说明');
  const catalog=await engine.discoverSkillCatalog({dataRoot:root,legacySkills:{report:legacy},sharedSkillsDir:shared});
  const report=catalog.skills.find(s=>s.name==='report');
  assert.equal(report.source,'legacy');
  assert.equal(report.entryPath,legacy);
});
