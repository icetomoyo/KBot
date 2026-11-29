// Opt-in provider acceptance. One invocation covers both rounds within one budget.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, writeFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import * as sdk from '../engines/kodax/index.mjs';
import { workbench } from '../core/workbench.mjs';

const [imagePath, evidencePath, previousPath] = process.argv.slice(2);
if (!imagePath || !evidencePath) throw Error('需要指定合成图文件和本轮证据文件');
const png = await readFile(imagePath);
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const textModel = 'deepseek-v4-pro', visionModel = 'deepseek-flash';
const question = '请核对本条所附图片中方框内的三位数字，核实后回复我。';
const records = [], rounds = [];
const previous = previousPath ? JSON.parse(await readFile(previousPath, 'utf8')) : null;
const previousRequests = previous?.records.length || 0;
let started = previous && ((await stat(previousPath)).mtimeMs - previous.seconds * 1000), deadline, round;
const network = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  assert.equal(new URL(url).origin, 'https://api.deepseek.com');
  started ??= Date.now();
  deadline ??= AbortSignal.timeout(Math.max(0, Math.floor(started + 600000 - Date.now())));
  if (Date.now() >= started + 600000) throw Error('本轮实调已到期');
  deadline.throwIfAborted();
  if (previousRequests + records.length >= 12) throw Error('本轮供应商请求已达上限');
  const body = JSON.parse(init.body);
  assert.ok([textModel, visionModel].includes(body.model));
  const blocks = body.messages.flatMap((m) => Array.isArray(m.content) ? m.content : []);
  const record = { round, model: body.model, images: blocks.filter((b) => b.type === 'image')
    .map((b) => digest(Buffer.from(b.source.data, 'base64'))),
    toolsInHistory: blocks.filter((b) => b.type === 'tool_use').map((b) => b.name) };
  records.push(record);
  const signals = [deadline, init.signal].filter(Boolean);
  const result = await network(url, { ...init, signal: AbortSignal.any(signals) });
  record.status = result.status;
  return result;
};
const root = await mkdtemp(join(tmpdir(), 'kbot-live-capabilities-'));
const app = workbench({ root, engine: { ...sdk, runTurn: (turn) => sdk.runTurn({
  ...turn, tools: turn.tools.map((tool) => ({ ...tool, execute(args) {
    if (!['list_bots','list_model_connections','delegate_to_bot'].includes(tool.name))
      throw Error('本次合成材料验收仅提供会话附件和团队资料');
    return tool.execute(args);
  } })),
}) } });
try {
  const connection = app.saveConnection({ builtin: 'deepseek', useEnvironment: true, model: textModel });
  const colleague = (name, model, id) => app.saveBot({
    id, name, connection, model, mode: 'ask-on-write', role: '按需要协助同事核实资料。',
  });
  const first = colleague('资料一组', visionModel), second = colleague('资料二组', textModel);
  const page = { kind: 'image', value: 'sample.png', data: png.toString('base64'), thumb: 'data:image/jpeg;base64,/9j/2Q==' };
  for (round = 1; round <= 2; round++) {
    if (round === 2) {
      app.clearChat('kbot'); // Same profile and names; no previous answer in the next trial.
      colleague('资料一组', textModel, first);
      colleague('资料二组', visionModel, second);
    }
    const expected = round === 1 ? first : second;
    app.submit({ chat: 'kbot', parts: [question, page] });
    while (app.snapshot().busyChats.length) {
      if (app.snapshot().pending.length || deadline?.aborted) app.stop('kbot');
      await delay(150);
    }
    const state = app.snapshot();
    const result = { round, expected: app.snapshot().bots.find((b) => b.id === expected).name,
      delegated: state.delegations.filter((d) => d.status === '已回复').map((d) => state.bots.find((b) => b.id === d.helper).name),
      answer: state.messages.at(-1)?.body };
    rounds.push(result);
    const requests = records.filter((r) => r.round === round);
    assert.ok(requests.some((r) => r.toolsInHistory.includes('list_bots')));
    assert.ok(requests.some((r) => r.model === visionModel && r.images.includes(digest(png))));
    assert.ok(requests.filter((r) => r.model === textModel).every((r) => !r.images.length));
    assert.deepEqual(result.delegated, [result.expected]);
    assert.equal(state.messages.at(-1).author, 'kbot');
    assert.match(result.answer, /427/);
  }
} finally {
  globalThis.fetch = network;
  app.close();
  await writeFile(evidencePath, JSON.stringify({ question, imageSha256: digest(png), textModel, visionModel,
    previousRequests, seconds: (Date.now() - started) / 1000, records, rounds }, null, 2) + '\n');
}
