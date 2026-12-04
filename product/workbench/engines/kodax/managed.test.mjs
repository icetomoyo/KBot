import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { access, mkdtemp, rm, writeFile, readFile, mkdir, link } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { completedText } from './managed.mjs';
import { workbench } from '../../core/workbench.mjs';
import * as engine from './index.mjs';
import { readablePathGuard,workspacePathGuard } from '../../core/path-policy.mjs';
import { runTurn, nativeTools } from './index.mjs';
import { runManagedTask, resolveWorkMode } from '@kodax-ai/kodax/coding';
import { createCustomProvider, registerModelProvider, runWithProviderCredential } from '@kodax-ai/kodax/llm';

test('群聊回忆调研：正文里的 DSML 不能执行或发布，正规工具可核实本人工作',async t=>{
  const root=await mkdtemp(join(tmpdir(),'kbot-group-reply-'));
  const requests=[],events=[];
  let scenario='recover';
  const raw='<｜｜DSML｜｜ calls>\n<｜｜DSML｜｜ invoke name="bash">private-target</｜｜DSML｜｜ invoke>\n</｜｜DSML｜｜ calls>';
  const server=createServer(async(req,res)=>{
    const bytes=[];
    for await(const c of req) bytes.push(c);
    const body=JSON.parse(Buffer.concat(bytes));
    const routing=body.messages.some(m=>m.role==='system' && JSON.stringify(m.content).includes("为当前群"));
    if(!routing) requests.push(body);
    const frame=(delta,finish_reason=null)=>'data: '+JSON.stringify({choices:[{index:0,delta,finish_reason}]})+'\n\n';
    res.writeHead(200,{'content-type':'text/event-stream'});
    if(routing) res.write(frame({content:'{"members":[],"discussion":true}'}));
    else if(scenario==='seed') res.write(frame({content:'调研确认支持离线交付。'}));
    else if(scenario==='example') res.write(frame({content:'协议示例：\n```xml\n'+raw+'\n```'}));
    else if(scenario==='recover' && requests.length===2 || scenario==='after-tool' && requests.length===1) {
      res.end(frame({tool_calls:[{index:0,id:'w1',type:'function',function:{name:'inspect_work',arguments:'{"scope":"self"}'}}]})+
        frame({},'tool_calls')+'data: [DONE]\n\n');return;
    } else if(scenario==='recover' && requests.length===3) res.write(frame({content:'调研覆盖离线交付。'}));
    else for(const content of ['<','｜｜DS','ML｜｜ ',raw.slice('<｜｜DSML｜｜ '.length)]) res.write(frame({content}));
    res.end(frame({},'stop')+'data: [DONE]\n\n');
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const app=workbench({root,engine,emit:e=>events.push(e)});
  t.after(async()=>{await app.close();server.closeAllConnections();await new Promise(r=>server.close(r));await rm(root,{recursive:true,force:true,maxRetries:4});});
  const connection=app.saveConnection({name:'回环',protocol:'openai',model:'local',apiKey:'fixture-key',baseUrl:'http://127.0.0.1:'+server.address().port});
  const pm=app.saveBot({name:'产品经理',connection,mode:'ask-on-write'});
  const chat=app.createGroup({title:'协作群',members:[pm,'kbot']});
  const ask=text=>app.run({chat,actor:pm,text});
  scenario='seed';
  await app.run({chat,actor:pm,text:'请核对交付方式'});
  scenario='recover';requests.length=0;
  assert.equal(await ask('给大家介绍你之前做的调研'),'调研覆盖离线交付。');
  assert.equal(requests.length,3);
  assert.equal(requests[2].messages.at(-1).role,'tool');
  assert.match(requests[2].messages.at(-1).content,/支持离线交付/);
  assert.doesNotMatch(JSON.stringify(app.snapshot(chat).messages),/DSML|private-target/);
  assert.doesNotMatch(events.filter(e=>e.type==='text_delta').map(e=>e.text).join(''),/DSML|private-target/);
  scenario='repeat';requests.length=0;
  await assert.rejects(ask('再核对一下'),/工具调用格式/);
  assert.equal(requests.length,2);
  assert.match(app.snapshot(chat).messages.at(-1).body,/未完成.*工具调用格式/);
  scenario='after-tool';requests.length=0;
  await assert.rejects(ask('再次检查'),/工具调用格式/);
  assert.equal(requests.length,2);
  scenario='example';requests.length=0;
  assert.match(await ask('给一个协议代码示例'),/示例：[\s\S]*DSML/);
  assert.equal(requests.length,1);
});

test('rc.7 托管 Agent 并发连接、联网工具、思考及拒写', { timeout: 30000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'kbot-managed-probe-'));
  const roles = ['writer-a', 'writer-b'];
  const paths = roles.map((r) => join(root, r + '.txt'));
  const seen = new Map();
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks));
    const record = seen.get(body.model) || [];
    record.push({ credential: req.headers.authorization, tools: body.tools.map((t) => t.function.name) });
    seen.set(body.model, record);
    const frame = (delta, finish_reason) =>
      'data: ' + JSON.stringify({ choices: [{ index: 0, delta, finish_reason }] }) + '\n\n';
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(frame({ reasoning_content: 'fixture' }, null));
    if (record.length === 1) {
      res.write(
        frame(
          {
            tool_calls: [
              {
                index: 0,
                id: 'write-test',
                type: 'function',
                function: {
                  name: 'write',
                  arguments: JSON.stringify({ path: paths[roles.indexOf(body.model)], content: 'fixture' }),
                },
              },
            ],
          },
          null
        )
      );
      res.write(frame({}, 'tool_calls'));
    } else {
      res.write(frame({ content: '已结束' }, null));
      res.write(frame({}, 'stop'));
    }
    res.end('data: [DONE]\n\n');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const results = await Promise.allSettled(
      roles.map(async (name, i) => {
        const provider = createCustomProvider({
          name,
          model: name,
          protocol: 'openai',
          baseUrl: 'http://127.0.0.1:' + server.address().port + '/v1',
          apiKeyEnv: 'KBOT_FAKE_PROBE',
          reasoning: { efforts: ['medium'], default: 'medium' },
        });
        const detach = registerModelProvider(name, () => provider);
        let thought = false,
          blocked = false;
        try {
          const options = {
            provider: name,
            model: name,
            effort: 'medium',
            maxIter: 3,
            workMode: 'agent',
            context: {
              configHome: root,
              executionCwd: root,
              gitRoot: null,
              hostMemory: 'off',
              workModePolicy: 'intersect',
              agentProfile: { id: name, name, instructions: '根据授权完成任务。' },
              prompt: { kodaxGuidance: 'omit' },
              toolVisibilityPolicy: ({ name }) =>
                ['web_search', 'web_fetch', 'write', 'team_roster'].includes(name),
            },
            extensionRuntime: {
              listRunTools: () => [
                {
                  name: 'team_roster',
                  description: 'list colleagues',
                  inputSchema: { type: 'object', properties: {} },
                  capabilityId: 'team_roster',
                  sideEffect: 'readonly',
                  planModeAllowed: true,
                },
              ],
            },
            events: {
              onThinkingDelta: () => {
                thought = true;
              },
              beforeToolExecute: async (tool) => {
                blocked = tool === 'write';
                return false;
              },
            },
          };
          assert.equal(resolveWorkMode(options), 'agent');
          const result = await runWithProviderCredential(name, 'fake-' + name, () =>
            runManagedTask(options, '检查本地样例')
          );
          assert.equal(result.success, true);
          assert.equal(blocked, true);
          assert.equal(thought, true);
          for (const r of seen.get(name)) {
            assert.equal(r.credential, 'Bearer fake-' + name);
            assert.ok(r.tools.includes('team_roster'), r.tools.join(','));
            assert.ok(!r.tools.includes('spawn_agent') && !r.tools.includes('run_workflow'));
            assert.ok(r.tools.includes('web_search') && r.tools.includes('web_fetch'), r.tools.join(','));
          }
          await assert.rejects(access(paths[i]), { code: 'ENOENT' });
        } finally {
          detach();
        }
      })
    );
    for (const r of results) if (r.status === 'rejected') throw r.reason;
  } finally {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
    await rm(root, { recursive: true, force: true, maxRetries: 8 });
  }
});

