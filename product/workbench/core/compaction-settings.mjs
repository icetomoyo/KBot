const defaults = {percent:75, tokens:0};

export function compactionSettings(s, changed) {
  s.db.exec(`CREATE TABLE IF NOT EXISTS chat_compaction(
    chat TEXT PRIMARY KEY REFERENCES chats(id) ON DELETE CASCADE, percent INTEGER NOT NULL, tokens INTEGER NOT NULL)`);
  function globalPolicy() {
    const row = s.one("SELECT v FROM settings WHERE k='compaction'");
    return row ? JSON.parse(row.v) : defaults;
  }
  function forChat(chat) {
    const supported = s.one(`SELECT 1 FROM chats c JOIN bots b ON b.id=c.id
      WHERE c.id=? AND c.kind='direct' AND b.engine='kodax'
      AND NOT EXISTS (SELECT 1 FROM archived_bots a WHERE a.id=c.id)`,chat);
    if (!supported) return null;
    const override = s.one('SELECT percent,tokens FROM chat_compaction WHERE chat=?',chat);
    return {...(override || globalPolicy()), inherited:!override};
  }
  function save({scope,chat,policy}) {
    if (scope!=='global' && (scope!=='chat' || !forChat(chat))) throw Error('请选择可用的 KodaX 私聊');
    if (scope==='chat' && policy===null) {
      s.run('DELETE FROM chat_compaction WHERE chat=?',chat);
    } else {
      const {percent,tokens} = policy || {};
      if (!Number.isInteger(percent) || percent<15 || percent>90) throw Error('请输入 15 至 90 的整数百分比');
      if (!Number.isSafeInteger(tokens) || tokens<0) throw Error('Token 上限需为非负整数');
      if (scope==='global') s.run("INSERT OR REPLACE INTO settings VALUES('compaction',?)",JSON.stringify({percent,tokens}));
      else s.run('INSERT OR REPLACE INTO chat_compaction VALUES(?,?,?)',chat,percent,tokens);
    }
    changed();
  }
  return {globalPolicy,forChat,save};
}
