import {discoverSkillCatalog,prepareSkillManifest} from '../engines/kodax/skills.mjs';
import { fixtureTools } from './fixture-tools.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, writeFile, rm } from 'node:fs/promises';
import JSZip from 'jszip';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { workbench } from '../core/workbench.mjs';
import {validate} from '../core/validate-integrations.mjs';
import {loadEngines} from '../engines/registry.mjs';
import { JSDOM } from 'jsdom';
import { createRichRenderer } from '../desktop/markdown.mjs';
import { webLink } from '../desktop/web-link.mjs';

async function fixture(t, runTurn, options = {}) {
  const root = await mkdtemp(join(tmpdir(), 'kbot-daily-'));
  const {skillAdapter,...hostOptions}=options;
  const app = workbench({ root, engine: { nativeTools: fixtureTools, runTurn, listProviders: () => [], ...skillAdapter }, ...hostOptions });
  t.after(async () => {
    app.close();
    await rm(root, { recursive: true, force: true });
  });
  const connect = (name) =>
    app.saveConnection({
      name,
      model: name,
      protocol: 'openai',
      baseUrl: 'http://localhost/v1',
      apiKey: 'key-' + name,
    });
  return { app, root, connect };
}

test('侧栏混排私聊和群聊，按最后消息排序，置顶随档案保留',async t=>{
  const root=await mkdtemp(join(tmpdir(),'kbot-sidebar-'));
  const open=()=>workbench({root,engine:{listProviders:()=>[],runTurn:async()=>'收到'}});
  let app=open();
  t.after(async()=>{app.close();await rm(root,{recursive:true,force:true});});
  const colleague=app.saveBot({name:'同事',mode:'ask-on-write'});
  const group=app.createGroup({title:'工作群',members:[colleague,'kbot']});
  const empty=app.saveBot({name:'未聊天',mode:'ask-on-write'});
  const rows=()=>app.snapshot().chats.filter(c=>c.id!=='kbot');
  app.saveConnection({name:'本地测试',model:'stub',protocol:'openai',baseUrl:'http://localhost',apiKey:'test'});
  await app.run({chat:group,actor:colleague,text:'第一条'});
  await app.run({chat:colleague,text:'第二条'});
  app.snapshot(group);
  assert.deepEqual(rows().map(c=>c.id),[colleague,group,empty]);
  for(const id of [group,colleague]) app.setChatPinned({id,pinned:true});
  app.close();app=open();
  assert.deepEqual(rows().filter(c=>c.pinned).map(c=>c.id),[colleague,group]);
  app.setChatPinned({id:colleague,pinned:false});
  await app.clearChat(colleague);
  assert.equal(rows()[0].id,group);
  assert.equal(rows().find(c=>c.id===colleague).lastMessageAt,null);
  await app.deleteGroup(group);
  assert.equal(rows().some(c=>c.pinned),false);
});

test('消息排版保留 Markdown、静态 HTML 与公开网页链接，原文不能创建交互控件', () => {
  const { window } = new JSDOM();
  const renderMarkdown = createRichRenderer(window);
  const tick = String.fromCharCode(96),
    fence = tick.repeat(3);
  const doc = renderMarkdown(
    [
      '# 标题',
      '**粗体** *斜体* ' + tick + 'code' + tick,
      '',
      '- 一',
      '- 二',
      '',
      '| a | b |',
      '|---|---|',
      '| 1 | 2 |',
      '',
      '<details open><summary>来源</summary><mark>原文</mark></details>',
      '',
      '<iframe src="/sample"></iframe><button>伪按钮</button>',
      '',
      '[网站](https://example.org)',
      '![图片](https://example.org/img)',
      '- [x] 已核对',
      '',
      fence + 'html',
      '<sample> &',
      fence,
    ].join('\n')
  );
  for (const tag of ['h1', 'strong', 'em', 'ul', 'table', 'code', 'details[open] > summary','mark','.task-item'])
    assert.ok(doc.querySelector(tag), tag);
  assert.equal(doc.querySelector('pre code').textContent.trim(), '<sample> &');
  assert.equal(doc.querySelectorAll('button').length, 1);
  assert.ok(doc.querySelector('button.copy-code'));
  assert.equal(doc.querySelector('a').href, 'https://example.org/');
  assert.equal(doc.querySelector('iframe,img'), null);
  const report = renderMarkdown('<h2 id="settings" style="display:none">摘要</h2><p class="copy-code" onclick="unused()">结论</p><a href="file:///tmp/test">本机</a><form>样例</form>', {html:true});
  assert.equal(report.querySelector('h2').textContent, '摘要');
  assert.equal(report.querySelector('[id],[style],[class],[onclick],form,a'), null);
  for (const blocked of ['file:///local','//example.org','javascript:void(0)','https://user:pass@example.org'])
    assert.equal(webLink(blocked), null);
  window.close();
});

