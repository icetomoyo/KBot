function guidanceKind(input) {
  if (input.fromSuggestion !== false) return 'task';
  if (!input.parts) return typeof input.text==='string' ? 'text' : 'task';
  if (!input.parts.every(part=>typeof part==='string' || part?.kind==='image')) return 'references';
  return input.parts.some(part=>part?.kind==='image') ? 'images' : 'text';
}

// Only a claimed message enters the transcript. The caller claims it in the same
// SQLite transaction that appends the user input and creates the inflight record.
export function messageQueue(store) {
  store.db.exec(`CREATE TABLE IF NOT EXISTS queued_inputs(
    id INTEGER PRIMARY KEY AUTOINCREMENT,chat TEXT REFERENCES chats(id) ON DELETE CASCADE,
    payload TEXT NOT NULL,preview TEXT NOT NULL,paused TEXT NOT NULL DEFAULT '');
    CREATE INDEX IF NOT EXISTS queued_by_chat ON queued_inputs(chat,id);
    CREATE TABLE IF NOT EXISTS queued_steers(
      id INTEGER PRIMARY KEY REFERENCES queued_inputs(id) ON DELETE CASCADE,
      request TEXT UNIQUE NOT NULL, session TEXT NOT NULL, run TEXT NOT NULL, anchor INTEGER);
    UPDATE queued_inputs SET paused='重新打开后待继续' WHERE paused='';`);
  if (!store.all('PRAGMA table_info(queued_steers)').some(column=>column.name==='work'))
    store.db.exec('ALTER TABLE queued_steers ADD COLUMN work TEXT');
  if (!store.all('PRAGMA table_info(queued_steers)').some(column=>column.name==='media'))
    store.db.exec('ALTER TABLE queued_steers ADD COLUMN media TEXT');
  // Snapshots only need eligibility and recipient, never the queued image bytes.
  if (!store.all('PRAGMA table_info(queued_inputs)').some(column=>column.name==='guidanceKind')) store.atomic(()=>{
    store.db.exec("ALTER TABLE queued_inputs ADD COLUMN guidanceKind TEXT; ALTER TABLE queued_inputs ADD COLUMN actor TEXT");
    for(const {id} of store.all('SELECT id FROM queued_inputs')){
      const input=JSON.parse(store.one('SELECT payload FROM queued_inputs WHERE id=?',id).payload);
      store.run('UPDATE queued_inputs SET guidanceKind=?,actor=? WHERE id=?',guidanceKind(input),input.actor ?? null,id);
    }
  });
  const head = chat => store.one('SELECT id,paused,preview FROM queued_inputs WHERE chat=? AND id NOT IN (SELECT id FROM queued_steers) ORDER BY id LIMIT 1',chat);
  return {
    head,
    add(chat,payload,preview,reason) {
      store.run('INSERT INTO queued_inputs(chat,payload,preview,paused,guidanceKind,actor) VALUES(?,?,?,?,?,?)',
        chat,JSON.stringify(payload),preview.slice(0,180),reason,guidanceKind(payload),payload.actor ?? null);
    },
    list: chat => store.all('SELECT id,preview,paused FROM queued_inputs WHERE chat=? ORDER BY id',chat),
    input: id => JSON.parse(store.one('SELECT payload FROM queued_inputs WHERE id=?',id).payload),
    pause: (chat,reason) => store.run('UPDATE queued_inputs SET paused=? WHERE chat=?',reason,chat),
    remove: (chat,id) => store.run('DELETE FROM queued_inputs WHERE chat=? AND id=?',chat,id),
  };
}
