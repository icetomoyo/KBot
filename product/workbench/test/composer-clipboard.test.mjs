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
      if (op === 'clipboardRefs') {
        if (refs instanceof Error) throw refs;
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
