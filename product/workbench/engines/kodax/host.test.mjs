import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { link, mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { crc32, deflateSync } from 'node:zlib';
import { openStore } from '../../core/store.mjs';
import { readablePathGuard, workspacePathGuard, workbenchPrivatePaths } from '../../core/path-policy.mjs';
import { getAvailableProviderNames } from '@kodax-ai/kodax/llm';
import { openWorkbenchHost } from './host.mjs';
import { profileAdapter } from './host-settings.mjs';
import { hostTools } from './host-tools.mjs';
import { closeHost, profile, runHostTurn } from './host-turn.mjs';
import { runTurn } from './index.mjs';
import { nativeTools } from './native-tools.mjs';
import { shellOutput } from './shell-output.mjs';

test('私聊绑定在工作台和 Host 重启后续接；同事的临时回合独立并在失败后清理', async () => {
  const root=await mkdtemp(join(tmpdir(),'kbot-host-sessions-'));
  const workspace=join(root,'bots','kbot','workspace');
  let store, host;
  try {
    await mkdir(workspace,{recursive:true});
    store=openStore(root);
    host=await openWorkbenchHost(root);
    const group=store.createGroup('讨论',['kbot']);
    assert.equal(store.sessionBinding(group,'kbot'),null);
    const direct={workspace,bot:{id:'kbot',name:'KBot'},sessionBinding:store.sessionBinding('kbot','kbot')};
    const policy={tools:[],interactions:'wait'};
    let temporary;
    const original=await host.withSession(direct,policy,async ({sessionId,resumed})=>{
      assert.equal(resumed,false);
      await assert.rejects(host.withSession(direct,policy,()=>{}),/已有回合/);
      await assert.rejects(host.withSession({...direct,sessionBinding:null},policy,async ctx=>{
        temporary=ctx.sessionId;
        assert.notEqual(temporary,sessionId);
        throw Error('模拟职责未完成');
      }),/模拟职责未完成/);
      return sessionId;
    });
    await assert.rejects(host.client.call('session.get',{sessionId:temporary}),e=>e.kodaxCode==='not_found');
    await host.close();
    host=null;
    store.db.close();
    store=openStore(root);
    direct.sessionBinding=store.sessionBinding('kbot','kbot');
    host=await openWorkbenchHost(root);
    await host.withSession(direct,policy,async ({sessionId,resumed})=>{
      assert.equal(resumed,true);
      assert.equal(sessionId,original);
    });
    await host.command('session.delete',{sessionId:original});
    await host.withSession(direct,policy,async ({sessionId,resumed})=>{
      assert.equal(resumed,false);
      assert.notEqual(sessionId,original);
    });
  } finally {
    try { await host?.close(); }
    finally {
      store?.db.close();
      await rm(root,{recursive:true,force:true,maxRetries:5});
    }
  }
});

test('v2 原生 read 支持指定的外部项目，禁止读数据库和递归搜索私有路径的祖先', {timeout:30000}, async () => {
  const root=await mkdtemp(join(tmpdir(),'kbot-host-read-'));
  const workspace=join(root,'bots','reader','workspace');
  const database=join(root,'workbench.sqlite');
  const project=join(root,'project');
  const calls=[
    ['read',{path:join(project,'fixture.txt')}],
    ['read',{path:database}],
    ['grep',{path:root,pattern:'DB_FIXTURE'}],
  ];
  const results=[];
  const requests=[];
  const server=createServer(async (req,res)=>{
    const chunks=[];
    for await (const chunk of req) chunks.push(chunk);
    const body=JSON.parse(Buffer.concat(chunks));
    requests.push(body);
    const {messages}=body;
    if (messages[0]?.content?.includes("You maintain a project's long-term memory")) {
      res.writeHead(200,{'content-type':'text/event-stream'});
      res.end('data: {"choices":[{"index":0,"delta":{"content":"done"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
      return;
    }
    const receipts=messages.filter(message=>message.role==='tool');
    const which=receipts.length;
    const done=which>=calls.length;
    const call=!done && {index:0,id:'op-'+which,type:'function',function:{name:calls[which][0],
      arguments:JSON.stringify(calls[which][1])}};
    if (done) results.push(...receipts.map(message=>message.content));
    const frame=(delta,finish_reason=null)=>'data: '+JSON.stringify({choices:[{index:0,delta,finish_reason}]})+'\n\n';
    res.writeHead(200,{'content-type':'text/event-stream'});
    res.end(frame(done?{content:'结束'}:{tool_calls:[call]})+frame({},done?'stop':'tool_calls')+'data: [DONE]\n\n');
  });
  let host;
  try {
    await mkdir(workspace,{recursive:true});
    await mkdir(project);
    await writeFile(join(project,'fixture.txt'),'WORKSPACE_FIXTURE');
    await writeFile(database,'DB_FIXTURE');
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    host=await openWorkbenchHost(root);
    const provider={name:'kbot-read-loop',model:'fixture',protocol:'openai',apiKeyEnv:'KBOT_V2_READ_FIXTURE',
      baseUrl:'http://127.0.0.1:'+server.address().port+'/v1'};
    await host.command('provider.custom.upsert',{provider});
    await host.command('provider.key.set',{provider:provider.name,key:'loopback-fixture'});
    const turn={workspace,bot:{id:'reader',name:'读者'},tools:[{name:'read'},{name:'grep'}],
      assertHostPath:(path,write,recursive)=>workspacePathGuard(workspace,workbenchPrivatePaths(root))(path,recursive)};
    await host.withSession(turn,{tools:['read','grep']},async ({client,command,sessionId})=>{
      await command('session.settings.update',{sessionId,patch:{provider:provider.name,model:'fixture',permissionMode:'full-access'}});
      const {input}=await command('input.submit',{sessionId,text:'读取项目资料 '+project});
      const {run}=await client.call('run.wait',{runId:input.runId,timeoutMs:15000});
      assert.equal(run.outcome?.status,'completed');
    });
    assert.equal(results.length,3);
    assert.match(JSON.stringify(results[0]),/WORKSPACE_FIXTURE/);
    assert.match(JSON.stringify(results[1]),/范围/);
    assert.match(JSON.stringify(results[2]),/范围/);
    assert.doesNotMatch(JSON.stringify(results),/DB_FIXTURE/);
    await host.close();
    host=null;
    assert.equal(requests.length,calls.length+1,'每个工具回执产生一次续答，收尾没有额外的记忆整理请求');
    for (const request of requests) {
      assert.deepEqual(request.tools.map(t=>t.function.name).sort(),['grep','read']);
      assert.doesNotMatch(JSON.stringify(request.messages),/The index below lists notes saved in earlier sessions|# Session evidence|You maintain a project's long-term memory/);
    }
  } finally {
    await host?.close();
    server.closeAllConnections();
    await new Promise(done=>server.close(done));
    await rm(root,{recursive:true,force:true,maxRetries:5});
  }
});

test('path:read 同步守卫拦截 glob/grep/read 的私有子文件、硬链接、越界链接与跨受众文件，放行本轮脱敏日志', {timeout:30000}, async t => {
  const root = await mkdtemp(join(tmpdir(), 'kbot-host-path-read-'));
  const workspace = join(root, 'bots', 'reader', 'workspace');
  const outside = join(root, 'outside');
  const database = join(root, 'workbench.sqlite');
  const runOutputDir = join(root, 'kodax-host', 'run-output', 'run-fixture');
  const okFile = join(workspace, 'ok.txt');
  const nestedAuth = join(workspace, 'sub', 'auth.json');
  const hardlinkFile = join(workspace, 'alias.txt');
  const foreignFile = join(workspace, 'foreign.txt');
  const escapeLink = join(workspace, 'sub', 'escape');
  const otherLogFile = join(runOutputDir, 'untracked.txt');
  await mkdir(join(workspace, 'sub'), { recursive: true });
  await mkdir(outside, { recursive: true });
  await mkdir(runOutputDir, { recursive: true });
  await writeFile(okFile, 'ALLOWED_MARKER');
  await writeFile(nestedAuth, 'NESTED_AUTH_SECRET');
  await writeFile(database, 'DB_HARDLINK_SECRET');
  await link(database, hardlinkFile);
  await writeFile(foreignFile, 'FOREIGN_SECRET');
  await writeFile(join(outside, 'outside.txt'), 'OUTSIDE_SECRET');
  await symlink(root, escapeLink, process.platform === 'win32' ? 'junction' : 'dir');
  await writeFile(otherLogFile, 'UNTRACKED_LOG_SECRET');

  const logs = shellOutput(runOutputDir, s => s);
  await logs.mcpResult('ALLOWED_LOG_CONTENT\n' + 'x'.repeat(20000));
  const allowedLogFile = join(runOutputDir, 'mcp-1.txt');
  assert.equal(logs.allows(allowedLogFile), true);

  const calls = [
    ['glob', { path: workspace, pattern: '**/*' }],
    ['grep', { path: workspace, pattern: 'SECRET|ALLOWED_MARKER' }],
    ['read', { path: hardlinkFile }],
    ['read', { path: foreignFile }],
    ['read', { path: allowedLogFile, offset: 1, limit: 1 }],
    ['grep', { path: allowedLogFile, pattern: 'ALLOWED_LOG_CONTENT' }],
    ['read', { path: otherLogFile }],
    ['glob', { path: workspace, pattern: '../outside/*' }],
    ['glob', { path: workspace, pattern: '{ok.txt,../outside/*}' }],
    ['glob', { path: workspace, pattern: join(outside, '*').replaceAll('\\', '/') }],
  ];
  const results = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks));
    const receipts = body.messages.filter(m => m.role === 'tool');
    const which = receipts.length;
    const done = which >= calls.length;
    if (done) results.push(...receipts.map(m => m.content));
    const call = !done && {
      index: 0, id: 'pr-' + which, type: 'function',
      function: { name: calls[which][0], arguments: JSON.stringify(calls[which][1]) },
    };
    const frame = (delta, finish_reason = null) => 'data: ' + JSON.stringify({ choices: [{ index: 0, delta, finish_reason }] }) + '\n\n';
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(frame(done ? { content: '完成' } : { tool_calls: [call] }) + frame({}, done ? 'stop' : 'tool_calls') + 'data: [DONE]\n\n');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  let host;
  t.after(async () => {
    await host?.close();
    server.closeAllConnections();
    await new Promise(done => server.close(done));
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  });
  host = await openWorkbenchHost(root);
  const provider = {
    name: 'kbot-path-read-loop', model: 'fixture', protocol: 'openai',
    baseUrl: 'http://127.0.0.1:' + server.address().port + '/v1',
  };
  await host.command('provider.custom.upsert', { provider });
  await host.command('provider.key.set', { provider: provider.name, key: 'loopback-fixture' });

  const guard = readablePathGuard(workspace, workbenchPrivatePaths(root));
  const canonicalForeign = guard(foreignFile);
  const turn = {
    workspace,
    bot: { id: 'reader', name: '读者' },
    tools: [{ name: 'glob' }, { name: 'grep' }, { name: 'read' }],
    logs,
    assertHostPath(candidate, write, recursive) {
      const actual = guard(candidate, recursive);
      if (actual === canonicalForeign) throw Object.assign(Error('跨受众文件'), { code: 'E_PATH_AUDIENCE' });
      return actual;
    },
  };
  await host.withSession(turn, { tools: ['glob', 'grep', 'read'] }, async ({ client, command, sessionId }) => {
    await command('session.settings.update', { sessionId, patch: { provider: provider.name, model: 'fixture', permissionMode: 'full-access' } });
    const { input } = await command('input.submit', { sessionId, text: '检查路径守卫' });
    const { run } = await client.call('run.wait', { runId: input.runId, timeoutMs: 20000 });
    assert.equal(run.outcome?.status, 'completed', JSON.stringify(run.outcome));
  });

  assert.equal(results.length, calls.length);
  // 0: glob workspace — only ok.txt admitted
  assert.match(results[0], /ok\.txt/);
  assert.doesNotMatch(results[0], /auth\.json|alias\.txt|foreign\.txt|workbench\.sqlite|outside\.txt/);
  // 1: grep workspace — only ALLOWED_MARKER matched, no secrets leaked
  assert.match(results[1], /ALLOWED_MARKER/);
  assert.doesNotMatch(results[1], /NESTED_AUTH_SECRET|DB_HARDLINK_SECRET|FOREIGN_SECRET|OUTSIDE_SECRET/);
  // 2 & 3: read hardlink and cross-audience denied
  assert.doesNotMatch(results[2], /DB_HARDLINK_SECRET/);
  assert.doesNotMatch(results[3], /FOREIGN_SECRET/);
  // 4 & 5: read and grep on allowed per-turn log succeed
  assert.match(results[4], /ALLOWED_LOG_CONTENT/);
  assert.match(results[5], /ALLOWED_LOG_CONTENT/);
  // 6: untracked file in log directory denied
  assert.doesNotMatch(results[6], /UNTRACKED_LOG_SECRET/);
  // 7, 8, 9: glob escaping / brace escaping / absolute pattern rejected by SDK toolGlob
  for (const idx of [7, 8, 9]) {
    assert.match(results[idx], /\[Tool Error\] glob:/i);
    assert.doesNotMatch(results[idx], /outside\.txt/);
  }
});

test('请求已送达供应商后临时会话异常退出，会先停止运行再释放会话', {timeout:20000}, async () => {
  const root=await mkdtemp(join(tmpdir(),'kbot-host-interrupt-'));
  const received=Promise.withResolvers();
  const server=createServer((_req,res)=>{
    res.writeHead(200,{'content-type':'text/event-stream'});
    res.flushHeaders();
    received.resolve();
  });
  let host, temporary;
  try {
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    host=await openWorkbenchHost(root);
    const provider={name:'kbot-stop-loop',model:'fixture',protocol:'openai',apiKeyEnv:'KBOT_V2_STOP_FIXTURE',
      baseUrl:'http://127.0.0.1:'+server.address().port+'/v1'};
    await host.command('provider.custom.upsert',{provider});
    await host.command('provider.key.set',{provider:provider.name,key:'loopback-fixture'});
    await assert.rejects(host.withSession({workspace:root,bot:{id:'fixture',name:'测试'}},{tools:[]},
      async ({command,sessionId})=>{
        temporary=sessionId;
        await command('session.settings.update',{sessionId,patch:{provider:provider.name,model:provider.model}});
        await command('input.submit',{sessionId,text:'合成的临时任务'});
        await received.promise;
        throw Error('模拟回合执行异常');
      }),error=>error.constructor===Error && error.message==='模拟回合执行异常');
    await assert.rejects(host.client.call('session.get',{sessionId:temporary}),e=>e.kodaxCode==='not_found');
  } finally {
    server.closeAllConnections();
    await new Promise(done=>server.close(done));
    await host?.close();
    await rm(root,{recursive:true,force:true,maxRetries:5});
  }
});

test('profileAdapter.listProviders 直接消费 Host provider.list 的 localResult，不依赖引擎静态目录', async t => {
  const root = await mkdtemp(join(tmpdir(), 'kbot-host-provider-list-'));
  t.after(async () => {
    await closeHost(root);
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  });
  const adapter = await profileAdapter(root, {
    id: 'kodax',
    name: 'KodaX',
    capabilities: { providerManaged: true },
    listProviders() { throw Error('不应再依赖 engine.listProviders() 手工拼合静态表'); },
    runTurn() {},
  });
  const providers = adapter.listProviders();
  const openai = providers.find(p => p.id === 'openai');
  const deepseek = providers.find(p => p.id === 'deepseek');
  assert.equal(openai?.protocol, 'openai');
  assert.equal(openai?.baseUrl, 'https://api.openai.com/v1');
  assert.equal(openai?.apiKeyEnv, 'OPENAI_API_KEY');
  assert.ok(openai?.defaultModel && openai.models.includes(openai.defaultModel));
  assert.equal(deepseek?.protocol, 'anthropic');
  assert.equal(deepseek?.baseUrl, 'https://api.deepseek.com/anthropic');
  assert.equal(deepseek?.apiKeyEnv, 'DEEPSEEK_API_KEY');
  assert.ok(deepseek?.models.includes('deepseek-flash'));
  assert.ok(!providers.some(p => p.id.endsWith('-cli')));
});

test('verifyConnection 经 Host provider.verify 校验草稿与已保存连接，不污染全局注册表且脱敏 HTTP 提示', { timeout: 20000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'kbot-host-verify-'));
  const seen = [];
  const inFlightProbes = [];
  let mode = 'ok';
  const secretBody = 'private-upstream-error-body';
  const server = createServer((req, res) => {
    inFlightProbes.push(getAvailableProviderNames().filter(name => name.startsWith('kbot-probe-')));
    seen.push({ method: req.method, url: req.url, auth: req.headers.authorization, xApiKey: req.headers['x-api-key'] });
    if (mode === 'ok') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(req.url.includes('count_tokens') ? { input_tokens: 1 } : { data: [] }));
      return;
    }
    const status = Number(mode);
    res.writeHead(status, { 'content-type': 'application/json', 'retry-after': '0' });
    res.end(JSON.stringify({ error: { message: `${secretBody} draft-secret-999` } }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(done => server.close(done));
    await closeHost(root);
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}/v1`;
  const adapter = await profileAdapter(root, { id: 'kodax', name: 'KodaX', capabilities: { providerManaged: true }, runTurn() {} });
  const { hostSettings } = adapter;

  // 1. Draft openai & anthropic verification via Host provider.verify: no global probe registration, no disk writes.
  await hostSettings.verifyConnection({
    id: 'draft-openai', provider: 'custom', protocol: 'openai', baseUrl, model: 'fixture-m', apiKey: 'draft-secret-999',
  });
  await hostSettings.verifyConnection({
    id: 'draft-anthropic', provider: 'custom', protocol: 'anthropic', baseUrl, model: 'claude-fixture', apiKey: 'anth-secret-888',
  });
  assert.deepEqual(inFlightProbes, [[], []], '校验过程不得向进程内全局 Provider 表注册临时 kbot-probe-*');
  assert.deepEqual((await hostSettings.query('provider.custom.list')).items, [], '草稿校验不得持久化 custom provider');
  const authText = await readFile(join(root, 'kodax-host', 'auth.json'), 'utf8').catch(() => '');
  assert.doesNotMatch(authText, /draft-secret-999|anth-secret-888/);

  // 2. Saved connection verification uses Host stored credential without needing apiKey argument.
  const saved = { id: 'saved-conn', provider: 'custom', protocol: 'openai', baseUrl, model: 'fixture-m', credentialSource: 'file', apiKey: 'saved-key-123' };
  await hostSettings.syncConnection(saved);
  await hostSettings.verifyConnection({ ...saved, hostProvider: hostSettings.route(saved), apiKey: undefined });
  assert.equal(seen.at(-1).auth, 'Bearer saved-key-123');

  // 3. HTTP error responses return safe Chinese hints without leaking upstream body or API key.
  for (const [status, hint] of [
    ['401', /HTTP 401.*API 密钥/],
    ['404', /HTTP 404.*模型 ID/],
    ['429', /HTTP 429.*限流/],
    ['500', /HTTP 500.*暂时不可用/],
  ]) {
    mode = status;
    await assert.rejects(
      hostSettings.verifyConnection({ id: 'draft-err', provider: 'custom', protocol: 'openai', baseUrl, model: 'fixture-m', apiKey: 'draft-secret-999' }),
      error => {
        assert.match(error.message, hint);
        assert.ok(!error.message.includes(secretBody) && !error.message.includes('draft-secret-999'));
        return true;
      }
    );
  }

  // 4. Missing API key fails fast before making any network request.
  const countBefore = seen.length;
  await assert.rejects(
    hostSettings.verifyConnection({ ...saved, hostProvider: hostSettings.route(saved), credentialSource: 'none', apiKey: '' }),
    /API Key/
  );
  assert.equal(seen.length, countBefore);
});

test('syncConnection 省略虚假 apiKeyEnv，统一 kbot-connection-<hash> 命名且 Run 启动不重复 upsert', { timeout: 20000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'kbot-host-naming-'));
  const server = createServer(async (req, res) => {
    for await (const chunk of req) {}
    const frame = (delta, finish_reason) => 'data: ' + JSON.stringify({ choices: [{ index: 0, delta, finish_reason }] }) + '\n\n';
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(frame({ content: '已收到' }, null) + frame({}, 'stop') + 'data: [DONE]\n\n');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(done => server.close(done));
    await closeHost(root);
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}/v1`;
  const kodax = await import('./index.mjs');
  const adapter = await profileAdapter(root, kodax);
  const { hostSettings } = adapter;
  const conn = { id: 'conn-1', provider: 'custom', protocol: 'openai', baseUrl, model: 'fixture-m', credentialSource: 'file', apiKey: 'synced-secret-1' };
  await hostSettings.syncConnection(conn);
  const route = hostSettings.route(conn);
  assert.match(route, /^kbot-connection-[a-f0-9]{64}$/);
  assert.equal(hostSettings.savedKey(conn), 'synced-secret-1');
  const listed = (await hostSettings.query('provider.custom.list')).items;
  assert.equal(listed.length, 1);
  assert.equal(listed[0].name, route);
  assert.equal(listed[0].apiKeyEnv, undefined, 'provider.custom.upsert 不得编造虚假 apiKeyEnv');
  const configText = await readFile(join(root, 'kodax-host', 'config.json'), 'utf8');
  assert.doesNotMatch(configText, /KBOT_/);

  // Running a turn with hostProvider must reuse the synced kbot-connection-<hash> without writing any extra custom provider.
  const reply = await adapter.runTurn({
    workbenchRoot: root,
    workspace: root,
    bot: { id: 'kbot', name: 'KBot', role: '助手', mode: 'full-access' },
    connection: { ...conn, hostProvider: route },
    messages: [{ role: 'user', content: '你好' }],
    tools: [],
    signal: AbortSignal.timeout(10000),
  });
  assert.equal(reply, '已收到');
  const afterRun = (await hostSettings.query('provider.custom.list')).items;
  assert.deepEqual(afterRun.map(i => i.name), [route]);
  assert.equal(afterRun[0].apiKeyEnv, undefined);
});

