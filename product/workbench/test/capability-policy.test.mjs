import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {mkdtemp,rm,writeFile,readFile,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import JSZip from 'jszip';
import {loadEngines} from '../engines/registry.mjs';
import {workbench} from '../core/workbench.mjs';

test('旧名单按历史成员迁移一次，新成员和后来发现的能力保持关闭',async t=>{
  const root=await mkdtemp(join(tmpdir(),'cap-policy-'));
  const names=['review','design'];
  const engine={runTurn(){},discoverSkillCatalog:async()=>({skills:names.map(name=>({name,source:'shared'})),roots:[]})};
  let app=workbench({root,engine});
  t.after(async()=>{await app.close();await rm(root,{recursive:true,force:true,maxRetries:4});});
  await app.ready;
  const peer=app.saveBot({name:'作者'});
  await app.saveIntegrations({servers:{docs:{type:'http',url:'http://localhost/docs'}}});
  assert.deepEqual((await app.desktopSnapshot(peer)).enabledSkills[peer],[]);
  await app.close();
  const db=new DatabaseSync(join(root,'workbench.sqlite'));
  db.exec("DELETE FROM settings WHERE k='botCapabilityVersion' OR k LIKE 'enabledSkills:%' OR k LIKE 'enabledMcp:%'");
  db.prepare('INSERT OR REPLACE INTO settings VALUES(?,?)').run('disabledSkills:'+peer,'["design"]');db.close();
  app=workbench({root,engine});await app.ready;
  names.push('new');
  const fresh=app.saveBot({name:'新同事'});
  await app.importMcp({mcpServers:{new:{url:'http://localhost/new'}}});
  const snap=await app.desktopSnapshot(peer);
  assert.deepEqual(snap.enabledSkills[peer],['review']);
  assert.deepEqual(snap.enabledMcp[peer],['docs']);
  assert.deepEqual(snap.enabledMcp[fresh],[]);
  assert.deepEqual(snap.enabledSkills[fresh],[]);
  await app.setMcpEnabled({botId:fresh,name:'new',enabled:true});
  assert.deepEqual((await app.desktopSnapshot(fresh)).enabledMcp[fresh],['new']);
  const archive=join(root,'backup.zip');await app.exportBackup({destination:archive});
  const zip=await JSZip.loadAsync(await readFile(archive));
  const restoredRoot=join(root,'restored');await mkdir(restoredRoot);
  await writeFile(join(restoredRoot,'workbench.sqlite'),await zip.file('workbench.sqlite').async('nodebuffer'));
  const restored=workbench({root:restoredRoot,engine});
  try {
    const saved=await restored.desktopSnapshot(fresh);
    assert.deepEqual(saved.enabledMcp[fresh],['new']);
    assert.deepEqual(saved.enabledSkills[peer],['review']);
  } finally {await restored.close();}
});

test('真实 Host 下不同 Bot 的 MCP 与 Skill 策略通过 session.policy 彻底隔离', {timeout:30000}, async t=>{
  const base=await mkdtemp(join(tmpdir(),'cap-host-isolation-'));
  const root=join(base,'profile'), fakeHome=join(base,'home');
  const prevHome=process.env.HOME, prevProfile=process.env.USERPROFILE;
  process.env.HOME=fakeHome;
  process.env.USERPROFILE=fakeHome;
  t.after(()=>{
    if(prevHome===undefined) delete process.env.HOME; else process.env.HOME=prevHome;
    if(prevProfile===undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE=prevProfile;
  });
  await mkdir(join(root,'kodax-host','skills','skill-a'),{recursive:true});
  await writeFile(join(root,'kodax-host','skills','skill-a','SKILL.md'),'---\nname: skill-a\ndescription: 仅甲可见技能\n---\n甲技能正文\n');
  await mkdir(join(root,'kodax-host','skills','skill-b'),{recursive:true});
  await writeFile(join(root,'kodax-host','skills','skill-b','SKILL.md'),'---\nname: skill-b\ndescription: 仅乙可见技能\n---\n乙技能正文\n');

  const mcpFixture=fileURLToPath(new URL('./mcp-fixture.mjs',import.meta.url));
  const alphaReceipt=join(base,'alpha.txt'), betaReceipt=join(base,'beta.txt');
  const wire=[], outputs=[];
  let scripted=[];
  const server=createServer(async(req,res)=>{
    const chunks=[];for await(const chunk of req) chunks.push(chunk);
    const body=JSON.parse(Buffer.concat(chunks));
    wire.push(body);
    const last=body.messages.at(-1);
    if(last.role==='tool') outputs.push(last.content);
    const call=scripted.shift();
    const delta=call
      ? {tool_calls:[{index:0,id:'iso-'+wire.length,type:'function',function:{name:call[0],arguments:JSON.stringify(call[1])}}]}
      : {content:'已完成'};
    const frame=(d,finish_reason=null)=>'data: '+JSON.stringify({choices:[{index:0,delta:d,finish_reason}]})+'\n\n';
    res.writeHead(200,{'content-type':'text/event-stream'});
    res.end(frame(delta)+frame({},call?'tool_calls':'stop')+'data: [DONE]\n\n');
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const app=workbench({root,engines:await loadEngines(root)});
  t.after(async()=>{
    await app.close();
    server.closeAllConnections();
    await new Promise(done=>server.close(done));
    await rm(base,{recursive:true,force:true,maxRetries:5});
  });
  await app.ready;
  const connection=await app.saveConnection({name:'local',model:'fixture',protocol:'openai',baseUrl:'http://127.0.0.1:'+server.address().port,apiKey:'iso-key'});
  await app.changeIntegration({section:'servers',name:'alpha',value:{type:'stdio',command:process.execPath,args:[mcpFixture,alphaReceipt]}});
  await app.changeIntegration({section:'servers',name:'beta',value:{type:'stdio',command:process.execPath,args:[mcpFixture,betaReceipt]}});
  app.saveBot({id:'kbot',name:'甲同事',connection,mode:'full-access'});
  const peer=app.saveBot({name:'乙同事',connection,mode:'full-access'});
  await app.setBotCapabilities({botId:'kbot',kind:'mcp',enabledNames:['alpha']});
  await app.setBotCapabilities({botId:'kbot',kind:'skill',enabledNames:['skill-a']});
  await app.setBotCapabilities({botId:peer,kind:'mcp',enabledNames:[]});
  await app.setBotCapabilities({botId:peer,kind:'skill',enabledNames:['skill-b']});

  const betaCursor=Buffer.from(JSON.stringify({v:1,server:'beta',query:'',offset:0,limit:10}),'utf8').toString('base64url');
  scripted=[
    ['mcp_search',{query:'lookup_note'}],
    ['mcp_search',{cursor:betaCursor}],
    ['skill',{skill:'skill-b'}],
    ['skill',{skill:'skill-a'}],
  ];
  await app.run({chat:'kbot',text:'检查甲的能力边界'});
  const kbotText=JSON.stringify(wire[0].messages);
  assert.match(kbotText,/仅甲可见技能/);
  assert.doesNotMatch(kbotText,/仅乙可见技能/);
  assert.match(outputs[0],/mcp:alpha:tool:lookup_note/);
  assert.doesNotMatch(outputs[0],/beta/);
  assert.match(outputs[1],/not allowed by the current Session policy|cursor/i);
  assert.match(outputs[2],/该技能已停用|本轮未启用该技能|not allowed/);
  assert.match(outputs[3],/甲技能正文/);

  const wireBeforePeer=wire.length;
  outputs.length=0;
  scripted=[['skill',{skill:'skill-a'}],['skill',{skill:'skill-b'}]];
  await app.run({chat:peer,text:'检查乙的能力边界'});
  const peerFirst=wire[wireBeforePeer];
  const peerText=JSON.stringify(peerFirst.messages);
  assert.match(peerText,/仅乙可见技能/);
  assert.doesNotMatch(peerText,/仅甲可见技能|alpha|beta/);
  assert.ok(!peerFirst.tools.some(t=>t.function.name.startsWith('mcp_')));
  assert.match(outputs[0],/该技能已停用|本轮未启用该技能|not allowed/);
  assert.match(outputs[1],/乙技能正文/);
});