test('交付 Markdown 单独识别公式，保留普通金额与示例代码',()=>{
  const {window} = new JSDOM();
  const render = createRichRenderer(window);
  const text = '预算 $500 至 $600。\n\n比例 $a_1 / b$ 与公式：\n\n$$\nx^2\n$$\n\n`$原样$`';
  const report = render(text,{report:true});
  assert.equal(report.querySelector('code[title="tex-inline"]').textContent,'a_1 / b');
  assert.equal(report.querySelector('code[title="tex-block"]').textContent.trim(),'x^2');
  assert.equal(report.querySelectorAll('code[title^="tex-"]').length,2);
  assert.match(report.textContent,/预算 \$500 至 \$600/);
  assert.equal(render(text).querySelector('code[title^="tex-"]'),null);
  window.close();
});

test('连接检查只发送一次；失败脱敏，独立裁判与执行连接分离，移除后回落', async (t) => {
  const calls = [];
  let fail = false;
  const { root, app, connect } = await fixture(t, async (turn) => {
    calls.push([turn.connection.model, !!turn.singleRequest]);
    if (turn.singleRequest) {
      assert.equal(turn.tools.length, 0);
      assert.equal(turn.messages.length, 1);
      if (fail) throw Error('拒绝 ' + turn.connection.apiKey);
      return 'OK';
    }
    if (!turn.tools.length) return '{"decision":"allow"}';
    return turn.tools
      .find((x) => x.name === 'write_file')
      .execute({ path: join(root, 'output.md'), content: 'ok' });
  });
  const actor = connect('actor'),
    judge = connect('judge');
  assert.match(await app.testConnection(actor), /已连接/);
  fail = true;
  await assert.rejects(app.testConnection(actor), { message: '拒绝 [已隐藏]' });
  app.saveBot({ id: 'kbot', name: 'KBot', connection: actor, mode: 'auto[llm]' });
  app.setJudge(judge);
  async function approved(text){
    const result=app.run({chat:'kbot',text});
    while(!app.snapshot().pending.length)await new Promise(r=>setTimeout(r,5));
    app.decide({id:app.snapshot().pending[0].id,chat:'kbot',allow:true});return result;
  }
  await approved('写一份');
  assert.equal(app.snapshot().judgeConnection, judge);
  app.removeConnection(judge);
  await approved('再写一份');
  assert.deepEqual(calls, [
    ['actor', true],
    ['actor', true],
    ['actor', false],
    ['actor', false],
  ]);
});

test('测试未保存的连接会脱敏，改地址必须重输凭据，试连不会更改已保存的连接', async (t) => {
  const { app, connect } = await fixture(t, async ({ connection }) => {
    throw Error('服务拒绝 ' + connection.apiKey);
  });
  const id = connect('old');
  const draft = {
    name: '新连接',
    model: 'writer',
    protocol: 'openai',
    baseUrl: 'https://example.invalid/v1',
  };
  await assert.rejects(app.testConnection({ ...draft, id }), /重新输入/);
  await assert.rejects(app.testConnection({ ...draft, apiKey: 'temporary-key' }), {
    message: '服务拒绝 [已隐藏]',
  });
  assert.deepEqual(
    app.snapshot().connections.map((c) => c.model),
    ['old']
  );
});

