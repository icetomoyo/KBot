import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

// Opt-in: two ordinary messages sent in a fresh Electron profile using a configured provider.
export async function verifyManagedDesktop(ev, root) {
  const call = (op, args) => ev('window.kbot.call(' + JSON.stringify(op) + ',' + JSON.stringify(args) + ')');
  const id = await call('saveConnection', { builtin: 'deepseek', useEnvironment: true });
  const primary = (await call('snapshot', 'kbot')).bots.find((b) => b.id === 'kbot');
  await call('saveBot', { ...primary, connection: id, model: 'deepseek-flash', mode: 'ask-on-write' });
  await ev("document.getElementById('primaryBot').click()");
  for (let i = 0; i < 60 && (await ev("document.getElementById('send').disabled")); i++) await delay(100);
  assert.equal(await ev("document.getElementById('send').disabled"), false, '配置模型后应可发送');
  await ev(
    "window.acceptanceActivity=[];window.kbot.on(e=>{if(e.type==='activity')window.acceptanceActivity.push([e.phase,e.label]);});"
  );
  async function message(text) {
    const before = (await call('snapshot', 'kbot')).messages.length;
    await ev("window.acceptanceActivity.length=0;document.querySelector('#input').focus()");
    await ev(
      "document.querySelector('#input').textContent=" +
        JSON.stringify(text) +
        ";document.querySelector('#input').dispatchEvent(new Event('input'));document.querySelector('#send').click()"
    );
    await delay(400);
    assert.ok((await call('snapshot', 'kbot')).messages.length > before, '输入框没有提交');
    const deadline = Date.now() + 240000;
    do {
      await delay(250);
      const state = await call('snapshot', 'kbot');
      if (state.pending.length) {
        await call('stop','kbot');
        throw Error('只读验收中出现额外审批：'+state.pending[0].detail?.action);
      }
      if (state.messages.length >= before + 2 && !state.busyChats.includes('kbot')) {
        const answer = state.messages.at(-1).body;
        const activities = await ev('window.acceptanceActivity');
        console.log(JSON.stringify({ answer, activities: [...new Set(activities.map((a) => a.join(' ')))] }));
        return { answer, activities };
      }
    } while (Date.now() < deadline);
    await call('stop', 'kbot');
    throw Error('桌面真实验收超时');
  }
  const web = await message(
    '我想升级 Prettier。请联网搜索并用 npm 官方 registry 的 prettier/latest 原文核对当前稳定版和它要求的最低 Node.js 主版本。给出两项结果和链接，80 字以内。'
  );
  const official = await (await fetch('https://registry.npmjs.org/prettier/latest')).json();
  const version = official.version, node = official.engines.node;
  console.log(JSON.stringify({ officialVersion: version, minimumNode: node }));
  assert.ok(
    web.answer.includes(node.match(/\d+/)[0]) &&
      web.answer.includes(version) &&
      /https:\/\/(?:registry\.npmjs\.org|www\.npmjs\.com)/.test(web.answer)
  );
  assert.ok(web.activities.some(([, label]) => label.includes('读取网页')));
  assert.ok(web.activities.some(([, label]) => label.includes('联网搜索')));
  const local = join(root, '班次.txt'),
    marker = randomUUID().slice(0, 8);
  await writeFile(local, '晚班确认码 ' + marker + '。已签收 19 箱，应到 23 箱。');
  const file = await message('读取本机文件 ' + local + '，告诉我确认码、实收箱数和短缺箱数。');
  assert.ok(file.answer.includes(marker) && /19/.test(file.answer) && /4/.test(file.answer));
  assert.ok(file.activities.some(([, label]) => label.includes('读取文件')));
  assert.ok(file.activities.every(([, label]) => !/联网搜索|读取网页/.test(label)));
  assert.ok([file, web].some((r) => r.activities.some(([phase]) => phase === 'thinking')));
}
