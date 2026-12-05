import assert from 'node:assert/strict';
import { link, mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { openStore } from '../../core/store.mjs';
import { readablePathGuard, workspacePathGuard, workbenchPrivatePaths } from '../../core/path-policy.mjs';
import { getAvailableProviderNames } from '@kodax-ai/kodax/llm';
import { openWorkbenchHost } from './host.mjs';
import { profileAdapter } from './host-settings.mjs';
import { closeHost, runHostTurn } from './host-turn.mjs';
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

  const logs = shellOutput(runOutputDir, runOutputDir, s => s);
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