test('群成员与职责联动，私聊可归档恢复，清空只作用于所选对话', async (t) => {
  const { app, connect } = await fixture(t, async () => '已收到');
  connect('common');
  const colleague = app.saveBot({ name: '编辑', mode: 'ask-on-write' });
  const group = app.createGroup({ title: '协作', members: [colleague, 'kbot'] });
  const duty = await app.createDuty({ chat: group, bot: colleague, goal: '跟进' });
  await app.run({ chat: colleague, text: '私聊' });
  await app.run({ chat: group, actor: colleague, text: '群消息' });
  app.updateGroup({ id: group, title: '编辑群', members: ['kbot'] });
  assert.deepEqual(app.snapshot().chats.find((c) => c.title === '编辑群').members, ['kbot']);
  assert.equal(app.snapshot(group).duties[0].enabled, 0);
  assert.throws(() => app.runDuty(duty), /成员关系/);
  app.updateGroup({ id: group, title: '编辑群', members: ['kbot', colleague] });
  assert.throws(() => app.archiveBot('kbot'), /不能归档/);
  app.archiveBot(colleague);
  assert.deepEqual(
    app.snapshot().archived.map((x) => x.id),
    [colleague]
  );
  assert.deepEqual(app.snapshot().chats.find((c) => c.id === group).members, ['kbot']);
  app.restoreBot(colleague);
  assert.equal(app.snapshot(colleague).messages.length, 2);
  app.clearChat(colleague);
  assert.equal(app.snapshot(colleague).messages.length, 0);
  assert.equal(app.snapshot(group).messages.length, 2);
  app.deleteGroup(group);
  assert.ok(!app.snapshot().chats.some((c) => c.id === group));
  assert.equal(app.snapshot(group).duties.length, 0);
});

test('手动试跑暂停的职责只执行一次，沿用原定期，删除后不再触发', async (t) => {
  let count = 0,
    now = Date.now();
  const { app, connect } = await fixture(
    t,
    async () => {
      count++;
      return '[静默]';
    },
    { clock: () => now }
  );
  connect('routine');
  const id = await app.createDuty({ bot: 'kbot', chat: 'kbot', goal: '检查新资料', seconds: 20 });
  const due = app.snapshot().duties[0].due;
  app.toggleDuty({ id, enabled: false });
  await app.runDuty(id);
  const d = app.snapshot().duties[0];
  assert.equal(count, 1);
  assert.equal(d.enabled, 0);
  assert.equal(d.due, due);
  assert.equal(d.state, '已暂停');
  app.toggleDuty({ id, enabled: true });
  app.deleteDuty(id);
  now += 30000;
  await app.tick();
  assert.equal(count, 1);
  assert.equal(app.snapshot().duties.length, 0);
});

