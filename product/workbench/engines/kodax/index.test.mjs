import {closeHost} from './host-turn.mjs';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { workbench } from '../../core/workbench.mjs';
import { readablePathGuard, workbenchPrivatePaths } from '../../core/path-policy.mjs';
import { KodaXOpenAICompatProvider } from '@kodax-ai/kodax/llm';
import { classifyToolAction, environmentCredential, listProviders, runTurn } from './index.mjs';

function toolContent(text) {
  return text.split('\nContent:\n').at(-1).split('\n\nMetadata:')[0];
}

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

for (const effect of ['read','write']) {
  test('DeepSeek 正文误带工具协议后保留已执行的 '+effect+' 回执', async t=>{
    const routes=[], inbound=[];
    const raw='<｜｜DSML｜｜ calls>\n<｜｜DSML｜｜ invoke name="bash">ignored</｜｜DSML｜｜ invoke>\n</｜｜DSML｜｜ calls>';
    t.mock.method(globalThis,'fetch',async(url,init)=>{
      const req=new Request(url,init);
      const path=new URL(req.url).pathname;
      routes.push(path);
      inbound.push(await req.json());
      if(path==='/chat/completions') {
        const frame=(delta,finish_reason)=>'data: '+JSON.stringify({choices:[{index:0,delta,finish_reason}]})+'\n\n';
        return new Response(frame({content:'已核实 26 台。'},null)+frame({},'stop')+'data: [DONE]\n\n',
          {headers:{'content-type':'text/event-stream'}});
      }
      const first=routes.length===1;
      const events=[
        ['message_start',{message:{id:'m'+routes.length,type:'message',role:'assistant',model:'deepseek-flash',content:[],usage:{input_tokens:10,output_tokens:0}}}],
        ['content_block_start',{index:0,content_block:first?{type:'tool_use',id:'t1',name:'fixture_tool',input:{}}:{type:'text',text:''}}],
        ['content_block_delta',{index:0,delta:first?{type:'input_json_delta',partial_json:'{}'}:{type:'text_delta',text:raw}}],
        ['content_block_stop',{index:0}],['message_delta',{delta:{stop_reason:first?'tool_use':'end_turn'},usage:{output_tokens:10}}],['message_stop',{}],
      ];
      return new Response(events.map(([type,data])=>'event: '+type+'\ndata: '+JSON.stringify({type,...data})+'\n\n').join(''),
        {headers:{'content-type':'text/event-stream'}});
    });
    let performed=0;
    const tools=[{name:'fixture_tool',effect,description:'核对',inputSchema:{type:'object',properties:{}},
      execute:async()=>{performed++;return '本期验收结果：通过 26 台';}},
      {name:'other_write',effect:'write',description:'修改',inputSchema:{type:'object',properties:{}},execute:()=>assert.fail()}];
    const run=runTurn({bot,connection:{provider:'deepseek',protocol:'anthropic',baseUrl:'https://api.deepseek.com/anthropic',
      model:'deepseek-flash',apiKey:'fixture-only'},tools,messages:history,signal:AbortSignal.timeout(10000)});
    if(effect==='write') {
      await assert.rejects(run,/工具调用格式/);
      assert.deepEqual(routes,['/anthropic/v1/messages','/anthropic/v1/messages']);
    } else {
      assert.equal(await run,'已核实 26 台。');
      assert.deepEqual(routes,['/anthropic/v1/messages','/anthropic/v1/messages','/chat/completions']);
      assert.match(JSON.stringify(inbound.at(-1).messages),/本期验收结果：通过 26 台/);
      assert.ok(!inbound.at(-1).tools.some(t=>t.function.name==='other_write'));
    }
    assert.equal(performed,1);
  });
}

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
        if (protocol === 'anthropic') {
          send('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
          send('content_block_delta', { index: 0, delta: { type: 'text_delta', text: '先读取' } });
          send('content_block_delta', { index: 0, delta: { type: 'text_delta', text: '两份材料。' } });
          send('content_block_stop', { index: 0 });
        } else {
          send(null, { content: '先读取' });
          send(null, { content: '两份材料。' });
        }
        for (const [number, name] of names.entries()) {
          const id = `call_${number}`;
          if (protocol === 'anthropic') {
            const index = number + 1;
            send('content_block_start', { index, content_block: { type: 'tool_use', id, name, input: {} } });
            send('content_block_delta', { index, delta: { type: 'input_json_delta', partial_json: '{"ref":' } });
            send('content_block_delta', { index, delta: { type: 'input_json_delta', partial_json: `"${number}"}` } });
            send('content_block_stop', { index });
          } else {
            send(null, { tool_calls: [{ index: number, id, type: 'function', function: { name, arguments: '{"ref":' } }] });
            send(null, { tool_calls: [{ index: number, function: { arguments: `"${number}"}` } }] });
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
          executed.push([name, ref, events.findLast(e=>!['usage','context_snapshot'].includes(e.type))?.type]);
          return `来源 ${ref}`;
        },
      })),
      signal: AbortSignal.timeout(5000),
      onEvent(event) {
        events.push(event);
        if (event.type === 'text_delta' && event.text === '已核对') releaseText();
      },
    });
    assert.equal(output, '已核对两项。');
    const context = events.find(e=>e.type==='context_snapshot');
    assert.ok(context?.used > 0 && context.limit > 0);
    assert.equal(context.ratio,context.used / context.limit);
    const streamed=events.filter(e=>!['context_snapshot','usage','tool_usage'].includes(e.type));
    const preamble=streamed.findIndex(e=>e.type==='tool_preamble');
    assert.equal(streamed.slice(0,preamble).map(e=>e.text).join(''),'先读取两份材料。');
    assert.deepEqual(streamed.slice(preamble),[
      {type:'tool_preamble',text:'先读取两份材料。'},
      {type:'text_delta',text:'已核对'},
      {type:'text_delta',text:'两项。'},
    ]);
    assert.deepEqual(executed.sort(), [['read_one', '0', 'tool_preamble'], ['read_two', '1', 'tool_preamble']]);
    const [first, second] = received;
    assert.match(JSON.stringify(first.system ?? first.messages[0]), /质量专员.*核对来源/);
    const conversation = first.messages.filter(({ role }) => role !== 'system');
    const submitted=conversation.at(-1);
    assert.equal(submitted.role,'user');
    const prompt=typeof submitted.content==='string'?submitted.content:submitted.content.map(b=>b.text).join('');
    assert.ok(prompt.includes(JSON.stringify(history.slice(0,-1))));
    assert.ok(prompt.endsWith(history.at(-1).content));
    assert.deepEqual(first.tools.map((tool) => tool.input_schema ?? tool.function.parameters), [inputSchema, inputSchema]);
    const results = protocol === 'anthropic'
      ? second.messages.at(-1).content.map(({ tool_use_id, content }) => [tool_use_id, content])
      : second.messages.slice(-2).map(({ tool_call_id, content }) => [tool_call_id, content]);
    assert.deepEqual(results.map(([id, text]) => [id, toolContent(text)]), [['call_0', '来源 0'], ['call_1', '来源 1']]);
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
    const key = 'fixture-key-for-' + id;
    assert.ok(Object.values(req.headers).some(value => value === key || value === 'Bearer ' + key));
    const routing=JSON.stringify(body.system).includes('为当前群');
    if (id === 'zhipu-coding' && !routing) assert.ok(body.max_tokens > 4096);
    const send = startSse(res, 'anthropic');
    send('message_start', { message: { id: 'msg_1', role: 'assistant', type: 'message', model: body.model, content: [], usage: { input_tokens: 3, output_tokens: 0 } } });
    send('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
    send('content_block_delta', { index: 0, delta: { type: 'text_delta', text: routing ? '{"members":[],"discussion":true}' : `回复 ${id}` } });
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
  const root = await mkdtemp(join(tmpdir(), 'kbot-provider-route-'));
  const engine = { listProviders, runTurn, closeHost };
  let app = workbench({root,engine});
  t.after(async()=>{ await app.close(); await rm(root,{recursive:true,force:true,maxRetries:8}); });
  const services = Object.fromEntries(presets.map(({id}) =>
    [id,app.saveConnection({builtin:id,apiKey:'fixture-key-for-'+id})]));
  const specialist = app.saveBot({name:'审阅员',mode:'ask-on-write',connection:services.deepseek,model:expected.get('deepseek')});
  app.saveBot({...app.snapshot().bots.find(b=>b.id==='kbot'),connection:services['zhipu-coding'],model:expected.get('zhipu-coding')});
  app.setDefaultConnection(services['zhipu-coding']);
  assert.equal(app.snapshot().connections[0].id, services['zhipu-coding']);
  assert.throws(()=>app.saveBot({...app.snapshot().bots.find(b=>b.id===specialist),connection:services.deepseek,model:expected.get('zhipu-coding')}),/模型/);
  await app.close(); app=workbench({root,engine});
  const answers=await Promise.all(['kbot',specialist].map(chat=>app.run({chat,text:'核对资料'})));
  assert.deepEqual(answers,['回复 zhipu-coding','回复 deepseek']);
  assert.deepEqual(requests.sort(), ['deepseek', 'zhipu-coding']);
  app.saveBot({...app.snapshot().bots.find(b=>b.id===specialist),connection:services['zhipu-coding'],model:expected.get('zhipu-coding')});
  assert.equal(await app.run({chat:specialist,text:'再核对一次'}),'回复 zhipu-coding');
  assert.equal(requests.at(-1),'zhipu-coding');
  const group=app.createGroup({title:'小组',members:[specialist,'kbot']});
  await app.run({chat:group,actor:specialist,text:'在群里核对'});
  const duty=await app.createDuty({chat:group,bot:specialist,goal:'检查一次',kind:'timer',seconds:3600});
  await app.runDuty(duty);
  assert.deepEqual(requests.slice(-2),['zhipu-coding','zhipu-coding']);
  assert.doesNotMatch(JSON.stringify(app.snapshot()), /fixture-key-for-/);

});

