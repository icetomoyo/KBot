import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { JSDOM } from 'jsdom';
import { composer } from '../desktop/composer.js';

async function setup(t, refs = {}) {
  const html = await readFile(new URL('../desktop/index.html', import.meta.url), 'utf8');
  const {window} = new JSDOM(html);
  for (const key of ['window','document','getSelection','MutationObserver','Node'])
    Object.defineProperty(globalThis, key, {value: window[key], configurable: true});
  t.after(() => {
    window.close();
    for (const key of ['window','document','getSelection','MutationObserver','Node']) delete globalThis[key];
  });
  const id = name => window.document.getElementById(name);
  window.kbot = {droppedPaths: files => files.map(f => f.path).filter(Boolean)};
  const notices = [];
  const input = id('input');
  const editor = composer({
    input, menu: id('attachMenu'), chat: () => 'kbot', changed() {}, notice: msg => notices.push(msg),
    call: async (op, arg) => {
      if (op === 'pastedPaths') return arg;
      if (op === 'clipboardRefs') {
        if (refs instanceof Error) throw refs;
        if (typeof refs === 'function') return refs();
        return refs;
      }
      if (op === 'describePath' && arg === '/资料') return {kind:'folder', value:arg, label:'资料'};
      throw Error('ENOENT');
    },
  });
  async function dispatch(type, target, transfer) {
    const e = new window.Event(type, {bubbles:true, cancelable:true});
    Object.defineProperty(e, type === 'paste' ? 'clipboardData' : 'dataTransfer', {value:transfer});
    id(target).dispatchEvent(e);
    while (editor.pending) await new Promise(setImmediate);
    return e.defaultPrevented;
  }
  return {editor, dispatch, notices, id};
}

test('从聊天正文复制相对路径或 Markdown 时，按原文字粘贴，无需读取系统附件', async t => {
  const {editor, dispatch, notices}=await setup(t,Error('不应探测系统剪贴板'));
  for (const text of ['decrypted/wechat/keys.json', '**`decrypted/wechat/keys.json`**']) {
    editor.set([]);
    await dispatch('paste','input',{files:[],types:['text/plain','text/html'],getData:type=>type==='text/plain'?text:''});
    assert.deepEqual(editor.parts(),[text]);
  }
  assert.deepEqual(notices,[]);
});

test('缺少路径的 File 回退为原生文件引用，优先于附带的文件名文本', async t => {
  const {editor, dispatch, notices} = await setup(t, {paths:['/资料']});
  await dispatch('paste', 'input', {files: [{name:'资料', type:''}], getData: type => type === 'text/plain' ? '资料' : ''});
  assert.deepEqual(editor.parts(), [{kind:'folder', value:'/资料', label:'资料'}]);
  assert.deepEqual(notices, []);
});

test('事件中的网页链接不会被随后复制的本地文件替换', async t => {
  const {editor, dispatch} = await setup(t, {paths:['/资料']});
  const link = 'https://example.org/a';
  await dispatch('paste','input',{files:[],getData: type => type === 'text/html' ? '' : link});
  assert.deepEqual(editor.parts(), [link]);
});

test('只有富文本时粘贴可见段落，忽略样式脚本和系统中后来复制的文件', async t => {
  const {editor, dispatch, id} = await setup(t, {paths:['/资料']});
  const html = '<style>.x{}</style><p><b>甲</b></p><script>hidden()</script><p>乙<br>丙</p>';
  await dispatch('paste','input',{files:[],getData:type=>type === 'text/html' ? html : ''});
  assert.deepEqual(editor.parts(), ['甲\n乙\n丙']);
  assert.equal(id('input').querySelector('b,script,style'), null);
});

test('系统文件列表读取失败时仍能粘贴事件携带的文件名', async t => {
  const {editor, dispatch, notices} = await setup(t, Error('剪贴板正忙'));
  await dispatch('paste','input',{files:[{name:'笔记.txt',type:''}],getData:type=>type === 'text/plain' ? '笔记.txt' : ''});
  assert.deepEqual(editor.parts(), ['笔记.txt']);
  assert.deepEqual(notices, []);
});

test('原生文件与本次文件名不符时保留事件内容，缺失路径和夹有文字的路径列表也保留原文', async t => {
  const {editor, dispatch, notices} = await setup(t, {paths:['/资料']});
  for (const [text, files] of [
    ['笔记.txt', [{name:'笔记.txt',type:''}]],
    ['/missing.txt', []],
    ['/资料\n请核对这个目录', []],
  ]) {
    editor.set([]);
    await dispatch('paste','input',{files,getData:type=>type === 'text/plain' ? text : ''});
    assert.deepEqual(editor.parts(), [text]);
  }
  assert.deepEqual(notices, []);
});

test('同一个光标位置连续粘贴两段文本保留操作顺序', async t => {
  const {editor, dispatch} = await setup(t);
  const paste = text => dispatch('paste','input',{files:[],getData:type=>type === 'text/plain' ? text : ''});
  await Promise.all([paste('甲'),paste('乙')]);
  assert.deepEqual(editor.parts(), ['甲乙']);
});

test('异步文件替换选区后保留后续输入，两次文件读取逆序完成也不会抢光标', async t => {
  const reads = [];
  const {editor, dispatch, id} = await setup(t, () => new Promise(resolve => reads.push(resolve)));
  editor.set(['ABC']);
  const range = document.createRange();
  range.setStart(id('input').firstChild, 1);
  range.setEnd(id('input').firstChild, 2);
  getSelection().removeAllRanges();
  getSelection().addRange(range);
  const paste = text => dispatch('paste','input',{files:[{name:text,type:''}],getData:type=>type === 'text/plain' ? text : ''});
  const first = paste('一');
  const second = paste('二');
  const third = dispatch('paste','input',{files:[],getData:type=>type === 'text/plain' ? '三' : ''});
  id('attachments').focus();
  reads[1]({});
  await new Promise(setImmediate);
  reads[0]({});
  await Promise.all([first, second, third]);
  assert.deepEqual(editor.parts(), ['A一二三C']);
  assert.equal(document.activeElement, id('attachments'));
});

test('消息区和输入栏接收外部文件，内部会话拖放保持原事件处理', async t => {
  const {editor, dispatch, id} = await setup(t);
  const transfer = {types:['Files'], files:[{path:'/资料'}], getData:() => ''};
  assert.ok(await dispatch('dragover', 'thread', transfer));
  assert.ok(id('workspace').classList.contains('drag-target'));
  for (const target of ['thread','composer']) assert.ok(await dispatch('drop', target, transfer));
  assert.deepEqual(editor.parts().map(ref => ref.value), ['/资料','/资料']);
  assert.ok(!id('workspace').classList.contains('drag-target'));
  assert.equal(await dispatch('drop', 'composer', {types:['application/x-kbot-chat'], files:[], getData:() => 'kbot'}), false);
  assert.equal(editor.parts().length, 2);
});
