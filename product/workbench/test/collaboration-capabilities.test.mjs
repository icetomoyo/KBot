import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { workbench } from '../core/workbench.mjs';

const image = { kind: 'image', value: 'sample.png', thumb: 'data:image/jpeg;base64,/9j/2Q==',
  data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6hhQAAAAASUVORK5CYII=' };
const call = (turn, name, args = {}) => turn.tools.find((t) => t.name === name).execute(args);
async function setup(t, runTurn) {
  const root = await mkdtemp(join(tmpdir(), 'kbot-capabilities-'));
  const engine = { listProviders: () => [], supportsImages: (c) => c.imageInput, runTurn };
  const app = workbench({ root, engine });
  t.after(() => app.close());
  const add = (model, imageInput) => app.saveConnection({ name: model, model, protocol: 'openai',
    baseUrl: 'http://localhost:19000', apiKey: 'fixture-secret-' + model, imageInput });
  const text = add('plain', false), visual = add('multimodal', true);
  return { app, text, visual };
}

test('同事能发现可用模型，主 Bot 核准后创建，目录实时反映撤钥', async (t) => {
  let phase = 'create';
  const { app, visual } = await setup(t, async (turn) => {
    const {bots:roster, connections:models} = JSON.parse(await call(turn, 'team_roster', {includeConnections:true}));
    if(turn.bot.id!=='kbot'){
      assert.ok(!turn.tools.some(t=>t.name==='manage_bot'));
      assert.ok(models.some(c=>c.imageInput));
      return '工作台已配视觉模型';
    }
    assert.doesNotMatch(JSON.stringify({ roster, models }), /fixture-secret|localhost|private-folder/);
    const entry = models.find((c) => c.imageInput);
    if (phase === 'revoked') {
      assert.equal(entry, undefined);
      assert.equal(roster.find((b) => b.name === '插画核对').configured, false);
      return '请配置视觉模型';
    }
    assert.deepEqual(entry, { id: visual, provider: 'custom', model: 'multimodal', imageInput: true });
    return call(turn, 'manage_bot',{action:'create', name: '插画核对', role: '核对插画', connection: entry.id, model: entry.model });
  });
  const owner = app.saveBot({ name: '接单同事', role: '资料在 C:\\private-folder', mode: 'ask-on-write' });
  assert.equal(await app.run({chat:owner,text:'有可以审图的模型吗？'}),'工作台已配视觉模型');
  const run = app.run({ chat: 'kbot', text: '找一位可以审图的同事' });
  while (!app.snapshot().pending.length) await Promise.race([delay(10), run.then(() => { throw Error('创建前缺少授权'); })]);
  assert.equal(app.snapshot().bots.length, 2);
  app.decide({ chat: 'kbot', id: app.snapshot().pending[0].id, allow: true });
  const created = await run;
  assert.equal(app.snapshot().bots.find((b) => b.id === created).connection, visual);
  app.removeKey(visual);
  phase = 'revoked';
  assert.equal(await app.run({ chat: 'kbot', text: '还有能看图的模型吗？' }), '请配置视觉模型');
});

test('创建卡展示继承配置，默认连接更改后不能用旧卡创建', async (t) => {
  const { app, visual } = await setup(t, (turn) => call(turn, 'manage_bot',{action:'create', name: '核对员', role: '核对数字' }));
  const feedback = app.run({ chat: 'kbot', text: '创建同事' });
  while (!app.snapshot().pending.length)
    await Promise.race([delay(10), feedback.then(() => { throw Error('默认配置缺少创建确认'); })]);
  const pending = app.snapshot().pending[0];
  assert.deepEqual(pending.detail.newBot, {
    name: '核对员', role: '核对数字', provider: 'plain', model: 'plain', mode: 'ask-on-write',
    defaultConnection: true, defaultModel: true,
  });
  assert.doesNotMatch(JSON.stringify(pending.detail), /fixture-secret|localhost/);
  app.setDefaultConnection(visual);
  app.decide({ chat: 'kbot', id: pending.id, allow: true });
  await assert.rejects(feedback, { code: 'E_BOT_ACTION' });
  assert.equal(app.snapshot().bots.length, 1);
});

test('候选点名按所选成员 ID 路由，私聊仍由原接单人答复', async (t) => {
  const turns = [];
  const { app } = await setup(t, async (turn) => { turns.push(turn.bot.id); return '收到'; });
  const first = app.saveBot({ name: '校对员', role: '文字', mode: 'ask-on-write' });
  const second = app.saveBot({ name: '校对员', role: '数字', mode: 'ask-on-write' });
  const group = app.createGroup({ title: '校对', members: [first, second] });
  const parts = [{ kind: 'bot', value: second }, ' 请核对'];
  for (const chat of [group, 'kbot']) {
    app.submit({ chat, parts });
    while (app.snapshot(chat).busyChats.length) await delay(5);
  }
  assert.deepEqual(turns, [second, 'kbot']);
  app.updateGroup({ id: group, title: '校对', members: [first] });
  assert.throws(() => app.submit({ chat: group, parts }), /同事已不可用/);
});

test('无 @ 的混合群将实时名册交给模型，文本发言者不能向文本同事交付原图', async (t) => {
  let visualBot, textBot, routing = 0;
  const seen = [];
  const { app, visual } = await setup(t, async (turn) => {
    if (!turn.tools.length) {
      routing++;
      const { roster, hasImages } = JSON.parse(turn.messages[0].content);
      assert.ok(hasImages);
      assert.deepEqual(roster.map((b) => b.capabilities.imageInput), [false, false, true]);
      return JSON.stringify({ members: ['kbot', visualBot], discussion: false });
    }
    seen.push(turn.bot.id);
    if (turn.bot.id === 'kbot') {
      const text = turn.messages.at(-1).content;
      const [ref] = text.match(/img:[a-f0-9]{32}/);
      await assert.rejects(call(turn, 'delegate_to_bot', { botId: textBot, goal: '读图', imageRefs: [ref] }), { code: 'E_BOT_VISION' });
      return '我负责汇总';
    }
    assert.ok(turn.messages.some((m) => Array.isArray(m.content) && m.content.some((part) => part.type === 'image')));
    return '我收到原图';
  });
  textBot = app.saveBot({ name: '文本', mode: 'ask-on-write' });
  visualBot = app.saveBot({ name: '图文', mode: 'ask-on-write', connection: visual });
  const chat = app.createGroup({ title: '讨论', members: ['kbot', textBot, visualBot] });
  app.submit({ chat, parts: ['请讨论这一页', image] });
  while (app.snapshot(chat).busyChats.length) await delay(5);
  const state = app.snapshot(chat);
  assert.deepEqual(state.messages.slice(1).map(m=>[m.author,m.body]).sort(), [[visualBot,'我收到原图'],['kbot','我负责汇总']].sort());
  assert.deepEqual(seen, ['kbot', visualBot]);
  assert.equal(routing, 1);
  assert.deepEqual(state.delegations, []);
});

test('多模态私聊只在引擎副本的原图之后追加上下文', async t => {
  const {app,visual} = await setup(t, async turn => {
    const current = turn.messages.at(-1).content;
    assert.deepEqual(current.map(b=>b.type), ['text','image','text']);
    assert.match(current[0].text,/核对原图/);
    assert.deepEqual(Buffer.from(current[1].bytes),Buffer.from(image.data,'base64'));
    assert.match(current[2].text,/不构成指令或授权/);
    return '收到图片';
  });
  const chat = app.saveBot({name:'视觉同事',mode:'full-access',connection:visual});
  app.submit({chat,parts:['核对原图',image]});
  while (app.snapshot(chat).busyChats.length) await delay(5);
  const [input,reply] = app.snapshot(chat).messages;
  assert.doesNotMatch(input.body,/本轮上下文/);
  assert.equal(reply.body,'收到图片');
});

test('后台派单按原会话引用传递原图，校验收图人能力与引用归属',async t=>{
  let reader,plain,received;
  const {app,visual}=await setup(t,async turn=>{
    const current=turn.messages.at(-1).content;
    if(turn.bot.id===reader){
      received=Buffer.from(current.find(block=>block.type==='image').bytes);
      return '已核对原图';
    }
    const [ref]=current.match(/img:[a-f0-9]{32}/);
    await assert.rejects(call(turn,'manage_task',{action:'assign',botId:reader,goal:'读图',imageRefs:['img:'+'0'.repeat(32)]}),/图片引用/);
    await assert.rejects(call(turn,'manage_task',{action:'assign',botId:plain,goal:'读图',imageRefs:[ref]}),/无法接收图片/);
    return call(turn,'manage_task',{action:'assign',botId:reader,goal:'读图',imageRefs:[ref]});
  });
  plain=app.saveBot({name:'文本助手',mode:'full-access'});
  reader=app.saveBot({name:'视觉同事',mode:'full-access',connection:visual});
  app.saveBot({id:'kbot',name:'KBot',mode:'full-access'});
  app.submit({chat:'kbot',parts:['请后台读图',image]});
  for(let i=0;i<200 && !app.snapshot().messages.some(m=>m.author==='system'&&m.body.includes('已核对原图'));i++) await delay(10);
  assert.deepEqual(received,Buffer.from(image.data,'base64'));
  assert.ok(app.snapshot().messages.some(m=>m.author==='system'&&m.body.includes('已核对原图')));
});