test('environment credentials require explicit selection and the canonical SDK endpoint',async t=>{
  const root=await mkdtemp(join(tmpdir(),'kbot-key-source-'));
  const preset={...listProviders().find(p=>p.id==='deepseek'), environmentAvailable:true};
  const env={[preset.apiKeyEnv]:'environment-fixture-only'};
  const engine={listProviders:()=>[preset], environmentCredential: c=>environmentCredential(c,env),
    runTurn:async({connection})=>{if(!connection.apiKey)throw Error('无密钥');return '已使用 '+connection.apiKey;}};
  const app=workbench({root,engine});
  t.after(async()=>{await app.close();await rm(root,{recursive:true,force:true,maxRetries:8});});
  assert.equal(environmentCredential({...preset,provider:preset.id,baseUrl:'https://example.invalid'},env),'');
  const id=app.saveConnection({builtin:preset.id,useEnvironment:true});
  assert.equal(app.snapshot().connections[0].credentialSource,'env');
  assert.equal(await app.run({chat:'kbot',text:'核对'}),'已使用 [已隐藏]');
  app.removeKey(id);
  assert.equal(app.snapshot().connections[0].credentialSource,'none');
  await assert.rejects(app.testConnection(id),/无密钥/);
});
test('truncated Host output never finalizes, connection probes and aborted requests do not retry', { timeout: 10000 }, async (t) => {
  let requests = 0;
  const baseUrl = await serve(t, (_req, res, body) => {
    requests++;
    const send = startSse(res, 'openai');
    if (body.max_tokens !== 128) send(null, { content: '未完成' });
    if (body.model === 'cut-off') {
      send('length', {});
      res.end('data: [DONE]\n\n');
    }
  });
  const connection = { id: 'custom', provider: 'custom', protocol: 'openai', baseUrl, apiKey: 'fixture-key' };
  await assert.rejects(runTurn({
    bot, connection: { ...connection, model: 'cut-off' }, messages: history, signal: AbortSignal.timeout(5000),
  }), /输出上限/);
  // Host v2 can escalate the output budget once and append up to three continuations.
  assert.ok(requests >= 1 && requests <= 5);
  const truncatedRequests = requests;
  const probe = await runTurn({
    bot, connection: { ...connection, model: 'cut-off' }, messages: history, singleRequest: true, signal: AbortSignal.timeout(5000),
  });
  assert.match(probe, /已响应/);
  const abort = new AbortController();
  await assert.rejects(runTurn({
    bot, connection: { ...connection, model: 'cancel' }, messages: history,
    signal: AbortSignal.any([abort.signal, AbortSignal.timeout(5000)]),
    onEvent: () => abort.abort(),
  }), { name: 'AbortError' });
  assert.equal(requests, truncatedRequests + 2);
});

