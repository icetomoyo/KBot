import {discoverSkillCatalog,prepareSkillManifest} from '../engines/kodax/skills.mjs';
import { fixtureTools } from './fixture-tools.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, writeFile, rm, symlink } from 'node:fs/promises';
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
  app.setChatPinned({id:colleague,pinned:true});
  await app.archiveBot(colleague);
  const [archived]=app.snapshot(colleague).archived;
  assert.equal(archived.messageCount,2);
  assert.ok(archived.archivedAt>0);
  assert.equal(archived.role,'');
  const previousGroups=[{id:group,title:'编辑群'}];
  assert.deepEqual(archived.previousGroups,previousGroups);
  assert.deepEqual(app.snapshot().chats.find((c) => c.id === group).members, ['kbot']);
  assert.deepEqual(app.restoreBot(colleague),{id:colleague,name:'编辑',pausedDutyCount:1,previousGroups});
  assert.equal(app.snapshot().chats.find(c=>c.id===colleague).pinned,false);
  assert.equal(app.snapshot(colleague).messages.length, 2);
  app.clearChat(colleague);
  assert.equal(app.snapshot(colleague).messages.length, 0);
  assert.equal(app.snapshot(group).messages.length, 2);
  app.deleteGroup(group);
  assert.ok(!app.snapshot().chats.some((c) => c.id === group));
  assert.equal(app.snapshot(group).duties.length, 0);
});

test('永久删除归档同事清除私聊、职责与记忆，保留群历史、用量及本机工作区',async t=>{
  const resets=[];
  const {app,connect,root}=await fixture(t,async turn=>{
    if(turn.lightweight) return JSON.stringify({members:JSON.parse(turn.messages[0].content).fixed,discussion:false});
    turn.onEvent({type:'usage',inputTokens:10});
    return '核对完毕';
  },{skillAdapter:{resetSession:key=>resets.push(key)}});
  connect('common');
  const id=app.saveBot({name:'编辑',mode:'full-access'});
  const group=app.createGroup({title:'编辑组',members:[id,'kbot'],owner:id,charter:'由编辑跟进'});
  await assert.rejects(async()=>app.deleteBot({id:'kbot'}),/常驻主 Bot/);
  await assert.rejects(async()=>app.deleteBot({id}),/归档/);
  await app.createDuty({bot:id,chat:group,goal:'跟进稿件'});
  app.saveMemory({bot:id,topic:'稿件',content:'核对来源'});
  await app.run({chat:id,text:'私聊任务'});
  await app.run({chat:group,actor:id,text:'群内任务'});
  const file=join(root,'bots',id,'保留.txt');
  await mkdir(dirname(file),{recursive:true});
  await writeFile(file,'原稿');
  await app.archiveBot(id);
  resets.length=0;
  assert.deepEqual(await app.deleteBot({id}),{id,name:'编辑',workspaceDeleted:false});
  assert.deepEqual(resets,[{botId:id}]);
  const state=await app.desktopSnapshot(group);
  assert.equal(state.deletedBotNames[id],'编辑');
  assert.equal(state.archived.length,0);
  assert.equal(state.profileDuties.some(d=>d.bot===id),false);
  assert.equal(Object.hasOwn(state.enabledSkills,id),false);
  assert.deepEqual(app.listMemories(id),[]);
  assert.equal(app.snapshot(id).messages.length,0);
  assert.equal(app.searchMessages({query:'私聊任务'}).length,0);
  assert.equal(app.searchMessages({query:'核对完毕',chatId:group})[0].authorName,'编辑');
  assert.equal(app.usageSummary().byBot.find(b=>b.bot===id).name,'编辑');
  assert.ok(app.usageSummary().byBot.find(b=>b.bot===id).inputTokens>=20);
  assert.equal(state.chats.find(c=>c.id===group).owner,'kbot');
  assert.equal(await readFile(file,'utf8'),'原稿');
});

test('明确勾选工作区清理时仅删除本同事目录，拒绝指向目录外的工作区链接',async t=>{
  const {app,root}=await fixture(t,async()=>'收到');
  const id=app.saveBot({name:'可删除',mode:'full-access'});
  const linked=app.saveBot({name:'目录链接',mode:'full-access'});
  const workspace=join(root,'bots',id);
  const outside=join(root,'模拟外部目录');
  await mkdir(workspace,{recursive:true});
  await mkdir(outside);
  await writeFile(join(workspace,'草稿.txt'),'draft');
  await writeFile(join(outside,'保留.txt'),'keep');
  await symlink(outside,join(workspace,'外部链接'),'junction');
  await symlink(outside,join(root,'bots',linked),'junction');
  await app.archiveBot(id);
  await app.archiveBot(linked);
  assert.equal(await app.archivedWorkspaceBytes(id),5);
  assert.deepEqual(await app.deleteBot({id,deleteWorkspace:true}),{id,name:'可删除',workspaceDeleted:true});
  assert.ok(!(await readdir(join(root,'bots'))).includes(id));
  await assert.rejects(app.deleteBot({id:linked,deleteWorkspace:true}),/工作区/);
  assert.equal(app.snapshot().archived[0].id,linked);
  assert.equal(await readFile(join(outside,'保留.txt'),'utf8'),'keep');
});

