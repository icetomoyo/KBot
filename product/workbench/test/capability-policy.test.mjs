import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtemp,rm,writeFile,readFile,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import JSZip from 'jszip';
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
