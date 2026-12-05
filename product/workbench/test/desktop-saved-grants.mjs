import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { openStore } from '../core/store.mjs';
import { openWorkbenchHost } from '../engines/kodax/host.mjs';

// Start Electron with a profile carrying two existing, session-scoped legacy grants.
export async function seed(root) {
  const store = openStore(root);
  try {
    const bot = store.createBot({name:'文档同事'});
    const peer = store.createBot({name:'报表同事'});
    const cli = store.createBot({name:'CLI 同事',engine:'claude-cli'});
    const entries = [];
    const host = await openWorkbenchHost(root);
    try {
      for (const [id,label] of [[bot,'文档目录'],[peer,'报表目录']]) {
        const projectRoot = join(root,'bots',id,'workspace');
        await mkdir(projectRoot,{recursive:true});
        const {session} = await host.command('session.create',{projectRoot});
        store.sessionBinding(id,id).save(session.id);
        entries.push({id:'grant-'+id,scope:{sessionId:session.id,toolName:'read'},label,
          createdAt:'2026-01-01T00:00:00Z',persistence:'persistent'});
      }
    } finally {
      await host.close();
    }
    const dir = join(root,'kodax-host','runtime','profiles','default');
    await mkdir(dir,{recursive:true});
    await writeFile(join(dir,'permission-grants.json'), JSON.stringify({revision:2,value:entries}));
    return {bot,peer,cli};
  } finally {
    store.db.close();
  }
}

export async function verify(ev,until,{bot,peer,cli}) {
  const summary = '[...document.querySelectorAll("#panel summary")].find(s=>s.textContent==="此同事的会话授权")';
  const list = 'document.querySelector("#panel details[open]")';
  async function openModel(id) {
    const chat = JSON.stringify('chat-'+id);
    await ev('document.getElementById('+chat+').click()');
    await until(() => ev('document.querySelector("#speaker").dataset.chat==='+JSON.stringify(id)), '未打开同事私聊');
    await ev('document.getElementById("profile").click()');
    await ev('[...document.querySelectorAll("#panel nav button")].find(b=>b.textContent==="模型与权限").click()');
  }
  async function openGrants(id,label) {
    await openModel(id);
    assert.ok(await ev('!!('+summary+')?.getClientRects().length'), '模型与权限页缺少可见的同事授权入口');
    await ev(summary+'.click()');
    await until(() => ev(list+'?.innerText.includes('+JSON.stringify(label)+')'), '未显示授权 '+label);
    assert.equal(await ev(list+'.querySelectorAll("button").length'),1,'应仅列出此同事的授权');
  }
  await openGrants(bot,'文档目录');
  assert.ok(!(await ev(list+'.innerText')).includes('报表目录'));
  await ev('[...'+list+'.querySelectorAll("button")].find(b=>b.textContent==="撤销").click()');
  await until(() => ev(list+'?.innerText.includes("暂无已保存的授权")'), '撤销后未刷新授权列表');
  await ev('document.querySelector("#configClose").click()');
  await openGrants(peer,'报表目录');
  await ev('document.querySelector("#configClose").click()');
  await openModel(bot);
  await ev(summary+'.click()');
  await until(() => ev(list+'?.innerText.includes("暂无已保存的授权")'), '重新打开时已撤销的授权仍存在');
  await ev('document.querySelector("#configClose").click()');
  await openModel(cli);
  assert.ok(!(await ev('!!('+summary+')?.getClientRects().length')), 'CLI 同事不应显示 KodaX 授权');
}
