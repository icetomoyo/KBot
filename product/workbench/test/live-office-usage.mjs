import assert from 'node:assert/strict';
import { randomInt } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import JSZip from 'jszip';
import { fixturePdf, fixtureXlsx } from './document-fixtures.mjs';

export async function verifyOfficeUsage({ev,root,call,snap,into,wait,connection}) {
  const code='LK-'+randomInt(100000,1000000), units=randomInt(240,700);
  const pdf=join(root,'栖湾交接单.pdf'), excel=join(root,'栖湾盘点.xlsx');
  await writeFile(pdf,fixturePdf(['Preliminary: LK-001041','Approved handoff code: '+code,'Archived: LK-009310']));
  const zip=await JSZip.loadAsync(await fixtureXlsx());
  const path='xl/worksheets/sheet2.xml';
  const xml=await zip.file(path).async('string');
  zip.file(path,xml.replace('<c r="C7"><v>7</v></c>','<c r="C7"><v>'+units+'</v></c>'));
  await writeFile(excel,await zip.generateAsync({type:'nodebuffer'}));

  await call('saveBot',{id:'kbot',name:'交接核对员',role:'核对办公文件并注明来源。',connection,model:'deepseek-flash',mode:'ask-on-write'});
  await into('kbot');
  const before=await call('usageSummary',{days:1});
  assert.equal(before.inputTokens+before.outputTokens,0,'本场景须使用新的隔离档案');
  await ev('document.querySelector("#input").focus()');
  await ev.typeText('请核对这两份附件。只查 PDF 第 2 页的正式交接码和 Excel「预算」工作表第 7 行 C 列的实盘数量。分别报出原值和来源，不用生成文件。');
  await ev.dropFiles([pdf,excel]);
  await wait(()=>ev('document.querySelectorAll("#input .ref-file").length===2'),'两份文档进入输入框');
  process.env.KBOT_UI_CAPTURE_DIR=root;
  await ev.capture('01-拖入附件');
  await ev('document.querySelector("#send").click()');
  await wait(async()=>{
    const state=await snap('kbot');
    // The two attachments can be read without approving any additional operation.
    for (const approval of state.pending) {
      await call('decide',{chat:'kbot',id:approval.id,allow:false});
    }
    return state.messages.length>=2 && !state.busyChats.includes('kbot');
  },'文档核对回复');
  const answer=(await snap('kbot')).messages.at(-1);
  assert.equal(answer.author,'kbot',answer.body);
  assert.ok(answer.body.includes(code) && answer.body.includes(String(units)),answer.body);
  assert.match(answer.body,/预算/);
  await ev.capture('02-核对回复');

  const db=new DatabaseSync(join(root,'workbench.sqlite'),{readOnly:true});
  let ledger,steps;
  try {
    ledger=db.prepare('SELECT bot,chat,model,kind,inputTokens,outputTokens,cacheReadTokens FROM usage_ledger ORDER BY id').all();
    const activity=db.prepare('SELECT ref FROM reply_links WHERE seq=? AND kind=?').get(answer.seq,'activity');
    steps=JSON.parse(activity.ref);
  } finally {db.close();}
  assert.ok(ledger.length && ledger.every(x=>x.chat==='kbot' && x.bot==='kbot' && x.kind==='chat' && x.model==='deepseek-flash'));
  const reads=steps.filter(s=>s.tool==='read_document' && s.status==='已完成');
  assert.ok(reads.some(s=>s.target.includes('栖湾交接单.pdf · 第 2 页')));
  assert.ok(reads.some(s=>s.target.includes('栖湾盘点.xlsx · 预算')));
  const after=await call('usageSummary',{days:1});
  assert.ok(after.inputTokens>0 && after.outputTokens>0);
  for(const key of ['inputTokens','outputTokens','cacheReadTokens']) {
    assert.equal(after[key],ledger.reduce((sum,row)=>sum+row[key],0));
    assert.equal(after[key],after.byBot.find(x=>x.bot==='kbot')[key]);
    assert.equal(after[key],after.byModel.find(x=>x.model==='deepseek-flash')[key]);
  }
  await ev('document.querySelector("#settings").click()');
  await ev('document.querySelector("#usagePage").click()');
  await ev('document.querySelector(".usage-range [data-days=\'1\']").click()');
  await wait(()=>ev('document.querySelector("#usageReport")?.dataset.days==="1"'),'今日用量载入');
  const cards=await ev('Array.from(document.querySelectorAll("#usageReport .provider-stats b"),e=>e.innerText)');
  assert.deepEqual(cards.slice(0,3),[after.inputTokens,after.outputTokens,after.cacheReadTokens].map(n=>n.toLocaleString('zh-CN')));
  await ev.capture('03-今日用量');
  const evidence={answer:answer.body,expected:{code,units},cards,rows:ledger.length,steps};
  await writeFile(join(root,'核对结果.json'),JSON.stringify(evidence,null,2));
  console.log(JSON.stringify(evidence));
}
