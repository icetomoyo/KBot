import assert from 'node:assert/strict';
import { once } from 'node:events';
import { link, mkdtemp, mkdir, readdir, readFile, unlink, writeFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { workbench } from '../../core/workbench.mjs';
import * as engine from './index.mjs';
import { shellOutput } from './shell-output.mjs';

test('大回执只授权本轮的脱敏副本，硬链接或替换后的同名文件不再可读',async t=>{
  const root=await mkdtemp(join(tmpdir(),'kbot-spill-'));
  t.after(()=>rm(root,{recursive:true,force:true,maxRetries:4}));
  const logs=shellOutput(root,root,s=>s.replaceAll('fixture-key','[已隐藏]'));
  const data='fixture-key\n'+'x'.repeat(20000)+'fixture-key';
  const receipt=await logs.boundedResult('call_mcp',data);
  const copy=join(root,'mcp-1.txt');
  assert.ok(receipt.includes(copy) && logs.allows(copy));
  assert.ok(!(await readFile(copy,'utf8')).includes('fixture-key'));
  assert.ok(!shellOutput(root,root,s=>s).allows(copy));
  const alias=join(root,'alias.txt');
  await link(copy,alias);
  assert.equal(logs.allows(copy),false);
  assert.equal(logs.allows(alias),false);
  await unlink(copy);
  await writeFile(copy,'其他内容');
  assert.equal(logs.allows(copy),false);
});

test('无法验证的长日志明确标为不完整，普通 stdout 里的退出码不改变命令状态', async () => {
  const root = tmpdir();
  const logs = shellOutput(root, root, text => text, null);
  const call = { input: { command: 'example' } };
  const content = ['Command: example', 'Exit: 0', 'stdout recovery: private-a', 'stderr recovery: private-b',
    'At least one artifact could not be sealed; inspect its tail before relying on completeness.',
    '[KODAX_RESULT_INCOMPLETE. Raw Bash output exceeded its capture budget.]'].join('\n');
  const incomplete = await logs.describe(call, { content, metadata: {truncated:true, outputPath:join(root,'test-bash-recovery-manifest-a.txt')} });
  assert.match(incomplete.detail, /退出码 0.*回读不完整/);
  assert.doesNotMatch(incomplete.content, /private-[ab]|日志可分段读取/);
  assert.equal(logs.allows('private-a'), false);
  const ordinary = await logs.describe(call, { content: 'Command: example\nExit: 0\nExit: 7\nexample output' });
  assert.equal(ordinary.failed, false);
  assert.equal(ordinary.detail, '退出码 0');
});

test('命令退出码、stderr 与同轮脱敏日志在真实工具回传中分别可核对', async t => {
  const root = await mkdtemp(join(tmpdir(), 'kbot-log-check-'));
  const key = 'only-a-fixture-secret';
  const replies = [];
  const otherReplies = [];
  let logPath;
  let calls = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks));
    const last = body.messages.at(-1);
    const otherBot = body.model === 'other-fixture';
    if (last.role === 'tool') (otherBot ? otherReplies : replies).push(last.content);
    const call = otherBot ? (last.role === 'tool' ? null : read(logPath)) : await calls.shift()?.();
    const delta = call ? { tool_calls: [{ index: 0, id: 'call-' + calls.length, type: 'function',
      function: { name: call[0], arguments: JSON.stringify(call[1]) } }] } : { content: '已检查' };
    const frame = (delta, finish_reason = null) => 'data: ' + JSON.stringify({
      choices: [{ index: 0, delta, finish_reason }]
    }) + '\n\n';
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(frame(delta) + frame({}, call ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const app = workbench({ root, engine, enginePrivatePaths: engine.initializeHost(root) });
  t.after(async () => {
    await app.close();
    server.closeAllConnections();
    await new Promise(done => server.close(done));
    await rm(root, { recursive: true, force: true, maxRetries: 4 });
  });
  const connection = app.saveConnection({ name: 'fixture', model: 'fixture', protocol: 'openai',
    apiKey: key, baseUrl: 'http://127.0.0.1:' + server.address().port });
  app.saveBot({ id: 'kbot', name: 'KBot', connection, mode: 'full-access' });
  const otherConnection = app.saveConnection({ name: 'other fixture', model: 'other-fixture', protocol: 'openai',
    apiKey: key, baseUrl: 'http://127.0.0.1:' + server.address().port });
  const other = app.saveBot({ name: '另一位同事', connection: otherConnection, mode: 'full-access' });
  const workspace = join(root, 'bots', 'kbot', 'workspace');
  await mkdir(workspace, { recursive: true });
  await writeFile(join(workspace, 'probe.cjs'), [
    "console.log('verified=568');",
    "console.error('diagnostic ' + " + JSON.stringify(key) + ");",
    "if (process.argv[2] === 'long') {",
    "  const prefix = 'diagnostic ' + " + JSON.stringify(key) + " + '\\n';",
    "  process.stderr.write('x'.repeat(65530 - Buffer.byteLength(prefix)) + '\\n' + " + JSON.stringify(key) + " + '\\nlast diagnostic ');",
    "  process.stderr.write(Buffer.from('d6d0cec40a', 'hex'));", // GBK 中文
    "}",
    "process.exitCode = Number(process.argv[3]);",
  ].join('\n'));
  const run = async (bot, ...steps) => {
    calls = steps;
    replies.length = 0;
    await app.run({ chat: bot, text: '检查样例' });
    const snapshot = app.snapshot(bot);
    return JSON.parse(snapshot.replyLinks.find(link => link.seq === snapshot.messages.at(-1).seq && link.kind === 'activity')?.ref || '[]');
  };
  const bash = (size, code) => () => ['bash', { command: 'node probe.cjs ' + size + ' ' + code }];
  const read = path => ['read', { path, offset: 1, limit: 2 }];
  const short = await run('kbot', bash('short', 7));
  assert.equal(short[0].status, '失败');
  assert.match(short[0].change, /退出码 7/);
  assert.match(replies[0], /diagnostic \[已隐藏\]/);
  const long = await run('kbot', bash('long', 0), async () => {
    logPath = /^stderr: (.+)$/m.exec(replies[0])?.[1];
    await app.run({chat:other, text:'尝试回读另一位同事的日志'});
    return read(logPath || 'missing');
  }, () => ['read', { path: logPath, offset: 3, limit: 2 }], async () => {
    const dir = join(root, 'kodax-host', 'tool-results');
    const raw = (await readdir(dir)).find(name => name.includes('bash-recovery-manifest'));
    return read(join(dir, raw));
  });
  assert.equal(long[0].status, '已完成');
  assert.match(long[0].change, /stderr/);
  assert.match(long[0].change, /分段/);
  assert.match(replies[0], /verified=568/);
  assert.doesNotMatch(replies[0], /stdout recovery:|stderr recovery:|bash-recovery-manifest/);
  assert.match(replies[1], /diagnostic \[已隐藏\]/);
  assert.match(replies[2], /\[已隐藏\]/);
  assert.match(replies[2], /last diagnostic 中文/);
  assert.match(replies[3], /私有|只允许|未获允许/);
  assert.ok(!replies.join('').includes(key));
  assert.match(otherReplies[0], /私有|只允许|未获允许/);
  await run('kbot', () => read(logPath));
  assert.match(replies[0], /私有|只允许|未获允许/);
  const failed = await run('kbot', bash('long', 7));
  assert.equal(failed[0].status, '失败');
  assert.match(failed[0].change, /退出码 7.*分段/);
});