test('工作中的同事不能归档或删除，归档历史只读直至恢复',async t=>{
  const entered=Promise.withResolvers(),finished=Promise.withResolvers();
  const {app,connect}=await fixture(t,async()=>{entered.resolve();await finished.promise;return '已完成';});
  connect('common');
  const id=app.saveBot({name:'编辑',mode:'full-access'});
  const run=app.run({chat:id,text:'保留这项工作'});
  try {
    await entered.promise;
    assert.throws(()=>app.archiveBot(id),/停止|工作/);
    await assert.rejects(app.deleteBot({id}),/停止|工作/);
  } finally {finished.resolve();await run;}
  await app.archiveBot(id);
  await assert.rejects(async()=>app.clearChat(id),/归档/);
  await assert.rejects(app.startNewTopic(id),/归档/);
  assert.equal(app.snapshot(id).messages.length,2);
  assert.deepEqual(app.snapshot(id).checkpoints,[]);
});

test('旧版归档同事升级并重开后仍可恢复，未知归档时间和退群记录不补造',async t=>{
  const root=await mkdtemp(join(tmpdir(),'kbot-legacy-archive-'));
  const resets=[];
  const open=()=>workbench({root,engine:{listProviders:()=>[],runTurn:async()=>'收到',resetSession:key=>resets.push(key)}});
  let app=open();
  t.after(async()=>{await app.close();await rm(root,{recursive:true,force:true});});
  const id=app.saveBot({name:'旧同事',mode:'full-access'});
  const bound=app.saveBot({name:'已有引擎绑定',mode:'full-access'});
  app.setChatPinned({id,pinned:true});
  await app.close();
  const legacy=new DatabaseSync(join(root,'workbench.sqlite'));
  try {
    legacy.exec('DROP TABLE archived_bots; CREATE TABLE archived_bots(id TEXT PRIMARY KEY REFERENCES bots(id))');
    legacy.prepare('INSERT INTO archived_bots VALUES(?)').run(id);
    legacy.prepare('INSERT INTO archived_bots VALUES(?)').run(bound);
    legacy.prepare('INSERT INTO kodax_sessions VALUES(?,?)').run(bound,'legacy-session');
  } finally {legacy.close();}
  app=open();
  assert.equal(app.snapshot().archived[0].archivedAt,null);
  await app.close();app=open();
  assert.deepEqual(app.restoreBot(id),{id,name:'旧同事',pausedDutyCount:0,previousGroups:[]});
  assert.equal(app.snapshot().chats.find(c=>c.id===id).pinned,false);
  await app.deleteBot({id:bound});
  assert.deepEqual(resets,[{botId:bound,root,sessionId:'legacy-session'}]);
});

test('归档只读历史与消息数在重开后仍包含当前分支回执',async t=>{
  const root=await mkdtemp(join(tmpdir(),'kbot-archived-receipt-'));
  const open=()=>workbench({root,engine:{listProviders:()=>[],runTurn:()=>'收到'}});
  let app=open();
  t.after(async()=>{await app.close();await rm(root,{recursive:true,force:true});});
  const id=app.saveBot({name:'有分支的同事'});
  await app.close();
  const db=new DatabaseSync(join(root,'workbench.sqlite'));
  try {
    db.prepare('INSERT INTO kodax_sessions VALUES(?,?)').run(id,'selected');
    for(const [session,body] of [['other','别的会话回执'],['selected','当前回执']]){
      const seq=db.prepare('INSERT INTO messages(chat,author,body,stamp) VALUES(?,?,?,1)').run(id,'user',body).lastInsertRowid;
      db.prepare('INSERT INTO branch_receipts VALUES(?,?,NULL)').run(seq,session);
    }
  } finally {db.close();}
  app=open();
  assert.deepEqual(app.snapshot(id).messages.map(m=>m.body),['当前回执']);
  await app.archiveBot(id);
  await app.close();app=open();
  const state=app.snapshot(id);
  assert.deepEqual(state.messages.map(m=>m.body),['当前回执']);
  assert.equal(state.archived.find(bot=>bot.id===id).messageCount,1);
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