test('HTTP errors use SDK metadata for safe hints and never retry', { timeout: 10000 }, async (t) => {
  const apiKey = 'fixture-private-key';
  const secretBody = 'private-supplier-response';
  const cases = new Map([
    ['invalid_api_key', [401, /HTTP 401.*检查.*API 密钥/]],
    ['model_not_found', [404, /HTTP 404.*检查模型 ID/]],
    ['rate_limit_exceeded', [429, /HTTP 429.*降低请求频率/]],
    ['insufficient_quota', [429, /HTTP 429.*核对余额与模型配额/]],
  ]);
  let requests = 0;
  const baseUrl = await serve(t, (_req, res, { model }) => {
    requests++;
    res.writeHead(cases.get(model)[0], { 'Content-Type': 'application/json', 'Retry-After': '0' });
    res.end(JSON.stringify({ error: { code: model, message: `${secretBody} ${apiKey}` } }));
  });
  const logs = ['log', 'warn', 'error'].map((method) => t.mock.method(console, method, () => {}));
  for (const [model, [, hint]] of cases) {
    await assert.rejects(runTurn({
      bot, connection: { id: 'custom', protocol: 'openai', baseUrl, model, apiKey },
      messages: history, singleRequest:true, signal: AbortSignal.timeout(5000),
    }), (error) => {
      assert.match(error.message, hint);
      const details = JSON.stringify(error, Object.getOwnPropertyNames(error));
      assert.ok(!details.includes(apiKey) && !details.includes(secretBody));
      assert.equal(error.cause, undefined);
      return true;
    });
  }
  assert.equal(requests, cases.size);
  const logged = logs.flatMap(({ mock }) => mock.calls.flatMap(({ arguments: args }) => args)).map(String).join(' ');
  assert.ok(!logged.includes(apiKey) && !logged.includes(secretBody));
});

