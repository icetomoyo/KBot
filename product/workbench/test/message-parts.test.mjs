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
test('引用按当前同事和 MCP 设置解析，文件路径和服务名不参与群路由', async () => {
  const store = openStore(await mkdtemp(join(tmpdir(), 'kbot-mentions-')));
  try {
    const { prepare } = messageParts(store);
    const ref = { kind: 'bot', value: 'colleague-id', label: '旧名' };
    const service = { kind: 'mcp', value: '材料查询' };
    const input = prepare([ref, ' 核对 ', {kind:'file', value:join(tmpdir(), '@另一位.md')}, service],
      {}, { 材料查询: { headers: { Authorization: 'private-header' } } }, [{id: ref.value, name:'资料员'}]);
    assert.deepEqual(input.mentions, ['colleague-id']);
    assert.equal(input.address, ' 核对 ');
    assert.match(input.text, /@资料员/);
    assert.match(input.text, /list_mcp_tools/);
    assert.doesNotMatch(JSON.stringify(input), /旧名|private-header/);
    assert.throws(() => prepare([ref], {}), /同事已不可用/);
    assert.throws(() => prepare([service], {}), /MCP 服务已移除/);
  } finally { store.db.close(); }
});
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
    const [ref] = refs.refs(seq, '绘图员');
    assert.match(ref, /^img:[a-f0-9]{32}$/);
    for (const [chat, actor, scope] of [['其他群', '绘图员'], ['kbot', '旁观者'], ['kbot', '私下受托人', []]])
      assert.throws(() => refs.resolveRefs(chat, actor, [ref], scope), { code: 'E_IMAGE_REF' });
    assert.equal(refs.resolveRefs('kbot', '私下受托人', [ref], [ref]).length, 1);
    assert.throws(() => refs.image({ chat: '其他群', seq, pos: 1 }), /找不到/);
    assert.ok(!JSON.stringify(refs.list('kbot')).includes(png));
    s.run('DELETE FROM messages WHERE seq=?', seq);
    assert.throws(() => refs.resolveRefs('kbot', '绘图员', [ref]), { code: 'E_IMAGE_REF' });
    assert.equal(refs.blocks(seq).length, 0);
    assert.equal(refs.list('kbot').length, 0);
  } finally {
    s.db.close();
  }
});

test('旧档案的图像引用在升级和重开后稳定，清空后复用消息序号不会复活旧引用', async () => {
  const root = await mkdtemp(join(tmpdir(), 'kbot-legacy-images-'));
  let s = openStore(root);
  const seq = Number(s.append('kbot', 'user', '[图片]').lastInsertRowid);
  s.db.exec('CREATE TABLE message_images(seq INTEGER REFERENCES messages(seq) ON DELETE CASCADE, pos INTEGER, bytes BLOB, PRIMARY KEY(seq,pos))');
  s.run('INSERT INTO message_images VALUES(?,?,?)', seq, 0, Buffer.from(png, 'base64'));
  let parts = messageParts(s);
  parts.admit(seq, 'kbot');
  const [original] = parts.refs(seq, 'kbot');
  s.db.close();
  s = openStore(root);
  try {
    parts = messageParts(s);
    assert.deepEqual(parts.refs(seq, 'kbot'), [original]);
    s.run('DELETE FROM messages WHERE seq=?', seq);
    assert.equal(Number(s.append('kbot', 'user', '新消息').lastInsertRowid), seq);
    parts.save(seq, { layout: [], images: [{ pos: 0, bytes: Buffer.from(png, 'base64') }] });
    parts.admit(seq, 'kbot');
    assert.notEqual(parts.refs(seq, 'kbot')[0], original);
    assert.throws(() => parts.resolveRefs('kbot', 'kbot', [original]), { code: 'E_IMAGE_REF' });
  } finally {
    s.db.close();
  }
});
