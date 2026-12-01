import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { appendProgressNotes, foldedNoteIds, parallelHeading, processSummary, progressForReplies } from '../desktop/work-progress.js';

test('legacy folding respects chat, user-turn, linked-delivery and explicit progress boundaries', () => {
  const dm = {id:'researcher',kind:'direct'};
  const messages = ['user',dm.id,dm.id,'user',dm.id,dm.id].map((author,i)=>({seq:i+1,author}));
  const activity = {seq:6,kind:'activity',ref:JSON.stringify([{label:'读取网页',status:'已完成'}])};
  const fold = (chat,links) => progressForReplies(chat,messages,links).get(6);
  assert.deepEqual(fold(dm,[activity]),{notes:[5],legacy:true});
  assert.equal(fold({...dm,kind:'group'},[activity]),undefined);
  assert.equal(fold(dm,[activity,{seq:5,kind:'files',ref:'report.md'}]),undefined);
  assert.equal(fold(dm,[{...activity,ref:JSON.stringify([{tool:'web_fetch',label:'读取网页'}])}]),undefined);
  const explicit = {notes:[],thinking:true};
  assert.deepEqual(fold(dm,[activity,{seq:6,kind:'progress',ref:JSON.stringify(explicit)}]),explicit);
});

test('展开过程按原顺序显示新条目和旧 seq，只有旧消息需要从正文气泡折叠', () => {
  const doc = new JSDOM().window.document;
  const progress = {notes:[3,{text:'新的 <b>进度</b>',stamp:120},9],legacy:true};
  assert.deepEqual([...foldedNoteIds([undefined,progress])],[3,9]);
  const render = text => doc.createTextNode(text);
  appendProgressNotes(doc.body,progress,[{seq:3,body:'原来的说明'}],render);
  assert.deepEqual([...doc.body.children].map(el=>el.textContent),['原来的说明','新的 <b>进度</b>']);
  assert.ok(doc.querySelector('.legacy-note'));
  assert.equal(doc.querySelector('b'),null);
  doc.body.replaceChildren();
  appendProgressNotes(doc.body,{notes:[4]},[{seq:4,body:'按序号保存'}],render);
  assert.equal(doc.body.querySelector('p').textContent,'按序号保存');
  doc.defaultView.close();
});

test('摘要按工具分类，标题只计算仍在执行的工具', () => {
  const step = (tool,status='执行中') => ({tool,status});
  const search = [step('web_search'),step('web_fetch'),step('list_files','已完成')];
  assert.equal(parallelHeading(search),'联网调研 · 2 项工具待返回');
  const mixed = [...search,step('run_command'),step('delegate_to_bot'),step('call_mcp','失败')];
  assert.equal(parallelHeading(mixed),'正在并行处理 · 4 项工具待返回');
  assert.equal(parallelHeading([step('list_files'),step('web_fetch','失败')]),'');
  assert.equal(processSummary(null,mixed),'搜索 1 次 · 读网页 1 次 · 文件操作 1 次 · 命令执行 1 次 · 请教同事 1 次 · 扩展与技能 1 次 · 1 项失败');
});