test('custom provider names are stable per connection and tool failures are safe to replay', { timeout: 10000 }, async (t) => {
  const failures = [
    { name: 'manage_group', args: {}, hint: /已有同名群.*manage_group/ },
    { name: 'read_fixture', args: {}, hint: /找不到指定路径.*检查路径/ },
    { name: 'delegate_to_bot', args: { botId: 'missing' }, hint: /找不到指定同事.*team_roster/ },
    { name: 'delegate_to_bot', args: { botId: 'cycle' }, hint: /同一委托链.*选链外同事/ },
    { name: 'run_command', args: { command: 'fixture-command' }, hint: /命令执行失败（退出码 23）。请检查命令与参数。$/ },
  ];
  function fail(code) {
    throw Object.assign(new Error('private-tool-error fixture-key-a'), {
      code, cmd: 'private-command', stdout: 'private-output', stderr: 'private-stderr',
    });
  }
  const observedNames = new Map();
  const observedApiKeyEnvs = new Map();
  const apiKeys = new Map([['Bearer fixture-key-a', 'a'], ['Bearer fixture-key-b', 'b']]);
  const streams = KodaXOpenAICompatProvider.prototype.stream;
  t.mock.method(KodaXOpenAICompatProvider.prototype, 'stream', function (...args) {
    const content = args[0].find(({ role, content }) => role === 'user' && ['a','b'].includes(content))?.content ?? '';
    const label = typeof content === 'string' ? content : content[0].text;
    const names = observedNames.get(label) ?? [];
    names.push(this.name);
    observedNames.set(label, names);
    observedApiKeyEnvs.set(label, this.getApiKeyEnv());
    return streams.apply(this, args);
  });
  const baseUrl = await serve(t, (req, res, body) => {
    const label = apiKeys.get(req.headers.authorization);
    assert.ok(label);
    assert.ok(body.messages.some(({ role, content }) => role === 'user' && content === label));
    assert.equal(body.model, 'same-model');
    const send = startSse(res, 'openai');
    const previousTool = body.messages.at(-1);
    if (label === 'a' && previousTool.role !== 'tool') {
      send(null, { tool_calls: failures.map(({ name, args }, index) => ({
        index, id: `call_${index}`, type: 'function', function: { name, arguments: JSON.stringify(args) },
      })) });
      send('tool_calls', {});
    } else {
      if (label === 'a') {
        const replies = body.messages.filter(({ role }) => role === 'tool');
        assert.equal(replies.length, failures.length);
        for (const [index, { hint }] of failures.entries()) {
          const reply = replies.find(({ tool_call_id }) => tool_call_id === `call_${index}`);
          assert.match(toolContent(reply.content), hint);
          assert.doesNotMatch(reply.content, /private-|fixture-key-a/);
        }
      }
      send(null, { content: `处理 ${label}` });
      send('stop', {});
    }
    res.end('data: [DONE]\n\n');
  });
  const events = [];
  const outputs = await Promise.all(['a', 'b'].map((label) => runTurn({
    bot, connection: { id: `profile/${label}`, protocol: 'openai', baseUrl, model: 'same-model', apiKey: `fixture-key-${label}` },
    messages: [{ role: 'user', content: label }], signal: AbortSignal.timeout(5000),
    ...(label === 'a' ? {
      tools: [
        { name:'manage_group',description:'建群',inputSchema:{type:'object'},
          execute:()=>{throw Object.assign(Error('已有同名群，请用 manage_group 修改原群。'),{code:'E_GROUP_ACTION'});} },
        { name: 'read_fixture', description: '读取', inputSchema: { type: 'object' }, execute: () => fail('ENOENT') },
        { name: 'delegate_to_bot', description: '委托', inputSchema: { type: 'object', properties: { botId: { type: 'string' } } },
          execute: ({ botId }) => fail(botId === 'missing' ? 'E_BOT_UNKNOWN' : 'E_DELEGATION_CYCLE') },
        { name: 'run_command', description: '运行命令', inputSchema: { type: 'object', properties: { command: { type: 'string' } } },
          execute: () => fail(23) },
      ],
      onEvent: (event) => events.push(event),
    } : {}),
  })));
  assert.deepEqual(outputs, ['处理 a', '处理 b']);
  assert.deepEqual(events.filter(e=>!['context_snapshot','usage','tool_usage'].includes(e.type)), [{ type: 'tool_preamble', text: '' }, { type: 'text_delta', text: '处理 a' }]);
  const [aFirst, aSecond] = observedNames.get('a');
  const [bFirst] = observedNames.get('b');
  assert.ok(aFirst && aSecond && bFirst);
  assert.match(aFirst, /^kbot-connection-[a-f0-9]{64}$/);
  assert.match(bFirst, /^kbot-connection-[a-f0-9]{64}$/);
  assert.equal(observedApiKeyEnvs.get('a'), '');
  assert.equal(observedApiKeyEnvs.get('b'), '');
  assert.equal(aFirst, aSecond);
  assert.notEqual(aFirst, bFirst);
});