test('Host blocks private SDK reads and writes and filters recursive search; normal edit uses the native SDK', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'kbot-scope-'));
  const workspace = join(root, 'work'),
    secret = join(root, 'auth.json'),
    file = join(workspace, 'memo.txt');
  await mkdir(workspace);
  await writeFile(secret, 'fixture-private-marker');
  await writeFile(file, 'edition one\nedition two');
  await link(secret, join(workspace, 'alias.txt'));
  await writeFile(join(workspace, 'ordinary.txt'), 'shared public text');
  await link(join(workspace, 'ordinary.txt'), join(workspace, 'ordinary-link.txt'));
  const context = { workspace, privatePaths: [secret], redact: (x) => x };
  const requests = [
    ['read', { path: secret }],
    ['read', { path: '../auth.json' }],
    ['write', { path: secret, content: 'changed' }],
    ['grep', { path: root, pattern: 'fixture-private-marker' }],
    ['glob', { path: root, pattern: '**/*.json' }],
    ['read', { path: join(workspace, 'ordinary-link.txt') }],
    ['grep', { path: workspace, pattern: 'edition two' }],
    ['edit', { path: file, old_string: 'edition one', new_string: 'edition three' }],
  ];
  let round = 0;
  const replies = [];
  const server = createServer(async (req, res) => {
    const bytes = [];
    for await (const data of req) bytes.push(data);
    const body = JSON.parse(Buffer.concat(bytes));
    if (round) replies.push(body.messages.at(-1).content);
    const call = requests[round++];
    const delta = call
      ? {
          tool_calls: [
            {
              index: 0,
              id: 't' + round,
              type: 'function',
              function: { name: call[0], arguments: JSON.stringify(call[1]) },
            },
          ],
        }
      : { content: 'done' };
    const frame = (delta, finish_reason) =>
      'data: ' + JSON.stringify({ choices: [{ delta, finish_reason, index: 0 }] }) + '\n\n';
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(frame(delta, null) + frame({}, call ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
    await rm(root, { recursive: true, force: true, maxRetries: 8 });
  });
  const completed = [];
  await runTurn({
    bot: { id: 'scope', name: '资料专员' },
    workspace,
    engineHome: join(root, 'engine'),
    assertHostPath:(path,write,recursive)=>workspacePathGuard(workspace,[secret,join(root,'engine')])(path,recursive),
    requestPermission:async()=>({type:'allow_once'}),
    assertPath: readablePathGuard(workspace, [secret, join(root, 'engine')]),
    connection: {
      id: 'scope',
      model: 'scope',
      protocol: 'openai',
      baseUrl: 'http://127.0.0.1:' + server.address().port,
      apiKey: 'fixture-only',
    },
    tools: nativeTools(context)
      .filter((t) => t.native)
      .map((t) => ({
        ...t,
        admit: async () => ({
          completed() {
            completed.push(t.name);
          },
          failed() {},
        }),
      })),
    messages: [{ role: 'user', content: '核对公开材料' }],
    signal: AbortSignal.timeout(15000),
  });
  assert.equal(replies.length, 8);
  assert.ok(replies.slice(0, 3).every((text) => /私有|相对路径/.test(text)));
  assert.doesNotMatch(replies[3], /alias\.txt|auth\.json/);
  assert.doesNotMatch(replies[4], /auth\.json/);
  assert.equal(await readFile(secret, 'utf8'), 'fixture-private-marker');
  assert.equal(await readFile(file, 'utf8'), 'edition three\nedition two');
  assert.match(replies[5], /shared public text/);
  assert.match(replies[6], /memo.txt/);
  assert.ok(completed.includes('edit'));
});

