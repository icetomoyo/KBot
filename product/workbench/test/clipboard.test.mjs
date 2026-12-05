import test from 'node:test';
import assert from 'node:assert/strict';
import { clipboardBytes, clipboardPaths } from '../desktop/file-references.mjs';

function clipboard(formats = {}) {
  const blobs=new Map(Object.entries(formats).map(([name,data])=>[
    name==='text/uri-list' ? name : 'electron application/osclipboard;format="'+name+'"', new Blob([data]),
  ]));
  return [{types:[...blobs.keys()],getType:async type=>blobs.get(type)}];
}

test('按 MIME 类型读取截图，只解码所需的二进制内容', async () => {
  const bytes=Buffer.from([137,80,78,71,0,255]);
  const item={types:['text/html','image/png'],getType:async type=>{
    assert.equal(type,'image/png');
    return new Blob([bytes],{type});
  }};
  assert.deepEqual(await clipboardBytes([item],'image/png'),bytes);
  assert.equal((await clipboardBytes([item],'image/jpeg')).length,0);
});

test('Windows 文件列表保留全部项目，包括只在系统 FileDrop 中可见的后续文件', async () => {
  const first = 'C:\\会议 笔记.txt', second = 'D:\\资料';
  const formats = {FileNameW: Buffer.from(first + '\0', 'utf16le')};
  assert.deepEqual(await clipboardPaths(clipboard(formats), 'win32',()=>[first, second, first]), [first, second]);
  assert.deepEqual(await clipboardPaths(clipboard(formats), 'win32'), [first]);
  const header = Buffer.alloc(20);
  header.writeUInt32LE(20);
  header.writeUInt32LE(1, 16);
  formats.CF_HDROP = Buffer.concat([header, Buffer.from([first, second, '', ''].join('\0'), 'utf16le')]);
  assert.deepEqual(await clipboardPaths(clipboard(formats), 'win32'), [first, second]);
});

test('Windows 真实 DragQueryFileW 能读取模拟剪贴板提供的两项 DROPFILES 句柄', {skip:process.platform !== 'win32'}, async () => {
  const {default:koffi} = await import('koffi');
  const {readFileDropList} = await import('../desktop/windows-file-drop.mjs');
  const kernel = koffi.load('kernel32.dll');
  const alloc = kernel.func('void * __stdcall GlobalAlloc(unsigned int flags, size_t bytes)');
  const free = kernel.func('void * __stdcall GlobalFree(void *handle)');
  const names = Buffer.from('C:\\中文 A.txt\0D:\\目录\0\0', 'utf16le');
  const handle = alloc(0x40, 20 + names.length); // Fixed, zero-initialized test memory.
  assert.ok(handle);
  try {
    const data = Buffer.from(koffi.view(handle, 20 + names.length));
    data.writeUInt32LE(20);
    data.writeUInt32LE(1, 16);
    names.copy(data, 20);
    const native = {available:format => format === 15, open:() => true, get:() => handle, close() {}};
    assert.deepEqual(await clipboardPaths([], 'win32',()=>readFileDropList(native)), ['C:\\中文 A.txt','D:\\目录']);
  } finally { free(handle); }
});

test('各平台 URI 列表解码本地路径，GNOME 跳过动作行，拒绝非文件和无效 URI', async () => {
  const uris = '# copied\r\nfile://localhost/tmp/%E8%B5%84%E6%96%99%20A\r\nfile:///tmp/b\r\nhttps://example.org/a\r\nfile:///a%2Fb\r\nfile:///a%00b\r\n';
  for (const platform of ['linux', 'darwin']) {
    assert.deepEqual(await clipboardPaths(clipboard({'text/uri-list': Buffer.from(uris)}), platform), ['/tmp/资料 A','/tmp/b']);
  }
  assert.deepEqual(await clipboardPaths(clipboard({'x-special/gnome-copied-files': Buffer.from('cut\nfile:///tmp/a\nfile:///tmp/b')}), 'linux'), ['/tmp/a','/tmp/b']);
  assert.deepEqual(await clipboardPaths(clipboard({'text/uri-list': Buffer.from('file:///C:/%E8%B5%84%E6%96%99%20A')}), 'win32'), ['C:\\资料 A']);
});

test('Finder 多选时优先保留完整 XML 或二进制 plist，单选时使用 public.file-url', async () => {
  const formats = {'public.file-url': Buffer.from('file:///tmp/A%26B')};
  assert.deepEqual(await clipboardPaths(clipboard(formats), 'darwin'), ['/tmp/A&B']);
  for (const plist of [
    Buffer.from('<plist version="1.0"><array><string>/tmp/A&amp;B</string><string>/tmp/资料</string></array></plist>'),
    Buffer.from('YnBsaXN0MDCiAQJYL3RtcC9BJkJnAC8AdABtAHAAL41EZZkICxQAAAAAAAABAQAAAAAAAAADAAAAAAAAAAAAAAAAAAAAIw==', 'base64'),
  ]) {
    assert.deepEqual(await clipboardPaths(clipboard({...formats, NSFilenamesPboardType: plist}), 'darwin'), ['/tmp/A&B','/tmp/资料']);
  }
});