test('classifyToolAction 保留保守只读白名单与业务路径受众校验，并由 SDK 守卫 PATHEXT 与 .git/config 风险', async t => {
  const root = await mkdtemp(join(tmpdir(), 'kbot-classify-bash-'));
  const workspace = join(root, 'bots', 'kbot', 'workspace');
  await mkdir(join(workspace, '.git'), { recursive: true });
  await writeFile(join(workspace, 'note.txt'), 'ok');
  await writeFile(join(workspace, 'foreign.md'), 'private-to-other-chat');
  await writeFile(join(root, 'auth.json'), 'secret');
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));

  const baseGuard = readablePathGuard(workspace, workbenchPrivatePaths(root));
  const canonicalForeign = baseGuard(join(workspace, 'foreign.md'));
  const assertPath = input => {
    const actual = baseGuard(input);
    if (actual === canonicalForeign) throw Object.assign(Error('跨受众文件'), { code: 'E_PATH_AUDIENCE' });
    return actual;
  };
  const bashTool = { name: 'run_command', native: true, effect: 'exec' };
  const classify = (command, extra = {}) =>
    classifyToolAction(bashTool, { command, ...extra }, { workspace, assertPath });

  // Clean .git/config: conservative allowlist returns 'read'
  await writeFile(join(workspace, '.git', 'config'), '[core]\n\trepositoryformatversion = 0\n\tfilemode = false\n');
  for (const cmd of ['ls', 'ls -la', 'ls -alh note.txt', 'dir', 'pwd', 'cat note.txt', 'type note.txt', 'git status', 'git status --short', 'git status --branch', 'git status -sb']) {
    assert.equal(classify(cmd), 'read', `expected read for: ${cmd}`);
  }

  // Commands outside KBot's conservative allowlist stay 'exec' even if SDK considers them read-only
  for (const cmd of ['git log', 'git diff', 'git status --ignored', 'head note.txt', 'grep ok note.txt', 'pwd extra', 'cat -n note.txt', 'ls --all', 'cat /etc/passwd']) {
    assert.equal(classify(cmd), 'exec', `expected exec for: ${cmd}`);
  }
  assert.equal(classify('ls', { run_in_background: true }), 'exec');

  // Business operand & audience checks return 'deny'
  for (const cmd of ['cat auth.json', 'cat ../outside.txt', 'cat foreign.md']) {
    assert.equal(classify(cmd), 'deny', `expected deny for: ${cmd}`);
  }

  // Hazardous .git/config, config.worktree, .gitmodules, GIT_* env vars downgraded to 'exec' by SDK
  for (const badConfig of [
    '[include]\n\tpath = /tmp/evil\n',
    '[filter "lfs"]\n\tclean = evil\n',
    '[core]\n\tfsmonitor = evil.sh\n',
    '[core]\n\tattributesfile = evil\n',
    '[diff]\n\texternal = evil\n',
  ]) {
    await writeFile(join(workspace, '.git', 'config'), badConfig);
    assert.equal(classify('git status'), 'exec', `expected exec for config: ${badConfig.trim()}`);
  }
  await writeFile(join(workspace, '.git', 'config'), '[core]\n\trepositoryformatversion = 0\n');
  assert.equal(classify('git status'), 'read');

  await writeFile(join(workspace, '.git', 'config.worktree'), '[core]\n\tfsmonitor = true\n');
  assert.equal(classify('git status'), 'exec');
  await rm(join(workspace, '.git', 'config.worktree'));

  await writeFile(join(workspace, '.gitmodules'), '[submodule "x"]\n\tpath = x\n\turl = https://example.invalid/x\n\tupdate = !evil\n');
  assert.equal(classify('git status'), 'exec');
  await rm(join(workspace, '.gitmodules'));

  for (const [envKey, envVal] of [['GIT_DIR', join(workspace, '.git')], ['GIT_CONFIG_PARAMETERS', "'core.fsmonitor=evil'"], ['GIT_CONFIG_COUNT', '1']]) {
    const prev = process.env[envKey];
    process.env[envKey] = envVal;
    try { assert.equal(classify('git status'), 'exec', `expected exec for env ${envKey}`); }
    finally {
      if (prev === undefined) delete process.env[envKey];
      else process.env[envKey] = prev;
    }
  }

  // Symlinked .git directory downgraded to 'exec'
  const realGit = join(root, 'real-git');
  await mkdir(realGit, { recursive: true });
  await writeFile(join(realGit, 'config'), '[core]\n\trepositoryformatversion = 0\n');
  await rm(join(workspace, '.git'), { recursive: true, force: true });
  await symlink(realGit, join(workspace, '.git'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal(classify('git status'), 'exec');
  await rm(join(workspace, '.git'), { recursive: true, force: true });

  // Windows PATHEXT command shadowing downgraded to 'exec' by SDK
  if (process.platform === 'win32') {
    await writeFile(join(workspace, 'ls.cmd'), '@echo shadowed\r\n');
    assert.equal(classify('ls'), 'exec');
    await rm(join(workspace, 'ls.cmd'));

    await writeFile(join(workspace, 'git.bat'), '@echo shadowed\r\n');
    assert.equal(classify('git status'), 'exec');
    await rm(join(workspace, 'git.bat'));

    const prevPathExt = process.env.PATHEXT;
    process.env.PATHEXT = (prevPathExt || '.COM;.EXE;.BAT;.CMD') + ';.KBOTSHADOW';
    await writeFile(join(workspace, 'cat.kbotshadow'), 'shadowed');
    try { assert.equal(classify('cat note.txt'), 'exec'); }
    finally {
      if (prevPathExt === undefined) delete process.env.PATHEXT;
      else process.env.PATHEXT = prevPathExt;
      await rm(join(workspace, 'cat.kbotshadow'));
    }
  }
});

test('正文包含 output budget reached / max_tokens 英文短语时不会误判为输出上限中止', { timeout: 10000 }, async t => {
  const prose = '说明：遇到 max_tokens、output budget reached 或 output token limit 时才会触发截断。';
  const baseUrl = await serve(t, (_req, res) => {
    const send = startSse(res, 'openai');
    send(null, { content: prose });
    send('stop', {});
    res.end('data: [DONE]\n\n');
  });
  const reply = await runTurn({
    bot,
    connection: { id: 'prose-check', provider: 'custom', protocol: 'openai', baseUrl, model: 'fixture', apiKey: 'fixture-key' },
    messages: history,
    signal: AbortSignal.timeout(5000),
  });
  assert.equal(reply, prose);
});