test('managed termination reports limits, interruption and redacted structured failures', () => {
  const redact = s => s.replaceAll('fixture-key', '[已隐藏]');
  for (const [result, expected] of [
    [{ limitReached: true }, /迭代上限/],
    [{ interrupted: true }, /中断/],
    [{ success: true, lastText: ' ' }, /未形成完整交付/],
    [{ failure: { errorClass: 'rate_limit', httpStatus: 429 } }, /限流.*429/],
    [{ failure: { httpStatus: 402 } }, /余额.*402/],
    [{ failure: { httpStatus: 429, upstreamCode: '1308', errorClass: 'rate_limit' } }, /配额.*429/],
    [{ failure: { safeMessage: '本机执行失败', detail: 'fixture-key' } }, /本机执行失败。\[已隐藏\]/],
  ]) assert.throws(() => completedText(result, redact), expected);
});

test('Windows native bash waits for the Bot decision, runs once on approval and redacts before the next model request',
  { skip: process.platform !== 'win32', timeout: 30000 }, async t => {
    const root = await mkdtemp(join(tmpdir(), 'kbot-shell-policy-'));
    const workspace = join(root, 'bots', 'kbot', 'workspace');
    const marker = join(workspace, 'marker.txt');
    const key = 'fake-shell-test-credential';
    const command = 'echo approved>>marker.txt && type output.txt';
    const replies = [], decisions = [];
    const server = createServer(async (req, res) => {
      const chunks = [];
      for await (const bytes of req) chunks.push(bytes);
      const last = JSON.parse(Buffer.concat(chunks)).messages.at(-1);
      const toolResult = last.role === 'tool';
      if (toolResult) replies.push(last.content);
      const delta = toolResult ? { content: 'done' } : { tool_calls: [{
        index: 0, id: 'shell-test', type: 'function',
        function: { name: 'bash', arguments: JSON.stringify({ command: last.content.split('\n')[0] === '只读' ? 'dir' : command }) },
      }] };
      const frame = (delta, finish_reason) => 'data: ' + JSON.stringify({ choices: [{ delta, finish_reason, index: 0 }] }) + '\n\n';
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(frame(delta, null) + frame({}, toolResult ? 'stop' : 'tool_calls') + 'data: [DONE]\n\n');
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    let allow = false;
    const app = workbench({ root, engine, emit(e) {
      if (e.type !== 'approval_needed') return;
      const card = app.snapshot().pending[0];
      decisions.push(card.detail.target);
      queueMicrotask(() => app.decide({ id: e.id, chat: e.chat, allow }));
    } });
    t.after(async () => {
      await app.close();
      server.closeAllConnections();
      await new Promise(done => server.close(done));
      await rm(root, { recursive: true, force: true, maxRetries: 8 });
    });
    const connection = app.saveConnection({ name: 'fixture', model: 'fixture', protocol: 'openai',
      baseUrl: 'http://127.0.0.1:' + server.address().port, apiKey: key });
    app.saveBot({ id: 'kbot', name: 'KBot', mode: 'ask-on-write', connection });
    await mkdir(workspace, { recursive: true });
    await writeFile(join(workspace, 'output.txt'), 'visible ' + key);
    await app.run({ chat: 'kbot', text: '首次' });
    assert.match(replies[0], /拒绝|cancelled/i);
    await assert.rejects(access(marker), { code: 'ENOENT' });
    allow = true;
    await app.run({ chat: 'kbot', text: '再次' });
    assert.deepEqual(decisions, [command, command]);
    assert.match(replies[1], /visible \[已隐藏\]/);
    assert.ok(!replies[1].includes(key));
    assert.equal((await readFile(marker, 'utf8')).trim(), 'approved');
    await app.run({ chat: 'kbot', text: '只读' });
    assert.match(replies[2], /marker\.txt/);
    assert.deepEqual(decisions, [command, command]);
});
