import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { listProviders, runTurn } from './index.mjs';

const bot = { id: 'quality', name: '质量专员', role: '核对来源' };
const history = [
  { role: 'user', content: '首条' },
  { role: 'assistant', content: '上次回复' },
  { role: 'user', content: '这次核对' },
];

async function serve(t, handler) {
  const server = createServer(async (req, res) => {
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      await handler(req, res, JSON.parse(Buffer.concat(chunks)));
    } catch (error) {
      server.emit('fixtureError', error);
      res.destroy();
    }
  });
  const errors = [];
  server.on('fixtureError', (error) => errors.push(error));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    assert.deepEqual(errors, []);
  });
  return `http://127.0.0.1:${server.address().port}/compat`;
}

function startSse(res, protocol) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  return (type, data) => {
    if (protocol === 'anthropic') res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    else res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: data, finish_reason: type }] })}\n\n`);
  };
}

test('catalogue uses SDK model IDs, endpoints and API-key protocols', () => {
  const providers = listProviders();
  assert.equal(providers.find(({ id }) => id === 'openai')?.protocol, 'openai');
  assert.equal(providers.find(({ id }) => id === 'anthropic')?.protocol, 'anthropic');
  assert.ok(providers.find(({ id }) => id === 'zhipu-coding')?.models.includes('glm-5.3-flash'));
  assert.ok(providers.find(({ id }) => id === 'deepseek')?.models.includes('deepseek-flash'));
  assert.ok(!providers.some(({ id }) => id.endsWith('-cli')));
});

for (const protocol of ['openai', 'anthropic']) {
  test(`${protocol} streams text and lets the SDK run two tools with original history`, { timeout: 10000 }, async (t) => {
    const received = [];
    const executed = [];
    const events = [];
    let releaseText;
    const textObserved = new Promise((resolve) => { releaseText = resolve; });
    const apiKey = `test-${protocol}`;
    const model = `fixture-${protocol}`;
    const names = ['read_one', 'read_two'];
    const inputSchema = { type: 'object', properties: { ref: { type: 'string' } }, required: ['ref'] };
    const baseUrl = await serve(t, async (req, res, body) => {
      received.push(body);
      const send = startSse(res, protocol);
      assert.equal(body.model, model);
      if (protocol === 'anthropic') {
        assert.equal(req.url, '/compat/v1/messages');
        assert.equal(req.headers['x-api-key'], apiKey);
        send('message_start', { message: { id: `msg_${received.length}`, role: 'assistant', type: 'message', model, content: [], usage: { input_tokens: 3, output_tokens: 0 } } });
      } else {
        assert.equal(req.url, '/compat/chat/completions');
        assert.equal(req.headers.authorization, `Bearer ${apiKey}`);
      }
      if (received.length === 1) {
        for (const [index, name] of names.entries()) {
          const id = `call_${index}`;
          if (protocol === 'anthropic') {
            send('content_block_start', { index, content_block: { type: 'tool_use', id, name, input: {} } });
            send('content_block_delta', { index, delta: { type: 'input_json_delta', partial_json: '{"ref":' } });
            send('content_block_delta', { index, delta: { type: 'input_json_delta', partial_json: `"${index}"}` } });
            send('content_block_stop', { index });
          } else {
            send(null, { tool_calls: [{ index, id, type: 'function', function: { name, arguments: '{"ref":' } }] });
            send(null, { tool_calls: [{ index, function: { arguments: `"${index}"}` } }] });
          }
        }
        if (protocol === 'anthropic') {
          send('message_delta', { delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 12 } });
          send('message_stop');
          res.end();
        } else {
          send('tool_calls', {});
          res.end('data: [DONE]\n\n');
        }
        return;
      }
      assert.equal(received.length, 2);
      if (protocol === 'anthropic') {
        send('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
        send('content_block_delta', { index: 0, delta: { type: 'text_delta', text: '已核对' } });
        await textObserved;
        send('content_block_delta', { index: 0, delta: { type: 'text_delta', text: '两项。' } });
        send('content_block_stop', { index: 0 });
        send('message_delta', { delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 4 } });
        send('message_stop');
        res.end();
      } else {
        send(null, { content: '已核对' });
        await textObserved;
        send(null, { content: '两项。' });
        send('stop', {});
        res.end('data: [DONE]\n\n');
      }
    });

    const output = await runTurn({
      bot,
      connection: { id: 'connection', provider: 'custom', protocol, baseUrl, model, apiKey },
      messages: history,
      tools: names.map((name) => ({
        name, description: name, inputSchema,
        execute({ ref }) {
          executed.push([name, ref]);
          return `来源 ${ref}`;
        },
      })),
      signal: AbortSignal.timeout(5000),
      onEvent(event) { events.push(event); releaseText(); },
    });
    assert.equal(output, '已核对两项。');
    assert.deepEqual(events, [{ type: 'text_delta', text: '已核对' }, { type: 'text_delta', text: '两项。' }]);
    assert.deepEqual(executed.sort(), [['read_one', '0'], ['read_two', '1']]);
    const [first, second] = received;
    assert.match(JSON.stringify(first.system ?? first.messages[0]), /质量专员.*核对来源/);
    const conversation = first.messages.filter(({ role }) => role !== 'system');
    assert.deepEqual(conversation.map(({ role, content }) => ({
      role, content: typeof content === 'string' ? content : content.map(({ text }) => text).join(''),
    })), history);
    assert.deepEqual(first.tools.map((tool) => tool.input_schema ?? tool.function.parameters), [inputSchema, inputSchema]);
    const results = protocol === 'anthropic'
      ? second.messages.at(-1).content.map(({ tool_use_id, content }) => [tool_use_id, content])
      : second.messages.slice(-2).map(({ tool_call_id, content }) => [tool_call_id, content]);
    assert.deepEqual(results, [['call_0', '来源 0'], ['call_1', '来源 1']]);
  });
}

test('SDK built-in DeepSeek and Zhipu routes keep their models and request-local keys', { timeout: 10000 }, async (t) => {
  const presets = listProviders().filter(({ id }) => id === 'deepseek' || id === 'zhipu-coding');
  const expected = new Map([
    ['deepseek', 'deepseek-flash'],
    ['zhipu-coding', 'glm-5.3-flash'],
  ]);
  const requests = [];
  const baseUrl = await serve(t, (req, res, body) => {
    const id = req.url.split('/')[1];
    requests.push(id);
    assert.equal(body.model, expected.get(id));
    assert.ok(Object.values(req.headers).some((value) => [id, `Bearer ${id}`].includes(value)));
    if (id === 'zhipu-coding') assert.ok(body.max_tokens > 4096);
    const send = startSse(res, 'anthropic');
    send('message_start', { message: { id: 'msg_1', role: 'assistant', type: 'message', model: body.model, content: [], usage: { input_tokens: 3, output_tokens: 0 } } });
    send('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
    send('content_block_delta', { index: 0, delta: { type: 'text_delta', text: `回复 ${id}` } });
    send('content_block_stop', { index: 0 });
    send('message_delta', { delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 4 } });
    send('message_stop');
    res.end();
  });
  const fetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', (input, options) => {
    const url = new URL(input);
    const preset = presets.find((entry) => url.href.startsWith(`${entry.baseUrl}/`));
    assert.ok(preset, `Unexpected SDK URL: ${url.href}`);
    assert.equal(url.href, `${preset.baseUrl}/v1/messages`);
    return fetch(`${new URL(baseUrl).origin}/${preset.id}${url.pathname}`, options);
  });
  const answers = await Promise.all(presets.map(({ id, baseUrl, protocol }) => runTurn({
    bot,
    connection: { id, provider: id, protocol, baseUrl, model: expected.get(id), apiKey: id },
    messages: history,
    signal: AbortSignal.timeout(5000),
  })));
  assert.deepEqual(answers, presets.map(({ id }) => `回复 ${id}`));
  assert.deepEqual(requests.sort(), ['deepseek', 'zhipu-coding']);
});

test('abort and truncated output do not finalize or issue another request', { timeout: 10000 }, async (t) => {
  let requests = 0;
  const baseUrl = await serve(t, (_req, res, body) => {
    requests++;
    const send = startSse(res, 'openai');
    send(null, { content: '未完成' });
    if (body.model === 'cut-off') {
      send('length', {});
      res.end('data: [DONE]\n\n');
    }
  });
  const connection = { id: 'custom', provider: 'custom', protocol: 'openai', baseUrl, apiKey: 'fixture-key' };
  await assert.rejects(runTurn({
    bot, connection: { ...connection, model: 'cut-off' }, messages: history, signal: AbortSignal.timeout(5000),
  }), /输出上限/);
  const abort = new AbortController();
  await assert.rejects(runTurn({
    bot, connection: { ...connection, model: 'cancel' }, messages: history,
    signal: AbortSignal.any([abort.signal, AbortSignal.timeout(5000)]),
    onEvent: () => abort.abort(),
  }), { name: 'AbortError' });
  assert.equal(requests, 2);
});

test('HTTP errors do not expose supplier error bodies or retry', { timeout: 10000 }, async (t) => {
  const apiKey = 'fixture-private-key';
  let requests = 0;
  const baseUrl = await serve(t, (_req, res) => {
    requests++;
    res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': '0' });
    res.end(JSON.stringify({ error: { message: `Rejected credential ${apiKey}` } }));
  });
  const logs = ['log', 'warn', 'error'].map((method) => t.mock.method(console, method, () => {}));
  await assert.rejects(runTurn({
    bot, connection: { id: 'custom', protocol: 'openai', baseUrl, model: 'fixture', apiKey },
    messages: history, signal: AbortSignal.timeout(5000),
  }), (error) => {
    assert.match(error.message, /^模型请求失败/);
    assert.ok(!JSON.stringify(error, Object.getOwnPropertyNames(error)).includes(apiKey));
    return true;
  });
  assert.equal(requests, 1);
  assert.ok(logs.every(({ mock }) => mock.calls.every(({ arguments: args }) => !args.map(String).join(' ').includes(apiKey))));
});
