import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { workbench } from '../core/workbench.mjs';
import * as kodax from '../engines/kodax/index.mjs';

const summary = '当前目标：核算预算\n已确认结论与约束：上限八千\n涉及文件与交付路径：无\n未完成待办：复核';
const textOf = message => typeof message.content === 'string' ? message.content
  : message.content.map(block => block.text || '').join('');

test('KodaX 实际报文遵守压缩和新话题分界，桌面历史保留全部消息', async t => {
  const root = await mkdtemp(join(tmpdir(), 'kbot-checkpoint-'));
  const wire = [];
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const payload = JSON.parse(Buffer.concat(chunks));
    wire.push(payload);
    const input = textOf(payload.messages.at(-1)).split('\n')[0];
    if (input === '等待返回') {
      entered.resolve();
      await release.promise;
    }
    const content = payload.tools?.length ? '回执·' + input : summary;
    res.writeHead(200, {'Content-Type':'text/event-stream'});
    const frame = (delta, finish_reason) => 'data: ' + JSON.stringify({
      choices:[{index:0, delta, finish_reason}],
      ...(finish_reason ? {usage:{prompt_tokens:1200, completion_tokens:40, total_tokens:1240}} : {}),
    }) + '\n\n';
    res.end(frame({content}, null) + frame({}, 'stop') + 'data: [DONE]\n\n');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const app = workbench({root, engine:kodax});
  t.after(async () => {
    release.resolve();
    await app.close();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await rm(root,{recursive:true,force:true});
  });
  const connection = app.saveConnection({name:'本地', protocol:'openai',
    baseUrl:'http://127.0.0.1:' + server.address().port, model:'fixture', apiKey:'fixture-key'});
  app.saveBot({id:'kbot', name:'核算员', role:'核算预算', connection, mode:'full-access'});
  const state = () => app.snapshot('kbot');
  const send = text => app.run({chat:'kbot',text});
  const chatMessages = () => wire.at(-1).messages.filter(m => m.role !== 'system').map(textOf);
  await app.startNewTopic('kbot');
  assert.equal(state().checkpoints.length, 0);
  await assert.rejects(async () => app.compactChat('kbot'));
  assert.equal(wire.length, 0);

  const held = send('等待返回');
  await Promise.race([entered.promise,held.then(()=>assert.fail('回环未停在待返回请求'))]);
  try {
    await assert.rejects(async () => app.startNewTopic('kbot'));
    await assert.rejects(async () => app.compactChat('kbot'));
    assert.equal(state().checkpoints.length, 0);
  } finally {
    release.resolve();
    await held;
  }
  for (const text of ['第一笔采购', '第二笔采购', '第三笔采购', '第四笔采购']) await send(text);
  const history = state().messages.map(m => m.body);
  assert.equal(history.length, 10);
  assert.ok(state().contextUsage?.used > 0);
  assert.ok(state().contextUsage.limit >= state().contextUsage.used);
  const before = wire.length;
  await app.compactChat('kbot');
  assert.equal(wire.length, before + 1);
  assert.ok(!wire.at(-1).tools?.length, '历史压缩请求不能携带工作工具');
  const compactRequest = JSON.stringify(wire.at(-1).messages);
  for (const original of history.slice(0, -6)) assert.ok(compactRequest.includes(original), original);
  for (const original of history.slice(-6)) assert.ok(!compactRequest.includes(original), original);
  assert.deepEqual(state().messages.map(m => m.body), history);
  await assert.rejects(async () => app.compactChat('kbot'));
  assert.equal(wire.length,before + 1);
  assert.equal(state().checkpoints.length, 1);

  await send('继续核算');
  const compacted = chatMessages();
  const seeded=compacted.find(m=>m.startsWith('[工作台历史记录]'));
  const imported=JSON.parse(seeded.split('\n')[1]).map(m=>m.content);
  assert.match(imported[0], /工作台历史对话摘要/);
  assert.ok(imported[0].includes(summary));
  assert.deepEqual(imported.slice(1,7), history.slice(-6));
  for (const original of history.slice(0,-6)) assert.ok(!compacted.join('\n').includes(original), original);

  const cutoff = state().messages.at(-1).seq;
  await app.startNewTopic('kbot');
  assert.ok(state().checkpoints.some(c => c.kind === 'new_topic' && c.cutoffSeq === cutoff));
  await send('另议供暖');
  const fresh = chatMessages().join('\n');
  for (const stale of [...history, summary, '继续核算']) assert.ok(!fresh.includes(stale), stale);
  assert.ok(fresh.includes('另议供暖'));
  assert.deepEqual(state().messages.slice(0,10).map(m => m.body), history);
  await app.clearChat('kbot');
  assert.deepEqual(state().checkpoints, []);
});
