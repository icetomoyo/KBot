import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { link, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import JSZip from 'jszip';
import { workbench } from '../core/workbench.mjs';
import { openStore } from '../core/store.mjs';

test('备份可重新打开，默认隔离凭据、私有硬链接与工作区外目录', async t => {
  const base = await mkdtemp(join(tmpdir(),'kbot-backup-check-'));
  const root = join(base,'data'), outside = join(base,'outside');
  const workspace = join(root,'bots','kbot','workspace');
  const app = workbench({root,engine:{runTurn:async()=>{ throw Error("unexpected model call"); }}});
  t.after(async () => { app.close(); await rm(base,{recursive:true,force:true}); });
  await mkdir(workspace,{recursive:true});
  await mkdir(outside);
  await writeFile(join(outside,'other.txt'),'external');
  await symlink(outside,join(workspace,'linked'),process.platform === 'win32' ? 'junction' : 'dir');
  const secret = 'fixture-backup-key';
  app.saveConnection({name:'回环',protocol:'openai',model:'budget',apiKey:secret,baseUrl:'http://127.0.0.1:1234'});
  const id = app.saveBot({name:'票据核对',role:'核算票据',mode:'ask-on-write'});
  await link(join(root,'auth.json'),join(workspace,'paper.txt'));
  await link(join(root,'workbench.sqlite'),join(workspace,'alias.db'));
  await writeFile(join(workspace,'核对.txt'),'报表-18');
  const summary = await app.dataSummary();
  assert.equal(summary.root,root);
  assert.ok(summary.databaseBytes>0);
  assert.equal(summary.workspaceBytes,Buffer.byteLength('报表-18'));
  assert.equal(summary.hasCredentials,true);

  const destination = join(base,'办公备份.zip');
  await writeFile(destination,'previous');
  assert.equal(await app.exportBackup({destination}),destination);
  const zip = await JSZip.loadAsync(await readFile(destination),{checkCRC32:true});
  assert.deepEqual(Object.keys(zip.files).filter(n=>!zip.files[n].dir).sort(),[
    'bots/kbot/workspace/核对.txt','manifest.json','workbench.sqlite',
  ]);
  assert.equal(await zip.file('bots/kbot/workspace/核对.txt').async('string'),'报表-18');
  const manifest = JSON.parse(await zip.file('manifest.json').async('string'));
  assert.equal(manifest.includeCredentials,false);
  assert.ok(manifest.version && Date.parse(manifest.exportedAt));
  const restored = join(base,'restored');
  const bytes = await zip.file('workbench.sqlite').async('nodebuffer');
  assert.ok(!bytes.includes(Buffer.from(secret)));
  await mkdir(restored);
  await writeFile(join(restored,'workbench.sqlite'),bytes);
  const store = openStore(restored);
  try {
    assert.equal(store.one('PRAGMA integrity_check').integrity_check,'ok');
    assert.equal(store.one('SELECT name FROM bots WHERE id=?',id).name,'票据核对');
  } finally { store.db.close(); }

  const privateZip = await JSZip.loadAsync(await readFile(await app.exportBackup({destination,includeCredentials:true})));
  assert.ok((await privateZip.file('auth.json').async('string')).includes(secret));
  assert.equal(JSON.parse(await privateZip.file('manifest.json').async('string')).includeCredentials,true);
  assert.ok(!privateZip.file('bots/kbot/workspace/paper.txt'));
  const directoryTarget = join(base,'existing.zip');
  await mkdir(directoryTarget);
  await writeFile(join(directoryTarget,'keep'),'original');
  await assert.rejects(app.exportBackup({destination:directoryTarget}));
  assert.equal(await readFile(join(directoryTarget,'keep'),'utf8'),'original');
  assert.ok(!(await readdir(base)).some(name => name.startsWith('.kbot-backup-')));
});