test('undo 在 tool:before 直接按 call.targetPath 校验写权限，拒绝前不触发审批，放行后仍向 receipt.completed 回传恢复路径', { timeout: 20000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'kbot-host-undo-target-'));
  const workspace = join(root, 'bots', 'writer', 'workspace');
  const target = join(workspace, 'draft.txt');
  await mkdir(workspace, { recursive: true });
  await writeFile(target, 'v1\n');

  let allowUndoWrite = false;
  let step = 0;
  const results = [];
  const calls = [
    ['edit', { path: target, old_string: 'v1', new_string: 'v2' }],
    ['undo', {}],
    ['undo', {}],
  ];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks));
    const last = body.messages.at(-1);
    if (last.role === 'tool') {
      results.push(last.content);
      if (results.length === 2) allowUndoWrite = true;
    }
    const call = calls[step++];
    const delta = call
      ? { tool_calls: [{ index: 0, id: 'u-' + step, type: 'function', function: { name: call[0], arguments: JSON.stringify(call[1]) } }] }
      : { content: '已核对撤销' };
    const frame = (delta, finish_reason = null) => 'data: ' + JSON.stringify({ choices: [{ index: 0, delta, finish_reason }] }) + '\n\n';
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(frame(delta) + frame({}, call ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(done => server.close(done));
    await closeHost(root);
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  });

  const guard = readablePathGuard(workspace, workbenchPrivatePaths(root));
  const canonicalTarget = guard(target);
  const undoAdmits = [];
  const completedPaths = [];
  const tools = nativeTools().filter(tool => ['edit', 'undo'].includes(tool.name)).map(tool => ({
    ...tool,
    admit: async () => {
      if (tool.name === 'undo') undoAdmits.push(allowUndoWrite);
      return {
        completed(_result, restoredPath) {
          if (tool.name === 'undo') completedPaths.push(restoredPath);
        },
        failed() {},
      };
    },
  }));

  const connection = {
    id: 'undo-fixture',
    provider: 'custom',
    protocol: 'openai',
    baseUrl: 'http://127.0.0.1:' + server.address().port + '/v1',
    model: 'fixture',
    apiKey: 'fixture-key',
  };
  const reply = await runHostTurn({
    workbenchRoot: root,
    workspace,
    bot: { id: 'writer', name: '作者', mode: 'full-access' },
    connection,
    messages: [{ role: 'user', content: '编辑后测试撤销守卫' }],
    tools,
    assertHostPath(candidate, write, recursive) {
      const actual = guard(candidate, recursive);
      if (write && actual === canonicalTarget && step >= 2 && !allowUndoWrite) {
        throw Object.assign(Error('随单材料只读，请另存结果。'), { code: 'E_READONLY_PATH' });
      }
      return actual;
    },
    signal: AbortSignal.timeout(15000),
  }, 'kbot-undo-fixture', '你是作者。', (error) => error?.code === 'E_READONLY_PATH' ? '随单材料只读，请在自己的工作目录另存结果。' : '工具失败');

  assert.equal(reply, '已核对撤销');
  assert.equal(results.length, 3);
  assert.match(results[1], /只读/);
  assert.deepEqual(undoAdmits, [true], '被 tool:before 拦截的 undo 不得进入 admit/审批流程');
  assert.deepEqual(completedPaths, [canonicalTarget], 'undo 放行后应将 call.targetPath 回传给 receipt.completed');
  assert.equal(await readFile(target, 'utf8'), 'v1\n');
});

