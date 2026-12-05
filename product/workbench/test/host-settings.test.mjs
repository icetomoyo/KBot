import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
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

test('工作台通过 Host provider.verify 校验已保存与草稿连接，无虚假 apiKeyEnv 且清理历史 kbot-workbench-*', { timeout: 20000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'kbot-host-settings-verify-'));
  const seen = [];
  let mode = 'ok';
  const secretBody = 'upstream-private-detail';
  const server = createServer((req, res) => {
    seen.push({ url: req.url, auth: req.headers.authorization });
    if (mode === 'ok') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ data: [] }));
      return;
    }
    res.writeHead(Number(mode), { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: { message: `${secretBody} draft-only-key` } }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const baseUrl = `http://127.0.0.1:${server.address().port}/v1`;
  let engines = await loadEngines(root);
  let app = workbench({ root, engines });
  t.after(async () => {
    await app.close();
    server.closeAllConnections();
    await new Promise(done => server.close(done));
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  });
  await app.ready;

  // Builtin catalog from Host provider.list localResult.
  const providers = app.snapshot().providers.filter(p => p.engine === 'kodax');
  assert.equal(providers.find(p => p.id === 'openai')?.apiKeyEnv, 'OPENAI_API_KEY');
  assert.equal(providers.find(p => p.id === 'deepseek')?.protocol, 'anthropic');
  assert.ok(!providers.some(p => p.id.endsWith('-cli')));

  // Draft testConnection succeeds via Host provider.verify without writing connections, config.json, or auth.json.
  assert.match(await app.testConnection({
    name: '草稿服务', protocol: 'openai', baseUrl, model: 'draft-m', apiKey: 'draft-only-key',
  }), /已连接 · 草稿服务 \/ draft-m/);
  assert.equal(app.snapshot().connections.length, 0);
  const authAfterDraft = await readFile(join(root, 'kodax-host', 'auth.json'), 'utf8').catch(() => '');
  assert.doesNotMatch(authAfterDraft, /draft-only-key/);
  assert.deepEqual((await engines.get('kodax').hostSettings.query('provider.custom.list')).items, []);

  // Draft HTTP error returns safe Chinese hint with no secret leak.
  mode = '401';
  await assert.rejects(
    app.testConnection({ name: '草稿服务', protocol: 'openai', baseUrl, model: 'draft-m', apiKey: 'draft-only-key' }),
    error => {
      assert.match(error.message, /HTTP 401.*API 密钥/);
      assert.ok(!error.message.includes(secretBody) && !error.message.includes('draft-only-key'));
      return true;
    }
  );
  mode = 'ok';

  // Saved connection uses kbot-connection-<hash> with no fake apiKeyEnv, verifies using stored Host key, and rejects once key is removed.
  const id = await app.saveConnection({ name: '正式服务', protocol: 'openai', baseUrl, model: 'prod-m', apiKey: 'saved-prod-key' });
  const customItems = (await engines.get('kodax').hostSettings.query('provider.custom.list')).items;
  assert.equal(customItems.length, 1);
  assert.match(customItems[0].name, /^kbot-connection-[a-f0-9]{64}$/);
  assert.equal(customItems[0].apiKeyEnv, undefined);
  assert.doesNotMatch(await readFile(join(root, 'kodax-host', 'config.json'), 'utf8'), /KBOT_/);

  assert.match(await app.testConnection(id), /已连接 · 正式服务 \/ prod-m/);
  assert.equal(seen.at(-1).auth, 'Bearer saved-prod-key');

  await app.removeKey(id);
  const countBeforeKeyless = seen.length;
  await assert.rejects(app.testConnection(id), /API Key/);
  assert.equal(seen.length, countBeforeKeyless);

  // Legacy kbot-workbench-<64hex> entries are retired cleanly on startup.
  const legacyName = 'kbot-workbench-' + 'a'.repeat(64);
  await engines.get('kodax').hostSettings.command('provider.custom.upsert', {
    provider: { name: legacyName, protocol: 'openai', baseUrl, model: 'legacy-m' },
  });
  await app.close();
  engines = await loadEngines(root);
  app = workbench({ root, engines });
  await app.ready;
  const afterRestart = (await engines.get('kodax').hostSettings.query('provider.custom.list')).items;
  assert.ok(!afterRestart.some(item => item.name === legacyName));
});
