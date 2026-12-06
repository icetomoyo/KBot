function guidanceKind(input) {
  if (input.fromSuggestion !== false) return 'task';
  if (!input.parts) return typeof input.text==='string' ? 'text' : 'task';
  if (!input.parts.every(part=>typeof part==='string' || part?.kind==='image')) return 'references';
  return input.parts.some(part=>part?.kind==='image') ? 'images' : 'text';
}

// Only a claimed message enters the transcript. The caller claims it in the same
// SQLite transaction that appends the user input and creates the inflight record.
export function messageQueue(store,groupRecipients) {
  function guidance(chat,input) {
    const kind=guidanceKind(input), actor=input.actor ?? null;
    if (kind==='text' || kind==='images') {
      const address=input.parts?.filter(part=>typeof part==='string').join(' ') ?? input.text;
      if (/[@＠]/u.test(address)) {
        const audience=groupRecipients(chat,address,actor);
        if (audience?.all || audience?.members.length>1) return ['group',null];
        if (audience?.members.length===1) return [kind,audience.members[0]];
      }
    }
    return [kind,actor];
  }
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
  store.atomic(()=>{
    const columns=store.all('PRAGMA table_info(queued_inputs)').map(c=>c.name);
    if (!columns.includes('guidanceKind'))
      store.db.exec('ALTER TABLE queued_inputs ADD COLUMN guidanceKind TEXT; ALTER TABLE queued_inputs ADD COLUMN actor TEXT');
    if (!columns.includes('steerActor')) store.db.exec('ALTER TABLE queued_inputs ADD COLUMN steerActor TEXT');
    // Older writers recorded only the dropdown recipient. Reuse the same routing
    // rule on upgrade, keeping the original payload for normal queue delivery.
    for(const {id,chat} of store.all('SELECT id,chat FROM queued_inputs WHERE steerActor IS NULL')){
      const input=JSON.parse(store.one('SELECT payload FROM queued_inputs WHERE id=?',id).payload);
      const [kind,recipient]=guidance(chat,input);
      store.run('UPDATE queued_inputs SET guidanceKind=?,steerActor=? WHERE id=?',kind,recipient ?? '',id);
    }
  });
  const head = chat => store.one('SELECT id,paused,preview FROM queued_inputs WHERE chat=? AND id NOT IN (SELECT id FROM queued_steers) ORDER BY id LIMIT 1',chat);
  return {
    head,
    add(chat,payload,preview,reason) {
      const [kind,recipient]=guidance(chat,payload);
      store.run('INSERT INTO queued_inputs(chat,payload,preview,paused,guidanceKind,actor,steerActor) VALUES(?,?,?,?,?,?,?)',
        chat,JSON.stringify(payload),preview.slice(0,180),reason,kind,payload.actor ?? null,recipient ?? '');
    },
    list: chat => store.all('SELECT id,preview,paused FROM queued_inputs WHERE chat=? ORDER BY id',chat),
    input: id => JSON.parse(store.one('SELECT payload FROM queued_inputs WHERE id=?',id).payload),
    pause: (chat,reason) => store.run('UPDATE queued_inputs SET paused=? WHERE chat=?',reason,chat),
    remove: (chat,id) => store.run('DELETE FROM queued_inputs WHERE chat=? AND id=?',chat,id),
  };
}
