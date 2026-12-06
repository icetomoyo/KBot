import { randomUUID } from 'node:crypto';

// Legacy progress notes have message IDs but never belong to conversation context.
const formal = `seq NOT IN (SELECT n.value FROM reply_links l JOIN messages r ON r.seq=l.seq,
  json_each(l.ref,'$.notes') n WHERE r.chat=? AND l.kind='progress' AND n.type='integer')`;
const keepMessages = 6;
const batchChars = 12000;

export function chatCheckpoints({ s, active, changed, drain, reset, summarize, nativeCompact, redact, clock }) {
  const latest = chat => s.one("SELECT * FROM chat_checkpoints WHERE chat=? AND title<>'Host 压缩' ORDER BY cutoffSeq DESC,createdAt DESC LIMIT 1", chat);
  const list = chat => s.all('SELECT cutoffSeq,kind,createdAt,title FROM chat_checkpoints WHERE chat=? ORDER BY cutoffSeq,createdAt', chat);
  const history = (chat, cutoff) => s.all(`SELECT m.seq,m.author,m.body,p.layout FROM (
    SELECT * FROM current_branch_messages WHERE chat=? AND seq>? AND ${formal} ORDER BY seq DESC LIMIT 80
    ) m LEFT JOIN message_parts p ON p.seq=m.seq ORDER BY m.seq`, chat, cutoff, chat);
  async function checkpoint(chat, kind) {
    const room = s.one('SELECT members FROM chats WHERE id=?', chat);
    if (!room) throw Error('找不到对话');
    if (s.one('SELECT 1 FROM archived_bots WHERE id=?',chat)) throw Error('归档会话只读，请先恢复同事');
    if (active.has(chat)) throw Error('请先等待本对话的工作结束');
    const previous = latest(chat);
    const since = previous?.cutoffSeq ?? 0;
    const native=kind==='compact' && nativeCompact?.(chat);
    const retain = kind === 'compact' && !native ? keepMessages : 0;
    const cutoff = s.one(`SELECT seq FROM visible_messages WHERE chat=? AND seq>? AND ${formal}
      ORDER BY seq DESC LIMIT 1 OFFSET ?`, chat, since, chat, retain)?.seq;
    if (!cutoff) {
      if (kind === 'new_topic') return null;
      throw Error('没有可压缩的新消息，最近六条消息将保留原文。');
    }
    const controller = new AbortController();
    const id = randomUUID();
    const participants = new Set(JSON.parse(room.members));
    active.set(chat, { turnId:id, controller, participants, kind, started:clock() });
    changed();
    try {
      let summary = kind === 'compact' && previous?.kind === 'compact' ? previous.summary : '';
      if(native){
        const result=await native();
        if(!result.compacted)return result;
      }else if (kind === 'compact') {
        let batch = '';
        // Bound each model request even when an old message spans many pages.
        const flush = async () => {
          controller.signal.throwIfAborted();
          const text = await summarize(chat, participants, summary, batch, controller.signal);
          if (!text?.trim()) throw Error('模型没有返回有效的历史摘要');
          summary = redact(text.trim()).slice(0, 2000);
          batch = '';
        };
        const rows = s.db.prepare(`SELECT m.seq,COALESCE(b.name,m.author) AS speaker,m.body FROM current_branch_messages m
          LEFT JOIN bots b ON b.id=m.author WHERE m.chat=? AND m.seq>? AND m.seq<=? AND ${formal} ORDER BY m.seq`);
        for (const row of rows.iterate(chat, since, cutoff, chat)) {
          let line = '#' + row.seq + ' ' + row.speaker + '：' + redact(row.body) + '\n';
          while (line) {
            const count = batchChars - batch.length;
            batch += line.slice(0, count);
            line = line.slice(count);
            if (batch.length === batchChars) await flush();
          }
        }
        if (batch) await flush();
      }
      controller.signal.throwIfAborted();
      if(!native)await reset({ chatId:chat });
      controller.signal.throwIfAborted();
      s.atomic(() => {
        s.run('INSERT INTO chat_checkpoints(id,chat,cutoffSeq,kind,summary,createdAt,title) VALUES(?,?,?,?,?,?,?)',
          id, chat, cutoff, kind, summary, clock(),native?'Host 压缩':'');
        // tool_notes are transient reminders without a message FK.
        s.run('DELETE FROM tool_notes WHERE chat=?', chat);
      });
      return id;
    } finally {
      active.delete(chat);
      drain(chat);
      changed();
    }
  }
  return { latest, list, history, startNewTopic:chat=>checkpoint(chat,'new_topic'), compactChat:chat=>checkpoint(chat,'compact') };
}
