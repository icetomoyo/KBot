import assert from 'node:assert/strict';
import test from 'node:test';
import { chatFiles, replyFiles } from '../desktop/chat-files.mjs';

const names = files => files.map(f=>f.name);

test('日报与七个辅助脚本只露出日报，正文提及的脚本仍归入过程', () => {
  const scripts = ['batch','ctx','verify','read','save','clean','check'].map(s=>s+'.py');
  const {visible,hidden} = replyFiles([...scripts,'arXiv日报.md'],'通过 verify.py 核对了日报。');
  assert.deepEqual(names(visible),['arXiv日报.md']);
  assert.equal(hidden.length,7);
  assert.ok(hidden.every(f=>!f.primary));
});

test('点名的交付优先，同级稳定，隐藏目录和临时目录内的文档都归入过程', () => {
  const {visible,hidden}=replyFiles(['a.md','b.PDF','c.xlsx','_probe/foo.md','C:\\docs\\.cache\\plot.svg'],'结果见 c.xlsx');
  assert.deepEqual(names(visible),['c.xlsx','a.md']);
  assert.deepEqual(hidden.map(f=>[f.name,f.primary]),[['b.PDF',true],['foo.md',false],['plot.svg',false]]);
});

test('全是脚本时露出至多两项，保留剩余脚本的入口', () => {
  assert.deepEqual(names(replyFiles(['batch.py','ctx.py']).visible),['batch.py','ctx.py']);
  const {visible,hidden}=replyFiles(['a.py','b.py','c.py'],'也生成了 c.py');
  assert.deepEqual(names(visible),['a.py','b.py']);
  assert.deepEqual(names(hidden),['c.py']);
});

test('会话合并登记与回复引用，跨轮重复按最近一次出现计数，兼容 Windows 大小写', () => {
  const links=[{seq:2,kind:'files',ref:'C:\\docs\\one.md'},{seq:9,kind:'progress',ref:'{}'},
    {seq:5,kind:'files',ref:'two.pdf'},{seq:8,kind:'files',ref:'C:/docs/ONE.md'}];
  const files=chatFiles([{path:'two.pdf'},{path:'orphan.txt'}],links);
  assert.deepEqual(names(files),['ONE.md','two.pdf','orphan.txt']);
  assert.equal(links[0].seq,2);
});