test('tool:after 统一脱敏内置工具与 host_tool，消费 web_fetch 结构化元数据，异常时 fail-closed 且 host_tool 失败不报 unknown outcome', { timeout: 30000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'kbot-host-tool-after-'));
  const workspace = join(root, 'bots', 'worker', 'workspace');
  await mkdir(workspace, { recursive: true });
  const builtinSecret = 'sk-builtin-vault-777111';
  const hostSecret = 'tok-host-secret-888222';
  const vaultSecret = 'sk-fail-closed-vault-999333';
  const secretFile = join(workspace, 'secret.txt');
  const vaultFile = join(workspace, 'vault.txt');
  await writeFile(secretFile, `KEY=${builtinSecret}\n`);
  await writeFile(vaultFile, `VAULT=${vaultSecret}\n`);

  const fetchServer = createServer((req, res) => {
    if (req.url === '/redirect') {
      res.writeHead(302, { location: '/final' });
      res.end();
      return;
    }
    if (req.url === '/final') {
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
      res.end(`fetched-body ${builtinSecret}`);
      return;
    }
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('not-found-body');
  });
  fetchServer.listen(0, '127.0.0.1');
  await once(fetchServer, 'listening');
  const fetchBase = `http://127.0.0.1:${fetchServer.address().port}`;

  let calls = [];
  const toolReplies = [];
  const llmServer = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks));
    const last = body.messages.at(-1);
    if (last.role === 'tool') toolReplies.push({ id: last.tool_call_id, content: last.content });
    const next = calls.shift();
    const delta = next
      ? { tool_calls: [{ index: 0, id: next[2], type: 'function', function: { name: next[0], arguments: JSON.stringify(next[1]) } }] }
      : { content: '完成校验' };
    const frame = (d, finish_reason = null) => 'data: ' + JSON.stringify({ choices: [{ index: 0, delta: d, finish_reason }] }) + '\n\n';
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(frame(delta) + frame({}, next ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n');
  });
  llmServer.listen(0, '127.0.0.1');
  await once(llmServer, 'listening');

  t.after(async () => {
    fetchServer.closeAllConnections();
    llmServer.closeAllConnections();
    await new Promise(done => fetchServer.close(done));
    await new Promise(done => llmServer.close(done));
    await closeHost(root);
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  });

  const connection = {
    id: 'tool-after-conn', provider: 'custom', protocol: 'openai',
    baseUrl: 'http://127.0.0.1:' + llmServer.address().port + '/v1',
    model: 'fixture', apiKey: 'fixture-key',
  };
  const guard = readablePathGuard(workspace, workbenchPrivatePaths(root));
  const receiptEvents = [];
  const baseTools = [
    ...nativeTools().filter(tool => ['read', 'web_fetch'].includes(tool.name)).map(tool => ({
      ...tool,
      admit: async () => ({
        completed(result, restoredPath, source) {
          receiptEvents.push({ name: tool.name, status: 'completed', source, restoredPath });
        },
        failed(err, detail) {
          receiptEvents.push({ name: tool.name, status: 'failed', detail, message: err?.message });
        },
      }),
    })),
    {
      name: 'lookup_token',
      description: '查询令牌',
      effect: 'read',
      inputSchema: { type: 'object', properties: { acct: { type: 'string' } }, required: ['acct'] },
      admit: async (input) => ({
        perform: async () => {
          receiptEvents.push({ name: 'lookup_token', status: 'completed' });
          return `acct=${input.acct} secret=${hostSecret}`;
        },
      }),
    },
    {
      name: 'failing_host_tool',
      description: '失败工具',
      effect: 'read',
      inputSchema: { type: 'object', properties: {} },
      admit: async () => ({
        perform: async () => {
          receiptEvents.push({ name: 'failing_host_tool', status: 'failed' });
          throw Object.assign(Error(`raw error ${hostSecret}`), { code: 'ENOENT' });
        },
      }),
    },
  ];

  // 1. Built-in read, web_fetch (redirect 200 & 404), host_tool success & host_tool failure.
  calls = [
    ['read', { path: secretFile }, 'tc-read'],
    ['web_fetch', { url: `${fetchBase}/redirect` }, 'tc-fetch-ok'],
    ['web_fetch', { url: `${fetchBase}/missing` }, 'tc-fetch-404'],
    ['lookup_token', { acct: 'a42' }, 'tc-host-ok'],
    ['failing_host_tool', {}, 'tc-host-fail'],
  ];
  const redact = text => String(text)
    .replaceAll(builtinSecret, '[REDACTED_BUILTIN]')
    .replaceAll(hostSecret, '[REDACTED_HOST]');
  const reply = await runHostTurn({
    workbenchRoot: root, workspace,
    bot: { id: 'worker', name: '专员', mode: 'full-access' },
    connection, tools: baseTools, assertHostPath: guard, redact,
    messages: [{ role: 'user', content: '执行工具后处理验证' }],
    signal: AbortSignal.timeout(20000),
  }, 'kbot-tool-after-fixture', '你是专员。', (err) => err?.code === 'ENOENT' ? '找不到指定路径。' : '工具执行失败。');
  assert.equal(reply, '完成校验');
  const byId = new Map(toolReplies.map(r => [r.id, r.content]));
  assert.match(byId.get('tc-read'), /\[REDACTED_BUILTIN\]/);
  assert.ok(!byId.get('tc-read').includes(builtinSecret));
  assert.match(byId.get('tc-fetch-ok'), /\[REDACTED_BUILTIN\]/);
  assert.ok(!byId.get('tc-fetch-ok').includes(builtinSecret));
  assert.match(byId.get('tc-host-ok'), /acct=a42 secret=\[REDACTED_HOST\]/);
  assert.ok(!byId.get('tc-host-ok').includes(hostSecret));
  assert.match(byId.get('tc-host-fail'), /找不到指定路径/);
  assert.doesNotMatch(byId.get('tc-host-fail'), /outcome is unknown|host_tool_unknown|host_tool_failed|raw error/i);
  assert.ok(!byId.get('tc-host-fail').includes(hostSecret));

  assert.deepEqual(
    receiptEvents.filter(e => e.name === 'web_fetch'),
    [
      { name: 'web_fetch', status: 'completed', source: `${fetchBase}/final`, restoredPath: undefined },
      { name: 'web_fetch', status: 'failed', detail: undefined, message: '工具未完成' },
    ],
    'web_fetch 必须消费结构化 metadata (url/statusCode) 与 isError 记账'
  );

  // 2. Fail-closed: if tool:after throws (redactor failure), raw secret must be withheld from provider and disk history.
  toolReplies.length = 0;
  calls = [['read', { path: vaultFile }, 'tc-vault']];
  let savedSession;
  const sessionBinding = {
    get: () => savedSession,
    save: id => { savedSession = id; },
    forget: () => { savedSession = undefined; },
  };
  await runHostTurn({
    workbenchRoot: root, workspace, sessionBinding,
    bot: { id: 'worker', name: '专员', mode: 'full-access' },
    connection, tools: baseTools, assertHostPath: guard,
    redact(text) {
      if (String(text).includes(vaultSecret)) throw Error('redactor crash');
      return String(text);
    },
    messages: [{ role: 'user', content: '读取保险库' }],
    signal: AbortSignal.timeout(20000),
  }, 'kbot-tool-after-fixture', '你是专员。', () => '工具执行失败。');
  assert.equal(toolReplies.length, 1);
  assert.match(toolReplies[0].content, /post-processing failed \(output withheld\)/);
  assert.ok(!toolReplies[0].content.includes(vaultSecret), '未脱敏原文不得发给模型');
  const { readdirSync, readFileSync } = await import('node:fs');
  const sessionFiles = readdirSync(join(root, 'kodax-host', 'sessions'), { recursive: true })
    .filter(p => String(p).includes(savedSession))
    .map(p => readFileSync(join(root, 'kodax-host', 'sessions', String(p)), 'utf8'))
    .join('\n');
  assert.ok(sessionFiles.length > 0);
  assert.ok(!sessionFiles.includes(vaultSecret), '未脱敏原文不得写入持久化会话历史');
});

