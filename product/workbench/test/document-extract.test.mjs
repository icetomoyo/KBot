import assert from 'node:assert/strict';
import { link, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { documentExtractor } from '../core/document-extract.mjs';
import { parseTextDocument } from '../core/document-text.mjs';
import { readablePathGuard } from '../core/path-policy.mjs';
import { fixtureDocx, fixturePdf, fixturePptx, fixtureXlsx } from './document-fixtures.mjs';

async function fixture(t) {
  const root=await mkdtemp(join(tmpdir(),'kbot-doc-')),cacheDir=join(root,'document-cache');
  t.after(()=>rm(root,{recursive:true,force:true}));
  const credentials=join(root,'auth.json');
  await writeFile(credentials,'private');
  await mkdir(cacheDir);
  const read=documentExtractor({cacheDir,guard:readablePathGuard(root,[credentials,cacheDir])});
  async function add(name,bytes) {
    const path=join(root,name);
    await writeFile(path,await bytes);
    return path;
  }
  return {root,credentials,read,add};
}

test('PDF 按真实页面读取并识别图片版；修改源文件后不再复用旧文本',async t=>{
  const {add,read}=await fixture(t);
  const path=await add('proof.pdf',fixturePdf(['First stage','Approved 37']));
  const second=await read({path,pageStart:2,pageEnd:2});
  assert.equal(second.totalPages,2);
  assert.match(second.text,/第\s*2\s*页/);
  assert.match(second.text,/Approved 37/);
  assert.doesNotMatch(second.text,/First stage/);
  await writeFile(path,fixturePdf(['Replacement document']));
  assert.match((await read({path})).text,/Replacement document/);
  const scan=await add('scan.pdf',fixturePdf(['']));
  assert.match((await read({path:scan})).text,/扫描件|图片版/);
  await assert.rejects(read({path:await add('damaged.pdf','not a pdf')}),{code:'E_DOC_PARSE'});
});

test('工作表按名称、行范围与列位置提取；PPT 讲者备注和 DOCX 标题表格保留',async t=>{
  const {add,read}=await fixture(t);
  const word=await read({path:await add('report.docx',fixtureDocx('清点甲 & 乙'))});
  assert.match(word.text,/# 验收标题/);
  assert.match(word.text,/清点甲 & 乙/);
  assert.match(word.text,/\|\s*东区\s*\|\s*41\s*\|/);
  const slides=await read({path:await add('meeting.pptx',fixturePptx()),pageStart:2,pageEnd:2});
  assert.equal(slides.totalPages,2);
  assert.match(slides.text,/方案乙/);
  assert.match(slides.text,/讲者备注/);
  assert.doesNotMatch(slides.text,/方案甲/);
  const path=await add('ledger.xlsx',fixtureXlsx());
  const first=await read({path});
  assert.deepEqual(first.sheets,['清点','预算']);
  assert.match(first.text,/已核实/);
  const budget=await read({path,sheet:'预算',limit:200});
  assert.equal(budget.totalRows,205);
  assert.equal(budget.totalColumns,3);
  assert.equal(budget.more,true);
  assert.doesNotMatch(budget.text,/条目201/);
  const tail=await read({path,sheet:'预算',offset:200,limit:3});
  assert.match(tail.text,/\|\s*条目201\s*\|\s*\|\s*201\s*\|/);
  assert.ok(tail.text.includes('条目203') && !tail.text.includes('条目204'));
});

test('CSV/TSV 保留引号、空列、多行及 GBK 中文，并限制长单元格输出',async t=>{
  const {read,add}=await fixture(t);
  const csv=Buffer.from('\ufefflabel,value,comment\r\n"alpha,beta",,"line one\r\nline ""two"""\r\nfinal,7,');
  const parsed=await parseTextDocument('.csv',csv);
  assert.deepEqual(parsed.sheets[0].rows,[['label','value','comment'],['alpha,beta','','line one\r\nline "two"'],['final','7','']]);
  // GBK 编码的“中文”是 D6D0 CEC4，不能按 UTF-8 静默替换。
  const gbk=Buffer.concat([Buffer.from('X,Y\r\n'),Buffer.from([0xd6,0xd0,0xce,0xc4]),Buffer.from(',41\r\n')]);
  const path=await add('sample.csv',gbk);
  const paged=await read({path,offset:1,limit:1});
  assert.equal(paged.totalRows,2);
  assert.match(paged.text,/中文/);
  const tsv=await add('sample.tsv','a\tb\tc\nA\t\t"Z\tvalue"');
  const table=await read({path:tsv});
  assert.equal(table.totalRows,2);
  assert.equal(table.totalColumns,3);
  assert.ok(table.text.includes('value'));
  const long=await add('long.csv','length\n'+'X'.repeat(30000)+'END');
  const slice=await read({path:long,offset:1});
  assert.ok(slice.text.length<30000);
  assert.equal(slice.more,true);
  await assert.rejects(parseTextDocument('.csv',Buffer.from('field,"unterminated')),{code:'E_DOC_PARSE'});
});

test('解压预算、文件大小和私密文件别名均在读取成果前受限',async t=>{
  const {read,add,root,credentials}=await fixture(t);
  const path=await add('oversized.docx',fixtureDocx('a'.repeat(10*1024*1024+1)));
  await assert.rejects(read({path}),{code:'E_DOC_PARSE'});
  const bigCsv=await add('oversized.csv',Buffer.alloc(30*1024*1024+1,65));
  await assert.rejects(read({path:bigCsv}),{code:'E_DOC_PARSE'});
  const alias=join(root,'private.csv');
  await link(credentials,alias);
  await assert.rejects(read({path:alias}),/私有|私密/);
});