test('MCP 请求头和子进程变量独立存储，更新保留掩码、换址须重填，删除清理凭据', async (t) => {
  let resolved;
  const extras = {
    validate,
    tools: async ({ settings }) => {
      resolved = settings;
      return [];
    },
  };
  const { root, app, connect } = await fixture(t, async () => '收到', { extras });
  connect('local');
  const remote = 'demo-header-secret',
    local = 'demo-stdio-secret',
    url = 'https://example.org/mcp';
  app.changeIntegration({
    section: 'servers',
    name: 'docs',
    value: { type: 'http', url, headers: { Authorization: 'Bearer ' + remote } },
  });
  app.changeIntegration({
    section: 'servers',
    name: 'fs',
    value: { type: 'stdio', command: 'node', env: { MCP_TEST_KEY: local } },
  });
  const publicConfig = app.snapshot().integrations;
  assert.deepEqual(publicConfig.servers.docs.headers, { Authorization: '' });
  assert.deepEqual(publicConfig.servers.fs.env, { MCP_TEST_KEY: '' });
  app.saveIntegrations(publicConfig);
  assert.throws(
    () =>
      app.changeIntegration({
        section: 'servers',
        name: 'docs',
        original: 'docs',
        value: { ...publicConfig.servers.docs, url: url + '/new' },
      }),
    /重新填写/
  );
  await app.setBotCapabilities({botId:'kbot',kind:'mcp',enabledNames:['docs','fs']});
  await app.run({ chat: 'kbot', text: '查看' });
  assert.equal(resolved.servers.docs.headers.Authorization, 'Bearer ' + remote);
  assert.equal(resolved.servers.fs.env.MCP_TEST_KEY, local);
  const saved = () => readFile(join(root, 'auth.json'), 'utf8');
  const keys = await saved();
  const db = new DatabaseSync(join(root, 'workbench.sqlite'), { readOnly: true });
  try {
    const sqlite = JSON.stringify(db.prepare('SELECT * FROM settings').all());
    for (const secret of [remote, local]) {
      assert.ok(keys.includes(secret));
      assert.ok(!sqlite.includes(secret));
      assert.ok(!JSON.stringify(app.snapshot()).includes(secret));
      assert.equal(app.redact(secret), '[已隐藏]');
    }
  } finally {
    db.close();
  }
  app.changeIntegration({ section: 'servers', name: 'docs', remove: true });
  assert.ok(!(await saved()).includes(remote));
  assert.ok((await saved()).includes(local));
});

test('查找资料直接读取，局部编辑须经写入许可；撤回不改文件', async (t) => {
  let allow = false,
    approvals = 0;
  const { root, app, connect } = await fixture(
    t,
    async (turn) => {
      const file = join(root, 'notes.md');
      const use = (name, args) => turn.tools.find((t) => t.name === name).execute(args);
      assert.match(await use('search_files', { path: root, query: 'notes.md' }), /notes\.md/);
      return use('edit_file', { path: file, oldText: '旧段', newText: '新段' });
    },
    {
      emit: (e) => {
        if (e.type === 'approval_needed') {
          approvals++;
          queueMicrotask(() => app.decide({ id: e.id, chat: e.chat, allow }));
        }
      },
    }
  );
  connect('tools');
  const file = join(root, 'notes.md');
  await writeFile(file, '旧段');
  await app.run({ chat: 'kbot', text: '编辑' });
  assert.equal(await readFile(file, 'utf8'), '旧段');
  allow = true;
  await app.run({ chat: 'kbot', text: '确认' });
  assert.equal(await readFile(file, 'utf8'), '新段');
  assert.equal(approvals, 2);
});

test('远端 MCP 的已存请求头随 SDK 请求送达，返回内容里的凭据被遮住', async (t) => {
  const secret = 'sample-mcp-token',
    headers = [];
  const server = createServer(async (req, res) => {
    if (req.method !== 'POST') {
      res.writeHead(405).end();
      return;
    }
    headers.push(req.headers.authorization);
    const chunks = [];
    for await (const part of req) chunks.push(part);
    const message = JSON.parse(Buffer.concat(chunks));
    if (message.id === undefined) {
      res.writeHead(202).end();
      return;
    }
    const result =
      message.method === 'initialize'
        ? {
            protocolVersion: message.params.protocolVersion,
            capabilities: { tools: {} },
            serverInfo: { name: 'local', version: '1' },
          }
        : { tools: [{ name: 'lookup', description: secret, inputSchema: { type: 'object' } }] };
    res
      .writeHead(200, { 'Content-Type': 'application/json' })
      .end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }));
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const root=await mkdtemp(join(tmpdir(),'kbot-mcp-header-'));
  const app=workbench({root,engines:await loadEngines(root)});
  t.after(async()=>{
    await app.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));
    await rm(root,{recursive:true,force:true,maxRetries:5});
  });
  await app.ready;
  await app.changeIntegration({
    section: 'servers',
    name: 'remote',
    value: {
      type: 'streamable-http',
      url: 'http://127.0.0.1:' + server.address().port + '/mcp',
      headers: { Authorization: 'Bearer ' + secret },
    },
  });
  const response=JSON.stringify(await app.mcpTools({server:'remote',refresh:true}));
  assert.match(response, /lookup/);
  assert.ok(!response.includes(secret));
  assert.ok(headers.length >= 2);
  assert.ok(headers.every((h) => h === 'Bearer ' + secret));
});