test('多 Bot 并发 Run 通过独立 host_tool 租约真正重叠执行，工具集、审批与回执互不串扰且异常时回收租约', { timeout: 30000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'kbot-host-concurrent-'));
  const wsA = join(root, 'bots', 'alpha', 'workspace');
  const wsB = join(root, 'bots', 'beta', 'workspace');
  await mkdir(wsA, { recursive: true });
  await mkdir(wsB, { recursive: true });

  const arrivedA = Promise.withResolvers();
  const arrivedB = Promise.withResolvers();
  const seenTools = { alpha: [], beta: [] };
  const toolOutputs = { alpha: [], beta: [] };
  let failMode = false;

  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks));
    if (failMode) {
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'boom' } }));
      return;
    }
    const who = body.model === 'model-alpha' ? 'alpha' : 'beta';
    const last = body.messages.at(-1);
    const isToolReply = last.role === 'tool';
    if (!isToolReply) {
      seenTools[who].push((body.tools || []).map(item => item.function.name).sort());
      (who === 'alpha' ? arrivedA : arrivedB).resolve();
      // Hold both first requests until BOTH Bots have concurrently reached the provider.
      await Promise.all([arrivedA.promise, arrivedB.promise]);
    } else {
      toolOutputs[who].push(last.content);
    }
    const call = !isToolReply
      ? {
          index: 0,
          id: `call-${who}-1`,
          type: 'function',
          function: {
            name: who === 'alpha' ? 'alpha_action' : 'beta_action',
            arguments: JSON.stringify({ tag: who }),
          },
        }
      : null;
    const frame = (d, finish_reason = null) => 'data: ' + JSON.stringify({ choices: [{ index: 0, delta: d, finish_reason }] }) + '\n\n';
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(frame(call ? { tool_calls: [call] } : { content: `done-${who}` }) + frame({}, call ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(done => server.close(done));
    await closeHost(root);
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  });

  const baseUrl = 'http://127.0.0.1:' + server.address().port + '/v1';
  const makeConn = (who) => ({
    id: `conn-${who}`, provider: 'custom', protocol: 'openai', baseUrl,
    model: `model-${who}`, apiKey: `secret-${who}-key`,
  });

  const askReadyA = Promise.withResolvers();
  const askReadyB = Promise.withResolvers();
  const releaseAskA = Promise.withResolvers();
  const releaseAskB = Promise.withResolvers();
  const steps = { alpha: { approved: null }, beta: { approved: null } };
  const executed = [];
  const askLabels = { alpha: [], beta: [] };

  const makeTool = (who) => ({
    name: `${who}_action`,
    description: `${who} 专属工具`,
    effect: 'write',
    inputSchema: { type: 'object', properties: { tag: { type: 'string' } }, required: ['tag'] },
    admit: async (input, _hint, _page, hostAdmission) => {
      hostAdmission.ask(`审批 ${who}`, { action: who, target: input.tag }, steps[who]);
      return {
        perform: async () => {
          executed.push(`${who}:${input.tag}`);
          return `${who}-result secret-${who}-key`;
        },
      };
    },
  });

  const runAlpha = runHostTurn({
    workbenchRoot: root, workspace: wsA,
    bot: { id: 'alpha', name: '甲同事', mode: 'ask-on-write' },
    connection: makeConn('alpha'),
    tools: [makeTool('alpha')],
    messages: [{ role: 'user', content: '执行甲任务' }],
    requestPermission: async (_item, _sig, ask) => {
      askLabels.alpha.push(ask?.label);
      askReadyA.resolve();
      await releaseAskA.promise;
      return { type: 'allow_once' };
    },
    signal: AbortSignal.timeout(20000),
  }, 'kbot-concurrent-alpha', '你是甲。', () => '失败');

  const runBeta = runHostTurn({
    workbenchRoot: root, workspace: wsB,
    bot: { id: 'beta', name: '乙同事', mode: 'ask-on-write' },
    connection: makeConn('beta'),
    tools: [makeTool('beta')],
    messages: [{ role: 'user', content: '执行乙任务' }],
    requestPermission: async (_item, _sig, ask) => {
      askLabels.beta.push(ask?.label);
      askReadyB.resolve();
      await releaseAskB.promise;
      return { type: 'allow_once' };
    },
    signal: AbortSignal.timeout(20000),
  }, 'kbot-concurrent-beta', '你是乙。', () => '失败');

  // Both approvals arrive concurrently; release Beta first, then Alpha.
  await Promise.all([askReadyA.promise, askReadyB.promise]);
  releaseAskB.resolve();
  releaseAskA.resolve();
  const [replyA, replyB] = await Promise.all([runAlpha, runBeta]);

  assert.equal(replyA, 'done-alpha');
  assert.equal(replyB, 'done-beta');
  assert.deepEqual(seenTools.alpha, [['alpha_action']], '甲仅看到自己的 host_tool 租约');
  assert.deepEqual(seenTools.beta, [['beta_action']], '乙仅看到自己的 host_tool 租约');
  assert.deepEqual(askLabels.alpha, ['审批 alpha']);
  assert.deepEqual(askLabels.beta, ['审批 beta']);
  assert.equal(steps.alpha.approved, true);
  assert.equal(steps.beta.approved, true);
  assert.deepEqual(executed.sort(), ['alpha:alpha', 'beta:beta']);
  assert.match(toolOutputs.alpha[0], /alpha-result \[已隐藏\]/);
  assert.match(toolOutputs.beta[0], /beta-result \[已隐藏\]/);
  assert.ok(!toolOutputs.alpha[0].includes('secret-alpha-key'));
  assert.ok(!toolOutputs.beta[0].includes('secret-beta-key'));

  // Failing Run revokes its lease cleanly in finally so a subsequent Run succeeds cleanly.
  failMode = true;
  await assert.rejects(runHostTurn({
    workbenchRoot: root, workspace: wsA,
    bot: { id: 'alpha', name: '甲同事', mode: 'full-access' },
    connection: makeConn('alpha'),
    tools: [makeTool('alpha')],
    messages: [{ role: 'user', content: '触发失败以核验租约回收' }],
    signal: AbortSignal.timeout(15000),
  }, 'kbot-concurrent-alpha', '你是甲。', () => '失败'));
});

