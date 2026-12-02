import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { workbench } from '../core/workbench.mjs';
import { engineRegistry } from '../engines/registry.mjs';
import * as kodax from '../engines/kodax/index.mjs';

async function profile(t) {
  const root = await mkdtemp(join(tmpdir(), 'kbot-engine-test-'));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));
  return root;
}

test('registered colleagues route private, delegated, group and scheduled turns without sharing a connection', async t => {
  const root = await profile(t);
  const calls = [], resets = [];
  const cli = {
    id: 'fixture-cli', name: 'CLI', capabilities: { providerManaged: false, supportsImages: false, reasoningEfforts: ['high'] },
    runTurn: async turn => {
      assert.equal(turn.connection, undefined);
      if(turn.lightweight) return '{"members":[],"discussion":false}';
      calls.push([turn.bot.id, turn.bot.effort, turn.sessionKey]);
      return 'CLI 完成';
    },
    resetSession: async key => { resets.push(key); },
  };
  let helper;
  const api = { ...kodax, runTurn: async turn => {
    assert.equal(turn.connection.apiKey, 'fixture-key');
    return turn.tools.find(x => x.name === 'delegate_to_bot').execute({ botId: helper, goal: '协助' });
  } };
  const engines = engineRegistry([api, cli]);
  assert.throws(() => engines.get('absent'), /未注册/);
  let app = workbench({ root, engines });
  helper = app.saveBot({ name: 'CLI 同事', mode: 'full-access', engine: cli.id, effort: 'high' });
  await app.run({ chat: helper, text: '直接处理' });
  const connection = app.saveConnection({ name: 'API', protocol: 'openai', baseUrl: 'http://localhost', model: 'fake', apiKey: 'fixture-key', reasoning: true });
  assert.throws(() => app.saveBot({ name: '错配', mode: 'full-access', engine: cli.id, connection }), /不属于/);
  await app.run({ chat: 'kbot', text: '委托 CLI' });
  const group = app.createGroup({ title: '群', members: [helper] });
  await app.run({ chat: group, actor: helper, text: '群内接手' });
  const duty = await app.createDuty({ bot: helper, chat: helper, kind: 'timer', seconds: 300, goal: '检查' });
  await app.runDuty(duty);
  await app.clearChat(group);
  await app.archiveBot(helper);
  assert.deepEqual(resets, [{ chatId: group }, { botId: helper }]);
  assert.deepEqual(calls.map(c => c[2]), [helper, 'kbot', group, helper].map(chatId => ({ chatId, botId: helper })));
  app.restoreBot(helper);
  app.removeConnection(connection);
  app.close();
  app = workbench({ root, engines });
  assert.equal(app.snapshot().bots.find(b => b.id === helper).effort, 'high');
  assert.deepEqual(calls.map(c => c[1]), Array(4).fill('high'));
  app.close();
  const db = new DatabaseSync(join(root, 'workbench.sqlite'));
  try { assert.equal(db.prepare('SELECT 1 FROM settings WHERE k=?').get('reasoning:' + connection), undefined); }
  finally { db.close(); }
});

test('切换引擎会撤销旧写入审批，并等待原引擎清除绑定', async t => {
  const root = await profile(t);
  const card = Promise.withResolvers(), reset = Promise.withResolvers(), resets = [];
  const cli = {id:'cli',name:'CLI',capabilities:{providerManaged:false},
    runTurn: turn => turn.tools.find(tool=>tool.name==='memory').execute({action:'save',topic:'临时',content:'未批准'}),
    resetSession(key) { resets.push(key); return reset.promise; }};
  const app = workbench({root,engines:engineRegistry([kodax,cli]),emit(e) {
    if (e.type==='approval_needed') card.resolve(e);
  }});
  try {
    const profileData = {name:'同事',engine:'cli',mode:'ask-on-write'};
    const id = app.saveBot(profileData);
    const stopped = assert.rejects(app.run({chat:id,text:'保存记忆'}));
    await card.promise;
    const switched = app.saveBot({...profileData,id,engine:'kodax'});
    assert.equal(app.snapshot(id).pending.length,0);
    assert.deepEqual(resets,[{botId:id}]);
    assert.throws(()=>app.saveBot({...profileData,id}),/正在切换/);
    reset.resolve();
    assert.equal(await switched,id);
    await stopped;
    assert.deepEqual(app.listMemories(id),[]);
    assert.equal(app.snapshot().bots.find(b=>b.id===id).engine,'kodax');
  } finally { app.close(); }
});

