import { randomUUID } from 'node:crypto';

export function botMemories(store, changed, redact, clock) {
  function listMemories(bot) {
    return store.all('SELECT id,topic,content,updatedAt FROM bot_memories WHERE bot=? ORDER BY updatedAt DESC,rowid DESC',bot)
      .map(m=>({...m,topic:redact(m.topic),content:redact(m.content)}));
  }
  function saveMemory({bot,topic,content}) {
    topic=redact(String(topic || '').trim()); content=redact(String(content || '').trim());
    if(!topic || topic.length>160 || !content || content.length>16000) throw Error('请填写主题（最多 160 字）和内容（最多 16000 字）');
    store.run('INSERT INTO bot_memories VALUES(?,?,?,?,?) ON CONFLICT(bot,topic) DO UPDATE SET content=excluded.content,updatedAt=excluded.updatedAt',
      randomUUID(),bot,topic,content,clock());
    changed();return '已记住';
  }
  function deleteMemory({bot,topic}) {
    store.run('DELETE FROM bot_memories WHERE bot=? AND topic=?',bot,topic);
    changed(); return '已删除记忆';
  }
  function summary(bot) {
    return store.all('SELECT topic,substr(content,1,1200) AS content FROM bot_memories WHERE bot=? ORDER BY updatedAt DESC,rowid DESC LIMIT 16',bot)
      .map(m=>redact(m.topic+'：'+m.content)).join('\n').slice(0,6000);
  }
  return {listMemories,saveMemory,deleteMemory,summary};
}
