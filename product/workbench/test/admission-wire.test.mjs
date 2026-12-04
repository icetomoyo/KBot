import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { workbench } from '../core/workbench.mjs';
import * as engine from '../engines/kodax/index.mjs';

test('配置、派单和随单只读路径校验通过工具结果反馈，两个同事均可同轮修正', async t => {
  const root = await mkdtemp(join(tmpdir(), 'kbot-admission-'));
  const path = join(root, 'material.txt');
  await writeFile(path, '材料原文');
  const requests = { manager: [], specialist: [] };
  let peer;
  const manager = () => [
    ['manage_bot', { action: 'update', botId: peer, model: 'misspelled' }],
    ['manage_bot', { action: 'update', botId: peer, model: 'specialist' }],
    ['manage_task', { action: 'assign', botId: 'missing', goal: '核对材料' }],
    ['manage_task', { action: 'assign', botId: peer, goal: '核对材料', files: [path] }],
  ];
  const specialist = [
    ['write', { path, content: '误写' }],
    ['read', { path }],
  ];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks));
    const run = requests[body.model];
    const tool = (body.model === 'manager' ? manager() : specialist)[run.length];
    run.push(body);
    const delta = tool ? { tool_calls: [{ index: 0, id: 'call-' + run.length, type: 'function',
      function: { name: tool[0], arguments: JSON.stringify(tool[1]) } }] } : { content: '核验结束' };
    const frame = (delta, finish_reason = null) =>
      'data: ' + JSON.stringify({ choices: [{ index: 0, delta, finish_reason }] }) + '\n\n';
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(frame(delta) + frame({}, tool ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const events=new EventEmitter();
  const app = workbench({ root, engine, emit: e=>{if(e.type==='changed')events.emit('changed');} });
  t.after(async () => {
    await app.close();
    server.closeAllConnections();
    await new Promise(done => server.close(done));
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  });
  function connection(model) {
    return app.saveConnection({ name: model, model, protocol: 'openai', apiKey: 'test-only',
      baseUrl: 'http://127.0.0.1:' + server.address().port });
  }
  app.saveBot({ id: 'kbot', name: 'KBot', mode: 'full-access', connection: connection('manager') });
  peer = app.saveBot({ name: '核验员', mode: 'full-access', connection: connection('specialist') });
  app.submit({ chat: 'kbot', parts: ['请核对材料', { kind: 'file', value: path }] });
  const signal=AbortSignal.timeout(45000);
  const finished=id=>app.snapshot(id).messages.some(m=>m.author===id && m.body==='核验结束');
  while (!finished('kbot') || !finished(peer) || app.snapshot().busyChats.length)
    await once(events,'changed',{signal});
  function reply(run, turn) {
    const message = run[turn]?.messages.at(-1);
    assert.equal(message?.role, 'tool', '续轮请求中应收到工具结果 #' + turn);
    return JSON.stringify(message.content);
  }
  assert.match(reply(requests.manager, 1), /连接或模型当前不可用/);
  assert.ok(reply(requests.manager, 2).includes(peer));
  assert.match(reply(requests.manager, 3), /找不到指定同事/);
  assert.match(reply(requests.manager, 4), /排队中|已派/);
  assert.match(reply(requests.specialist, 1), /随单材料只读/);
  assert.match(reply(requests.specialist, 2), /材料原文/);
  assert.equal(await readFile(path, 'utf8'), '材料原文');
  for (const id of ['kbot', peer])
    assert.ok(app.snapshot(id).messages.some(m => m.author === id && m.body === '核验结束'));
});