test('SDK read classification and structured judge share one policy gate, consecutive denials ask the user', async t => {
  const root = await profile(t);
  const replies = [], decisions = [], judged = [];
  const verdicts = ['```json\n{"decision":"allow","reason":"目标内"}\n```', 'not json', ...Array(3).fill('{"decision":"deny","reason":"范围外"}')];
  const engine = { ...kodax, nativeTools: () => [{ name: 'bash', kind: 'run_command', effect: 'exec', native: true, execute: () => '已执行' }],
    runTurn: async turn => {
      if (turn.lightweight) { judged.push(turn); return verdicts.shift(); }
      const bash = turn.tools.find(x => x.name === 'bash');
      for (const command of ['git status', 'ls', 'dir', 'cat auth.json', 'echo value > note', 'rm note', 'run one', 'run one', 'run one', 'run two'])
        replies.push(await bash.execute({ command }));
      return 'done';
    },
  };
  const app = workbench({ root, engines: engineRegistry([engine]), emit(e) {
    if (e.type === 'approval_needed') {
      decisions.push(app.snapshot().pending[0].detail.target);
      queueMicrotask(() => app.decide({ id: e.id, chat: e.chat, allow: true }));
    }
  } });
  try {
    const c = app.saveConnection({ name: 'API', protocol: 'openai', baseUrl: 'http://localhost', model: 'test', apiKey: 'fixture' });
    app.saveBot({ id: 'kbot', name: 'KBot', mode: 'auto[llm]', connection: c });
    await app.run({ chat: 'kbot', text: '测试' });
    assert.equal(judged.length, 5);
    assert.deepEqual(decisions, ['rm note', 'run one', 'run two']);
    assert.deepEqual(replies.map(r => r === '已执行'), [true,true,true,false,true,true,false,false,true,true]);
  } finally { app.close(); }
});

test('rc.7 native multi-edit, anchor, undo and todos pass the Host gate and report actual file effects', async t => {
  const root = await profile(t);
  const path = join(root, 'notes.txt');
  const calls = [
    ['edit', { path, edits: [{ old_string: 'one', new_string: 'two' }] }],
    ['insert_after_anchor', { path, anchor: 'two', content: 'three' }],
    ['undo', {}],
    ['todo_create', { subject: 'check notes' }],
    ['todo_list', {}],
    ['todo_list', { id: '' }],
    ['todo_update', { id: '', status: 'completed' }],
    ['edit', { path: join(root, 'auth.json'), edits: [] }],
  ];
  await writeFile(path, 'one\n');
  let i = 0;
  const responses = [], wire = [], offered = new Set(), fileStates = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks));
    for (const tool of body.tools) offered.add(tool.function.name);
    wire.push(body.reasoning_effort);
    const previous = body.messages.at(-1);
    if (previous.role === 'tool') {
      responses.push(previous.content);
      fileStates.push(await readFile(path, 'utf8'));
      if (i === 4) {
        const id = previous.content.match(/"id"\s*:\s*"([^"]+)"/)?.[1];
        calls[5][1].id = calls[6][1].id = id || 'unknown';
      }
    }
    const call = calls[i++];
    const out = call ? { tool_calls: [{ index: 0, type: 'function', id: 'op' + i, function: { name: call[0], arguments: JSON.stringify(call[1]) } }] } : { content: 'done' };
    const frame = (delta, finish_reason) => 'data: ' + JSON.stringify({ choices: [{ delta, finish_reason, index: 0 }] }) + '\n\n';
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end(frame(out, null) + frame({}, call ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const cards = [], events = [];
  const app = workbench({ root, engines: engineRegistry([kodax]), emit(e) {
    if (e.type === 'activity') events.push(e.label);
    if (e.type !== 'approval_needed') return;
    cards.push(app.snapshot().pending[0].detail.action);
    queueMicrotask(() => app.decide({ id: e.id, chat: e.chat, allow: true }));
  } });
  try {
    const connection = app.saveConnection({ name: 'fixture', protocol: 'openai', baseUrl: 'http://127.0.0.1:' + server.address().port, model: 'fixture', apiKey: 'fixture-key', reasoning: true });
    app.saveBot({ id: 'kbot', name: 'KBot', connection, mode: 'ask-on-write', effort: 'high' });
    await app.run({ chat: 'kbot', text: '更新资料后核实，再撤销最后一次编辑' });
    assert.ok(calls.every(([name]) => offered.has(name)), [...offered].join(','));
    assert.equal(fileStates[0], 'two\n', responses[0]);
    assert.match(fileStates[1], /three/, responses[1]);
    assert.equal(fileStates[2], 'two\n', responses[2]);
    assert.deepEqual(cards, ['批量编辑文件', '按锚点插入', '撤销本轮文件修改']);
    assert.deepEqual(app.snapshot().files.map(f => f.path), [path]);
    for (const label of ['新增待办','查看待办列表','查看待办','更新待办']) assert.ok(events.some(e => e.includes(label)), label);
    for (const response of responses.slice(3,7)) assert.match(response, /"ok"\s*:\s*true/, response);
    assert.match(responses.at(-1), /未获允许/);
    assert.deepEqual([...new Set(wire)], ['high']);
    for (const [effort, expected] of [['off','none'], ['low','low'], ['medium','medium'], ['default','medium']]) {
      app.saveBot({ id: 'kbot', name: 'KBot', connection, mode: 'ask-on-write', effort });
      await app.run({ chat: 'kbot', text: '只答 done' });
      assert.equal(wire.at(-1), expected, effort);
    }
    assert.deepEqual((await readdir(join(root,'engine-state','kbot'))).filter(name => name.startsWith('turn-')), []);
  } finally {
    app.close(); server.closeAllConnections(); await new Promise(done => server.close(done));
  }
});