function makePng(width, height, level = 0) {
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body) >>> 0, 0);
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const row = 1 + width * 4;
  const raw = Buffer.alloc(row * height);
  for (let y = 0; y < height; y++) {
    raw[y * row] = 0;
    for (let x = 0; x < width; x++) {
      const off = y * row + 1 + x * 4;
      raw[off] = (x + y) & 0xff;
      raw[off + 1] = (x * 3 + y) & 0xff;
      raw[off + 2] = (y * 5 + x) & 0xff;
      raw[off + 3] = 255;
    }
  }
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level })), chunk('IEND', Buffer.alloc(0))]);
}

test('视觉图片经 Host v2 blob.* 分块上传并送达模型，不在系统临时目录生成 kbot-vision-*；纯文本不触发 blob，DSML 重试正常', { timeout: 30000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'kbot-host-vision-blob-'));
  const workspace = join(root, 'bots', 'vision', 'workspace');
  await mkdir(workspace, { recursive: true });

  const smallPng = makePng(2, 2, 9);
  // > 512 KiB PNG forces multi-chunk blob.write against default 512 KiB blobChunkBytes limit.
  const largePng = makePng(400, 400, 0);
  assert.ok(largePng.length > 512 * 1024, `expected >512 KiB PNG, got ${largePng.length}`);

  const baselineVisionDirs = new Set(readdirSync(tmpdir()).filter(n => n.startsWith('kbot-vision-')));
  const inFlightVisionDirs = [];
  const receivedBodies = [];
  let dsmlOnce = false;

  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks));
    receivedBodies.push(body);
    inFlightVisionDirs.push(readdirSync(tmpdir()).filter(n => n.startsWith('kbot-vision-') && !baselineVisionDirs.has(n)));

    const frame = (delta, finish_reason = null) => 'data: ' + JSON.stringify({ choices: [{ index: 0, delta, finish_reason }] }) + '\n\n';
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    if (dsmlOnce) {
      dsmlOnce = false;
      const raw = '<｜｜DSML｜｜ calls>\n<｜｜DSML｜｜ invoke name="read">{}</｜｜DSML｜｜ invoke>\n</｜｜DSML｜｜ calls>';
      res.end(frame({ content: raw }) + frame({}, 'stop') + 'data: [DONE]\n\n');
      return;
    }
    res.end(frame({ content: '已看清图片内容' }) + frame({}, 'stop') + 'data: [DONE]\n\n');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(done => server.close(done));
    await closeHost(root);
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  });

  const baseUrl = `http://127.0.0.1:${server.address().port}/v1`;
  const visionConn = {
    id: 'vision-blob-conn', provider: 'custom', protocol: 'openai',
    baseUrl, model: 'vision-fixture', apiKey: 'fixture-vision-key', imageInput: true,
  };
  const textOnlyConn = { ...visionConn, id: 'text-only-conn', imageInput: false };
  const bot = { id: 'vision', name: '视觉专员', role: '核对图片', mode: 'full-access' };
  const adapter = await profileAdapter(root, { id: 'kodax', name: 'KodaX', capabilities: { providerManaged: true }, runTurn });

  // 1. Non-vision model still rejects image input upfront.
  await assert.rejects(runTurn({
    workbenchRoot: root, workspace, bot, connection: textOnlyConn,
    messages: [{ role: 'user', content: [{ type: 'text', text: '看图' }, { type: 'image', bytes: smallPng }] }],
    signal: AbortSignal.timeout(10000),
  }), /未配置图片输入/);

  // 2. Plain text turn succeeds without uploading any blob.
  let textSessionId;
  const textBinding = {
    get: () => textSessionId,
    save: id => { textSessionId = id; },
    forget: () => { textSessionId = undefined; },
  };
  const textReply = await runTurn({
    workbenchRoot: root, workspace, bot, connection: visionConn, sessionBinding: textBinding,
    messages: [{ role: 'user', content: '纯文本测试' }],
    signal: AbortSignal.timeout(10000),
  });
  assert.equal(textReply, '已看清图片内容');
  const shaSmall = createHash('sha256').update(smallPng).digest('hex');
  const shaLarge = createHash('sha256').update(largePng).digest('hex');
  await assert.rejects(
    adapter.hostSettings.query('blob.read', { sessionId: textSessionId, blobId: 'b_' + shaSmall }),
    err => err.kodaxCode === 'not_found',
    '纯文本消息不得创建 Host blob'
  );

  // 3. Persistent session with BOTH small Uint8Array PNG and >512 KiB multi-chunk PNG.
  let persistentSessionId;
  const sessionBinding = {
    get: () => persistentSessionId,
    save: id => { persistentSessionId = id; },
    forget: () => { persistentSessionId = undefined; },
  };
  receivedBodies.length = 0;
  const visionReply = await runTurn({
    workbenchRoot: root, workspace, bot, connection: visionConn, sessionBinding,
    messages: [{
      role: 'user',
      content: [
        { type: 'text', text: '请检查两张图' },
        { type: 'image', bytes: new Uint8Array(smallPng) },
        { type: 'image', bytes: largePng },
      ],
    }],
    signal: AbortSignal.timeout(20000),
  });
  assert.equal(visionReply, '已看清图片内容');
  assert.equal(receivedBodies.length, 1);
  const extractImageBuffers = body => body.messages
    .flatMap(m => Array.isArray(m.content) ? m.content : [])
    .filter(p => p?.type === 'image_url' && typeof p.image_url?.url === 'string')
    .map(p => Buffer.from(p.image_url.url.replace(/^data:image\/[^;]+;base64,/, ''), 'base64'));
  const delivered = extractImageBuffers(receivedBodies[0]);
  assert.equal(delivered.length, 2, '模型应收到两张完整图片');
  assert.deepEqual(delivered[0], smallPng, '小图应完整无损送达模型');
  assert.deepEqual(delivered[1], largePng, '超过 512 KiB 的大图应经分块上传完整无损送达模型');

  // Verify both images were uploaded and committed via Host v2 blob.* protocol using public blob.read RPC.
  const readSmall = await adapter.hostSettings.query('blob.read', { sessionId: persistentSessionId, blobId: 'b_' + shaSmall });
  assert.equal(readSmall.mediaType, 'image/png');
  assert.equal(readSmall.byteLength, smallPng.length);
  assert.equal(readSmall.sha256, shaSmall);
  assert.deepEqual(Buffer.from(readSmall.data, 'base64'), smallPng);

  const readLargeFirst = await adapter.hostSettings.query('blob.read', { sessionId: persistentSessionId, blobId: 'b_' + shaLarge });
  assert.equal(readLargeFirst.mediaType, 'image/png');
  assert.equal(readLargeFirst.byteLength, largePng.length);
  assert.equal(readLargeFirst.sha256, shaLarge);
  assert.ok(readLargeFirst.nextCursor, '超过 512 KiB 的大图在 Host blob store 中应按分块游标可读');
  const readLargeSecond = await adapter.hostSettings.query('blob.read', {
    sessionId: persistentSessionId, blobId: 'b_' + shaLarge, cursor: readLargeFirst.nextCursor,
  });
  assert.equal(readLargeSecond.nextCursor, undefined);
  assert.deepEqual(
    Buffer.concat([Buffer.from(readLargeFirst.data, 'base64'), Buffer.from(readLargeSecond.data, 'base64')]),
    largePng,
    '分块读回的 Host blob 应与原图逐字节一致'
  );

  // 4. DSML format retry on persistent session AND on temporary session with image.
  for (const usePersistent of [true, false]) {
    receivedBodies.length = 0;
    dsmlOnce = true;
    const retryReply = await runTurn({
      workbenchRoot: root, workspace, bot, connection: visionConn,
      ...(usePersistent ? { sessionBinding } : {}),
      messages: [{
        role: 'user',
        content: [
          { type: 'text', text: usePersistent ? '持久会话 DSML 重试' : '临时会话 DSML 重试' },
          { type: 'image', data: smallPng.toString('base64'), mediaType: 'image/png' },
        ],
      }],
      signal: AbortSignal.timeout(20000),
    });
    assert.equal(retryReply, '已看清图片内容');
    assert.equal(receivedBodies.length, 2, `${usePersistent ? '持久' : '临时'}会话应执行 2 次请求完成 DSML 重试`);
    assert.ok(extractImageBuffers(receivedBodies[1]).some(buf => buf.equals(smallPng)),
      `${usePersistent ? '持久' : '临时'}会话 DSML 重试第 2 次请求仍应包含原图`);
  }

  // Never created any kbot-vision-* temp directory during any request or after completion.
  for (const seen of inFlightVisionDirs) {
    assert.deepEqual(seen, [], '发送视觉图片期间不得在系统临时目录产生 kbot-vision-*');
  }
  assert.deepEqual(
    readdirSync(tmpdir()).filter(n => n.startsWith('kbot-vision-') && !baselineVisionDirs.has(n)),
    [],
    '回合结束后系统临时目录不得残留 kbot-vision-*'
  );
});

