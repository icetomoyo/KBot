import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { workbench } from '../core/workbench.mjs';
import { loadEngines } from '../engines/registry.mjs';

test('旧连接密钥迁入 Host，重启后可用，移除后两处均无明文',async t=>{
  const root=await mkdtemp(join(tmpdir(),'kbot-host-settings-'));
  let app=workbench({root,engine:{runTurn(){}}});
  t.after(async()=>{await app.close();await rm(root,{recursive:true,force:true,maxRetries:5});});
  const secret='fixture-migrate-112233';
  const id=app.saveConnection({name:'fixture',protocol:'openai',model:'local',apiKey:secret,baseUrl:'http://localhost:1'});
  const folder=join(root,'skills','old-review');
  await mkdir(folder,{recursive:true});
  await writeFile(join(folder,'SKILL.md'),'---\nname: old-review\ndescription: test migration\n---\nlegacy body');
  const legacyFile=join(root,'old.md');
  await writeFile(legacyFile,'登记技能说明');
  app.saveIntegrations({skills:{'old-link':legacyFile},servers:{old:{type:'http',url:'http://localhost:1/mcp',headers:{Authorization:'Bearer migrated-mcp-secret'}}}});
  async function reopen(){
    await app.close();
    app=workbench({root,engines:await loadEngines(root)});
    await app.ready;
  }
  await reopen();
  const first=await app.desktopSnapshot('kbot');
  assert.ok(first.skills.some(s=>s.name==='old-link' && s.source==='workbench'));
  await Promise.all(['alpha','beta'].map(name=>app.changeIntegration({section:'servers',name,value:{type:'http',url:'http://localhost:1/'+name}})));
  assert.deepEqual(Object.keys(app.snapshot('kbot').integrations.servers).sort(),['alpha','beta','old']);
  assert.deepEqual(first.integrations.servers.old.headers,{Authorization:''});
  assert.ok(!JSON.stringify(first).includes('migrated-mcp-secret'));
  assert.ok(!(await readFile(join(root,'auth.json'),'utf8')).includes('migrated-mcp-secret'));
  assert.equal(first.skills.find(s=>s.name==='old-review').entryPath,join(root,'kodax-host','skills','old-review','SKILL.md'));
  await app.setSkillEnabled({botId:'kbot',name:'old-review',enabled:false});
  const saved=()=>readFile(join(root,'kodax-host','auth.json'),'utf8');
  assert.ok((await saved()).includes(secret));
  assert.ok(!(await readFile(join(root,'auth.json'),'utf8')).includes(secret));
  await reopen();
  assert.ok((await app.desktopSnapshot('kbot')).skills.find(s=>s.name==='old-review').disabled);
  assert.deepEqual(app.snapshot('kbot').integrations.servers.old.headers,{Authorization:''});
  assert.ok(app.snapshot('kbot').connections.find(c=>c.id===id).maskedKey);
  await app.removeKey(id);
  assert.ok(!(await saved()).includes(secret));
  assert.equal(app.snapshot('kbot').connections.find(c=>c.id===id).maskedKey,'');
});
