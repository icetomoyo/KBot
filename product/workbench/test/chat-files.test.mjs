import assert from 'node:assert/strict';
import test from 'node:test';
import { panelFiles, replyFiles } from '../desktop/chat-files.mjs';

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

test('工作区文件按实际相对位置分组，同时保留打开文件所需的绝对路径', () => {
  const path='C:/profiles/.local/bots/writer/workspace/方案.docx';
  const rows=panelFiles([{path,workspacePath:'方案.docx',modified:3},
    {path:'C:/group/.agent/过程.md',modified:1}]);
  assert.equal(rows[0].path,path);
  assert.deepEqual(rows.map(r=>[r.name,r.group,r.folder]),[
    ['方案.docx','documents','工作区'],['过程.md','supporting','group/.agent'],
  ]);
});