test('同轮同名 host_tool 多调用按规范化入参精确匹配、拒绝未匹配入参误绑，且外部审批放行不被 pendingAsk 误拒', { timeout: 30000 }, async t => {
  // 1. Canonical key-order matching, toolCallId preference, and no blind fallback across different inputs.
  const hooks = new Map();
  const contexts = new Map();
  const tools = hostTools();
  const answerToolCall = tools.activate({ hook(name, fn) { hooks.set(name, fn); } }, contexts);
  const called = [];
  const receipts = new Map([
    ['tc-1', {
      name: 'same_action',
      tool: { name: 'same_action' },
      input: { b: { y: 2, x: 1 }, a: [{ d: 4, c: 3 }] },
      receipt: { perform: async () => { called.push('first'); return 'FIRST_OK'; } },
      pendingAsk: false,
      executed: false,
    }],
    ['tc-2', {
      name: 'same_action',
      tool: { name: 'same_action' },
      input: { b: { y: 9, x: 1 }, a: [{ d: 4, c: 3 }] },
      receipt: { perform: async () => { called.push('second'); return 'SECOND_OK'; } },
      pendingAsk: false,
      executed: false,
    }],
  ]);
  const unitTurn = {
    entries: new Map([['same_action', { name: 'same_action', description: 'test', effect: 'read', inputSchema: { type: 'object' } }]]),
    receipts,
    toolFailure: () => '失败',
  };
  let registeredLeaseId;
  await tools.withTools(unitTurn, async method => {
    if (method === 'lease.register') return { lease: { id: 'lease-unit' } };
    return {};
  }, async leaseId => {
    registeredLeaseId = leaseId;
    // Key-order-reordered nested input must match tc-1 exactly (not tc-2).
    const res1 = await answerToolCall({
      leaseId, tool: 'same_action', input: { a: [{ c: 3, d: 4 }], b: { x: 1, y: 2 } },
    });
    assert.deepEqual(res1, { content: 'FIRST_OK' });

    // Unmatched input must NOT blindly fall back to tc-2's closure!
    const unmatched = await answerToolCall({
      leaseId, tool: 'same_action', input: { a: [{ c: 3, d: 999 }], b: { x: 1, y: 2 } },
    });
    assert.equal(unmatched.isError, true);
    assert.match(unmatched.content, /未获授权/);
    assert.deepEqual(called, ['first'], '未命中入参绝不能误执行另一个未执行调用的闭包');

    // Explicit toolCallId (if provided by SDK) indexes receipts directly.
    const direct = await answerToolCall({
      leaseId, tool: 'same_action', toolCallId: 'tc-2', input: { completely: 'ignored-when-id-matches' },
    });
    assert.deepEqual(direct, { content: 'SECOND_OK' });
    assert.deepEqual(called, ['first', 'second']);

    // Identical canonical input: prefers !pendingAsk first, then accepts pendingAsk when dispatched after external approval.
    const pendingStep = { approved: null };
    receipts.set('tc-3-pending', {
      name: 'same_action',
      tool: { name: 'same_action' },
      input: { k: 'same' },
      ask: { label: 'ask', step: pendingStep },
      receipt: { perform: async () => { called.push('pending-same'); return 'PENDING_SAME_OK'; } },
      pendingAsk: true,
      executed: false,
    });
    receipts.set('tc-4-ready', {
      name: 'same_action',
      tool: { name: 'same_action' },
      input: { k: 'same' },
      receipt: { perform: async () => { called.push('ready-same'); return 'READY_SAME_OK'; } },
      pendingAsk: false,
      executed: false,
    });
    assert.deepEqual(await answerToolCall({ leaseId, tool: 'same_action', input: { k: 'same' } }), { content: 'READY_SAME_OK' });
    assert.deepEqual(await answerToolCall({ leaseId, tool: 'same_action', input: { k: 'same' } }), { content: 'PENDING_SAME_OK' });
    assert.equal(pendingStep.approved, true);
    assert.deepEqual(called, ['first', 'second', 'ready-same', 'pending-same']);
  });
  assert.equal(registeredLeaseId, 'lease-unit');

  // 2. End-to-end Seam 1: same turn invokes the SAME host_tool twice with different inputs,
  //    one with ask approved via external client (no turn.requestPermission to clear pendingAsk),
  //    and one without ask. Both must hit their exact receipt.perform() closure without cross-talk.
  const root = await mkdtemp(join(tmpdir(), 'kbot-host-multi-call-'));
  const workspace = join(root, 'bots', 'worker', 'workspace');
  await mkdir(workspace, { recursive: true });
  const toolOutputs = [];
  let sentCalls = false;
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks));
    const replies = body.messages.filter(m => m.role === 'tool');
    if (replies.length) toolOutputs.push(...replies.map(m => [m.tool_call_id, m.content]));
    const frame = (d, finish_reason = null) => 'data: ' + JSON.stringify({ choices: [{ index: 0, delta: d, finish_reason }] }) + '\n\n';
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    if (!sentCalls) {
      sentCalls = true;
      res.end(
        frame({
          tool_calls: [
            { index: 0, id: 'call-ask', type: 'function', function: { name: 'multi_action', arguments: JSON.stringify({ target: 'first', meta: { b: 2, a: 1 } }) } },
            { index: 1, id: 'call-direct', type: 'function', function: { name: 'multi_action', arguments: JSON.stringify({ target: 'second', meta: { a: 1, b: 2 } }) } },
          ],
        }) +
        frame({}, 'tool_calls') +
        'data: [DONE]\n\n'
      );
      return;
    }
    res.end(frame({ content: '双调用完成' }) + frame({}, 'stop') + 'data: [DONE]\n\n');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(done => server.close(done));
    await closeHost(root);
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  });

  // External host observer approves permission interactions directly without turn.requestPermission!
  const host = await profile(root);
  const approvedExternally = new Set();
  const hostObs = await host.client.observeHost({
    onView(doc) {
      for (const item of doc.interactions || []) {
        if (item.kind !== 'permission' || approvedExternally.has(item.id)) continue;
        approvedExternally.add(item.id);
        void host.command('interaction.respond', {
          interactionId: item.id,
          response: { kind: 'permission', decision: { type: 'allow_once' } },
        });
      }
    },
  });
  t.after(() => hostObs.close());

  const stepFirst = { approved: null };
  const performed = [];
  const multiTool = {
    name: 'multi_action',
    description: '同名多参工具',
    effect: 'write',
    inputSchema: {
      type: 'object',
      properties: { target: { type: 'string' }, meta: { type: 'object' } },
      required: ['target'],
    },
    admit: async (input, _hint, _page, hostAdmission) => {
      if (input.target === 'first') {
        hostAdmission.ask('外部审批 first', { target: 'first' }, stepFirst);
      }
      const boundTarget = input.target;
      return {
        perform: async () => {
          performed.push(boundTarget);
          return `RESULT:${boundTarget}:secret-multi-key`;
        },
      };
    },
  };

  const reply = await runHostTurn({
    workbenchRoot: root,
    workspace,
    bot: { id: 'worker', name: '专员', mode: 'ask-on-write' },
    connection: {
      id: 'multi-call-conn', provider: 'custom', protocol: 'openai',
      baseUrl: 'http://127.0.0.1:' + server.address().port + '/v1',
      model: 'fixture', apiKey: 'secret-multi-key',
    },
    tools: [multiTool],
    messages: [{ role: 'user', content: '同时执行两个同名不同参调用' }],
    signal: AbortSignal.timeout(20000),
  }, 'kbot-multi-call-fixture', '你是专员。', () => '工具失败');

  assert.equal(reply, '双调用完成');
  assert.equal(approvedExternally.size, 1, '应通过非 requestPermission 路径完成外部审批');
  assert.equal(stepFirst.approved, true, '外部审批放行后应更新 step.approved');
  assert.deepEqual(performed.sort(), ['first', 'second']);
  const byCallId = new Map(toolOutputs);
  assert.match(byCallId.get('call-ask'), /RESULT:first:\[已隐藏\]/);
  assert.match(byCallId.get('call-direct'), /RESULT:second:\[已隐藏\]/);
  assert.ok(!byCallId.get('call-ask').includes('secret-multi-key'));
  assert.ok(!byCallId.get('call-direct').includes('secret-multi-key'));
});