test('技能文件夹与套一层目录的 ZIP 安装完整资源，重名与无入口保留原安装，移除只清理副本',async t=>{
  const {root,app,connect}=await fixture(t,async turn=>{
    const folder=turn.skills.find(s=>s.name==='review').path;
    const doc=await turn.tools.find(t=>t.name==='read_file').execute({path:join(folder,'references','guide.md')});
    return JSON.parse(doc).text;
  },{skillAdapter:{discoverSkillCatalog,prepareSkillManifest}});
  connect('local');
  const dir=join(root,'review');
  await mkdir(dir);
  await assert.rejects(app.installSkill(dir),/SKILL.md/);
  await writeFile(join(dir,'SKILL.md'),'检查 references/guide.md');
  await mkdir(join(dir,'references'));
  await writeFile(join(dir,'references','guide.md'),'第一版指南');
  assert.equal(await app.installSkill(dir),'review');
  const first=(await app.desktopSnapshot()).skills.find(s=>s.name==='review').entryPath;
  assert.notEqual(first,join(dir,'SKILL.md'));
  await app.setSkillEnabled({botId:'kbot',name:'review',enabled:true});
  const reply=await app.run({chat:'kbot',text:'使用 review'});
  assert.equal(reply,'第一版指南');
  assert.equal(await readFile(join(dirname(first),'references','guide.md'),'utf8'),'第一版指南');
  const zip=new JSZip();
  zip.file('wrapper/SKILL.md','---\nname: review\n---\n使用模板');
  zip.file('wrapper/templates/note.txt','表格模板');
  const archive=join(root,'release.zip');
  await writeFile(archive,await zip.generateAsync({type:'nodebuffer'}));
  await assert.rejects(app.installSkill(archive),/同名/);
  assert.deepEqual(await readdir(join(root,'skills')),[basename(dirname(first))]);
  await app.changeIntegration({section:'skills',name:'review',remove:true});
  assert.ok(await readFile(join(dir,'SKILL.md'),'utf8'));
  assert.deepEqual(await readdir(join(root,'skills')),[]);
  assert.equal(await app.installSkill(archive),'review');
  const second=(await app.desktopSnapshot()).skills.find(s=>s.name==='review').entryPath;
  await rm(archive);
  assert.equal(await readFile(join(dirname(second),'templates','note.txt'),'utf8'),'表格模板');
});

test('MCP 标准 JSON 批量添加，重名时整批回滚，凭据只在 Host 解析',async t=>{
  const {app}=await fixture(t,async()=>'ok',{});
  const remote={url:'https://example.org/mcp',headers:{Authorization:'Bearer local-demo-key'}};
  app.importMcp({mcpServers:{docs:remote,local:{command:'node',args:['server.js']}}});
  const visible=app.snapshot().integrations.servers;
  assert.deepEqual(visible.docs,{...remote,type:'http',headers:{Authorization:''}});
  assert.equal(app.redact('Bearer local-demo-key'),'[已隐藏]');
  assert.throws(()=>app.importMcp({mcpServers:{extra:remote,docs:remote}}),/已存在/);
  assert.deepEqual(app.snapshot().integrations.servers,visible);
});
