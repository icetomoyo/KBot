import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore } from '../core/store.mjs';
import { messageParts } from '../core/message-parts.mjs';
import { describePath } from '../desktop/file-references.mjs';

const png =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6hhQAAAAASUVORK5CYII=';
test('文件引用保留真实路径，图片快照只进入原接收人的历史并随消息清除', async () => {
  const root = await mkdtemp(join(tmpdir(), 'kbot-references-'));
  const path = join(root, '@旁观者 的截图.png');
  await writeFile(path, Buffer.from(png, 'base64'));
  const file = await describePath(path);
  assert.equal(file.source, 'data:image/png;base64,' + png);
  assert.equal((await describePath(root)).kind, 'folder');
  const s = openStore(root);
  try {
    const refs = messageParts(s);
    const input = refs.prepare(
      [
        '@绘图员 核对 ',
        { kind: 'image', value: file.label, data: png, thumb: 'data:image/jpeg;base64,/9j/2Q==' },
        { kind: 'file', value: path },
        { kind: 'skill', value: '校对' },
      ],
      { 校对: 'SKILL.md' }
    );
    assert.equal(input.address, '@绘图员 核对 ');
    assert.match(input.text, /read_skill/);
    assert.throws(() => refs.prepare([{ kind: 'skill', value: '已移除' }], {}), /已移除/);
    const seq = Number(s.append('kbot', 'user', input.text).lastInsertRowid);
    s.atomic(() => {
      refs.save(seq, input);
      refs.admit(seq, '绘图员');
    });
    assert.equal(refs.latest('kbot', '绘图员'), seq);
    assert.equal(refs.latest('kbot', '旁观者'), null);
    assert.equal(refs.image({ chat: 'kbot', seq, pos: 1 }), png);
    assert.throws(() => refs.image({ chat: '其他群', seq, pos: 1 }), /找不到/);
    assert.ok(!JSON.stringify(refs.list('kbot')).includes(png));
    s.run('DELETE FROM messages WHERE seq=?', seq);
    assert.equal(refs.blocks(seq).length, 0);
    assert.equal(refs.list('kbot').length, 0);
  } finally {
    s.db.close();
  }
});