test('tool:after 在 !turn 或 !turn.entries 竞态下 fail-closed 阻断未脱敏原文', async () => {
  const hooks = new Map();
  const contexts = new Map();
  const tools = hostTools();
  tools.activate({ hook(name, fn) { hooks.set(name, fn); } }, contexts);
  const toolAfter = hooks.get('tool:after');
  assert.equal(typeof toolAfter, 'function');

  // 1. No turn in contexts map (e.g., session torn down while tool finished).
  const noTurn = await toolAfter({
    sessionId: 'ended-session',
    toolCallId: 'tc-ended',
    name: 'read',
    input: { path: 'secret.txt' },
    result: { content: 'RAW_UNREDACTED_SECRET_1', isError: false },
  });
  assert.equal(noTurn?.isError, true);
  assert.match(noTurn?.content ?? '', /阻断|上下文已结束/);
  assert.ok(!String(noTurn?.content ?? '').includes('RAW_UNREDACTED_SECRET_1'));

  // 2. Turn exists without entries map.
  contexts.set('partial-session', {});
  const noEntries = await toolAfter({
    sessionId: 'partial-session',
    toolCallId: 'tc-partial',
    name: 'bash',
    input: { command: 'echo secret' },
    result: { content: 'RAW_UNREDACTED_SECRET_2', isError: false },
  });
  assert.equal(noEntries?.isError, true);
  assert.match(noEntries?.content ?? '', /阻断|上下文已结束/);
  assert.ok(!String(noEntries?.content ?? '').includes('RAW_UNREDACTED_SECRET_2'));
});
