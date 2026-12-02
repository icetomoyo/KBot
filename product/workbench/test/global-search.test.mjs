import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm, unlink, link } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { workbench } from '../core/workbench.mjs';

test('全局中文和英文检索支持字面通配符、原会话定位与凭据脱敏', async t => {
  const root = await mkdtemp(join(tmpdir(),'kbot-find-'));
  const app = workbench({root,engine:{runTurn:async()=>''}});
  const db = new DatabaseSync(join(root,'workbench.sqlite'));
  t.after(async () => { db.close(); app.close(); await rm(root,{recursive:true,force:true}); });
  const secret = 'fixture-search-credential';
  app.saveConnection({name:'fixture',protocol:'openai',model:'fixture',baseUrl:'http://127.0.0.1:1',apiKey:secret});
  const bot = app.saveBot({name:'核算员'});
  const add = db.prepare('INSERT INTO messages(chat,author,body,stamp) VALUES(?,?,?,?)');
  const sentence = '合订报告 uses RATE%_2027 in April';
  const first = add.run(bot,bot,'前'.repeat(100)+sentence+secret+'尾'.repeat(100),100);
  add.run('kbot','user','合订报告 uses rateXY2027 in April',120);
  add.run(bot,bot,'其他材料',130);
  const query = params => app.searchMessages(params);
  const results = await query({query:'合订'});
  assert.deepEqual(results.map(r=>r.chat),['kbot',bot]);
  assert.equal(results[1].seq,Number(first.lastInsertRowid));
  assert.equal(results[1].chatTitle,'核算员');
  assert.equal(results[1].authorName,'核算员');
  assert.ok(results[1].snippet.includes('合订报告'));
  assert.ok(results[1].snippet.length<180);
  assert.ok(!JSON.stringify(results).includes(secret));
  assert.deepEqual((await query({query:'april',limit:1})).map(r=>r.chat),['kbot']);
  assert.deepEqual((await query({query:'%_',chatId:bot})).map(r=>r.seq),[Number(first.lastInsertRowid)]);
  assert.deepEqual(await query({query:'%_',chatId:'kbot'}),[]);
  assert.deepEqual((await query({query:'合订',botId:bot})).map(r=>r.author),[bot]);
});

test('用户可查自己的委托草稿与早期交付，模型沿用原有共享范围，已删除和私有别名禁止定位', async t => {
  const root = await mkdtemp(join(tmpdir(),'kbot-library-'));
  let source;
  const engine={async runTurn(turn) {
    assert.ok(!turn.tools.some(t=>['searchMessages','listDeliverables','validateDelivery','revealFile'].includes(t.name)));
    return turn.tools.find(t=>t.name==='inspect_work').execute({scope:'deliverables',botId:source});
  }};
  const app=workbench({root,engine});
  const db=new DatabaseSync(join(root,'workbench.sqlite'));
  t.after(async()=>{db.close();app.close();await rm(root,{recursive:true,force:true});});
  app.saveConnection({name:'fixture',protocol:'openai',model:'fixture',baseUrl:'http://127.0.0.1:1',apiKey:'fixture-archive-secret'});
  source=app.saveBot({name:'评审员'});
  const owner=app.saveBot({name:'采购员'});
  const draft=join(root,'未分享草稿.md'), early=join(root,'历史交付.txt');
  await writeFile(draft,'# 初稿依据\n## 三项差异');
  await writeFile(early,'历史记录的清单');
  const job = db.prepare("INSERT INTO bot_work(id,chat,bot,origin,state,started,ended,topic,summary,outputs) VALUES(?,?,?,'delegation','已回复',2,3,?,?,?)");
  job.run('draft',owner,source,'采购目录','三项差异',JSON.stringify([draft]));
  db.prepare('INSERT INTO files VALUES(?,?)').run(owner,draft);
  db.prepare('INSERT INTO files VALUES(?,?)').run(owner,early);
  const seq=db.prepare('INSERT INTO messages(chat,author,body,stamp) VALUES(?,?,?,?)').run(owner,owner,'早期交付',1).lastInsertRowid;
  db.prepare("INSERT INTO reply_links VALUES(?,'files',?)").run(seq,early);

  const assets=await app.listDeliverables({});
  assert.deepEqual(assets.map(a=>a.path).sort(),[draft,early].sort());
  const [row]=await app.listDeliverables({botId:source,query:'草稿',ext:'.md'});
  assert.equal(row.path,draft);
  assert.equal(row.chat,owner);
  assert.equal(row.botName,'评审员');
  assert.equal(row.ext,'.md');
  assert.equal(row.size,Buffer.byteLength('# 初稿依据\n## 三项差异'));
  assert.ok(row.topic.includes('采购目录') && row.summary.includes('三项差异'));
  assert.ok(JSON.stringify(row.outline).includes('初稿依据'));
  assert.equal(await app.validateDelivery({chat:owner,path:draft}),draft);
  assert.equal((await app.previewDelivery({chat:owner,path:draft})).text,'# 初稿依据\n## 三项差异');
  const botIndex=await app.run({chat:'kbot',text:'看看其他同事的交付'});
  assert.ok(!botIndex.includes(draft) && !botIndex.includes('未分享草稿'));
  await unlink(draft); await link(join(root,'auth.json'),draft);
  await unlink(early);
  assert.deepEqual(await app.listDeliverables({}),[]);
  for(const path of [draft,early,join(root,'auth.json')]) {
    await assert.rejects(async()=>app.validateDelivery({chat:owner,path}));
    await assert.rejects(async()=>app.previewDelivery({chat:owner,path}));
  }
});
