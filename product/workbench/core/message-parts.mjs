import { isAbsolute, basename } from 'node:path';

export function withImageRefs(text,refs) {
  return refs.length ? text+'\n[工作台附件：原图已经保存在此会话，可按下列顺序将引用直接传入 delegate_to_bot.imageRefs。文件名是显示名称，请勿在磁盘中搜索。]\n'+refs.join(' ') : text;
}

// Keep the transcript searchable. Typed references survive a restart independently of Markdown.
export function messageParts(store) {
  store.db
    .exec(`CREATE TABLE IF NOT EXISTS message_parts(seq INTEGER PRIMARY KEY REFERENCES messages(seq) ON DELETE CASCADE, layout TEXT);
    CREATE TABLE IF NOT EXISTS message_images(seq INTEGER REFERENCES messages(seq) ON DELETE CASCADE, pos INTEGER, bytes BLOB, PRIMARY KEY(seq,pos));
    CREATE TABLE IF NOT EXISTS image_recipients(seq INTEGER REFERENCES messages(seq) ON DELETE CASCADE, bot TEXT, PRIMARY KEY(seq,bot));`);
  store.atomic(() => {
    if (!store.all('PRAGMA table_info(message_images)').some((c) => c.name === 'ref'))
      store.db.exec('ALTER TABLE message_images ADD COLUMN ref TEXT');
    store.db.exec("UPDATE message_images SET ref='img:' || lower(hex(randomblob(16))) WHERE ref IS NULL; CREATE UNIQUE INDEX IF NOT EXISTS image_ref ON message_images(ref)");
  });
  function prepare(parts, skills, servers = {}, colleagues = [], group = false) {
    if (!Array.isArray(parts) || parts.length > 180) throw Error('消息引用过多');
    let total = 0;
    const images = [];
    const layout = parts.map((p, pos) => {
      if (typeof p === 'string') return p;
      if (typeof p?.value !== 'string' || !p.value.trim() || p.value.length > 32768)
        throw Error('无效引用');
      if (p.kind === 'file' || p.kind === 'folder') {
        if (!isAbsolute(p.value)) throw Error('请选择本机绝对路径');
        return { kind: p.kind, value: p.value, label: basename(p.value) || p.value };
      }
      if (p.kind === 'skill') {
        if (!Object.hasOwn(skills, p.value)) throw Error('引用的技能已移除，请重新选择');
        return { kind: p.kind, value: p.value, label: p.value };
      }
      if (p.kind === 'mcp') {
        if (!Object.hasOwn(servers, p.value)) throw Error('MCP 服务已移除或当前同事未启用，请检查同事能力设置');
        return { kind: 'mcp', value: p.value, label: p.value };
      }
      if (p.kind === 'all') {
        if (!group) throw Error('@所有人仅限群聊');
        if (p.value!=='all') throw Error('无效的全员引用');
        return {kind:'all',value:'all',label:'所有人'};
      }
      if (p.kind === 'bot') {
        const colleague = colleagues.find((b) => b.id === p.value);
        if (!colleague) throw Error('引用的同事已不可用，请重新选择');
        return { kind: 'bot', value: colleague.id, label: colleague.name };
      }
      if (
        p.kind !== 'image' ||
        typeof p.data !== 'string' ||
        (total += p.data.length) > 16 * 1024 * 1024 ||
        images.length >= 8
      )
        throw Error('每条消息最多附 8 张图片，图片合计最多 12 MB');
      const bytes = Buffer.from(p.data, 'base64');
      if (!bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')))
        throw Error('图片无法读取');
      if (!/^data:image\/jpeg;base64,[A-Za-z0-9+/=]{1,48000}$/.test(p.thumb))
        throw Error('图片缩略图无效');
      images.push({ pos, bytes });
      const sourcePath = typeof p.sourcePath === 'string' && p.sourcePath.length <= 32768 && isAbsolute(p.sourcePath)
        ? p.sourcePath : undefined;
      return { kind: 'image', value: p.value, label: basename(p.value), thumb: p.thumb, ...(sourcePath && {sourcePath}) };
    });
    const text = layout
      .map((p) =>
        typeof p === 'string'
          ? p
          : p.kind === 'skill'
            ? '\n/' + p.value + ' '
            : p.kind === 'mcp'
              ? '\n[引用 MCP 服务 ' + p.value + '，可用 mcp_search 查询工具，按任务需要调用]\n'
            : p.kind === 'bot' || p.kind === 'all'
              ? '@' + p.label
            : p.kind === 'image'
              ? '\n[图片 ' + p.label + ']\n'
              : '\n' + p.value + '\n'
      )
      .join('')
      .trim();
    return { layout, text, images, mentions: layout.filter((p) => p.kind === 'bot').map((p) => p.value),
      address: layout.filter((p) => typeof p === 'string').join(' ') };
  }
  return {
    prepare,
    original(chat,seq) {
      const row=store.one('SELECT layout FROM message_parts p JOIN messages m USING(seq) WHERE m.chat=? AND seq=?',chat,seq);
      return row && JSON.parse(row.layout).map((part,pos)=>part?.kind==='image'
        ? {...part,data:this.image({chat,seq,pos})} : part);
    },
    admit(seq, bot) {
      store.run('INSERT OR IGNORE INTO image_recipients VALUES(?,?)', seq, bot);
    },
    latest(chat, bot) {
      const row = store.one(
        'SELECT MAX(r.seq) AS seq FROM image_recipients r JOIN visible_messages m ON m.seq=r.seq WHERE m.chat=? AND r.bot=?',
        chat,
        bot
      );
      return row?.seq;
    },
    blocks(seq) {
      return store
        .all('SELECT bytes FROM message_images WHERE seq=? ORDER BY pos', seq)
        .map((r) => ({ type: 'image', bytes: r.bytes }));
    },
    refs(seq, bot) {
      return store.all('SELECT i.ref FROM message_images i JOIN image_recipients r ON r.seq=i.seq WHERE i.seq=? AND r.bot=? ORDER BY i.pos', seq, bot).map((r) => r.ref);
    },
    resolveRefs(chat, actor, refs, delegated) {
      const invalid = () => Object.assign(Error('无效或未经交付的图片引用'), { code: 'E_IMAGE_REF' });
      if (!Array.isArray(refs) || refs.length > 8 || new Set(refs).size !== refs.length) throw invalid();
      let total = 0;
      return refs.map((ref) => {
        if (typeof ref !== 'string' || !/^img:[a-f0-9]{32}$/.test(ref) || (delegated && !delegated.includes(ref))) throw invalid();
        const row = store.one(
          'SELECT i.bytes FROM message_images i JOIN messages m ON m.seq=i.seq WHERE i.ref=? AND m.chat=? AND (? OR EXISTS(SELECT 1 FROM image_recipients r WHERE r.seq=i.seq AND r.bot=?))',
          ref, chat, delegated ? 1 : 0, actor
        );
        if (!row || (total += row.bytes.length) > 12 * 1024 * 1024) throw invalid();
        return { type: 'image', bytes: row.bytes };
      });
    },
    save(seq, { layout, images }) {
      store.run('INSERT INTO message_parts VALUES(?,?)', seq, JSON.stringify(layout));
      for (const { pos, bytes, ref } of images)
        store.run("INSERT INTO message_images(seq,pos,bytes,ref) VALUES(?,?,?,coalesce(?,'img:' || lower(hex(randomblob(16)))))", seq, pos, bytes, ref ?? null);
    },
    list(chat) {
      return store
        .all(
          'SELECT p.seq,p.layout FROM message_parts p JOIN messages m ON m.seq=p.seq WHERE m.chat=?',
          chat
        )
        .map((r) => ({ ...r, layout: JSON.parse(r.layout) }));
    },
    image({ chat, seq, pos }) {
      const row = store.one(
        'SELECT i.bytes FROM message_images i JOIN messages m ON m.seq=i.seq WHERE m.chat=? AND i.seq=? AND pos=?',
        chat,
        seq,
        pos
      );
      if (!row) throw Error('当前对话找不到这张图片');
      return Buffer.from(row.bytes).toString('base64');
    },
  };
}
