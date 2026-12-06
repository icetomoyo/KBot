import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { mkdirSync } from 'node:fs';
import { originalAppearance, newAppearance } from '../desktop/bot-avatar/appearance.js';
import { dutyVersion, legacyTrigger } from './duty-triggers.mjs';

export function openStore(root) {
  mkdirSync(root, { recursive: true });
  const db = new DatabaseSync(join(root, 'workbench.sqlite'));
  const oldMessagesView=db.prepare("SELECT sql FROM sqlite_schema WHERE type='view' AND name='visible_messages'").get();
  db.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS connections(id TEXT PRIMARY KEY,name TEXT,provider TEXT,protocol TEXT,baseUrl TEXT,model TEXT);
    CREATE TABLE IF NOT EXISTS bots(id TEXT PRIMARY KEY,name TEXT NOT NULL,role TEXT,connection TEXT REFERENCES connections(id) ON DELETE SET NULL,mode TEXT,engine TEXT DEFAULT 'kodax',memory TEXT DEFAULT '');
    CREATE TABLE IF NOT EXISTS archived_bots(id TEXT PRIMARY KEY REFERENCES bots(id));
    CREATE TABLE IF NOT EXISTS archived_receipt_sessions(chat TEXT PRIMARY KEY REFERENCES archived_bots(id) ON DELETE CASCADE,session TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS deleted_bots(id TEXT PRIMARY KEY,name TEXT NOT NULL,deletedAt INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS chats(id TEXT PRIMARY KEY,title TEXT,kind TEXT,members TEXT);
    CREATE TABLE IF NOT EXISTS kodax_sessions(
      chat TEXT PRIMARY KEY REFERENCES chats(id) ON DELETE CASCADE,
      kodax_session_id TEXT NOT NULL UNIQUE);
    CREATE TABLE IF NOT EXISTS messages(seq INTEGER PRIMARY KEY,chat TEXT REFERENCES chats(id),author TEXT,body TEXT,stamp INTEGER);
    CREATE TABLE IF NOT EXISTS reply_links(seq INTEGER REFERENCES messages(seq) ON DELETE CASCADE,kind TEXT,ref TEXT,PRIMARY KEY(seq,kind,ref));
    CREATE TABLE IF NOT EXISTS branch_turns(
      seq INTEGER PRIMARY KEY REFERENCES messages(seq) ON DELETE CASCADE,
      reply INTEGER NOT NULL REFERENCES messages(seq) ON DELETE CASCADE,
      family TEXT NOT NULL, session TEXT NOT NULL, parent INTEGER NOT NULL, boundary TEXT, head TEXT NOT NULL,
      visible INTEGER NOT NULL DEFAULT 1);
    CREATE INDEX IF NOT EXISTS branch_family ON branch_turns(family,parent);
    CREATE TABLE IF NOT EXISTS abandoned_branch_rows(seq INTEGER PRIMARY KEY REFERENCES messages(seq) ON DELETE CASCADE);
    CREATE TABLE IF NOT EXISTS branch_edits(chat TEXT PRIMARY KEY,session TEXT NOT NULL,head TEXT NOT NULL,cutoff INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS branch_receipts(seq INTEGER PRIMARY KEY REFERENCES messages(seq) ON DELETE CASCADE,session TEXT NOT NULL,anchor INTEGER);
    CREATE TABLE IF NOT EXISTS retry_notices(
      seq INTEGER PRIMARY KEY REFERENCES messages(seq) ON DELETE CASCADE,
      input INTEGER NOT NULL REFERENCES messages(seq) ON DELETE CASCADE,
      actor TEXT, replaced INTEGER NOT NULL DEFAULT 0);
    CREATE INDEX IF NOT EXISTS retry_notices_input ON retry_notices(input);
    BEGIN IMMEDIATE;
    ${oldMessagesView && !oldMessagesView.sql.includes('current_branch_messages')?'DROP VIEW visible_messages;':''}
    CREATE VIEW IF NOT EXISTS current_branch_messages AS SELECT m.* FROM messages m WHERE NOT EXISTS
      (SELECT 1 FROM branch_turns t WHERE t.visible=0 AND (t.seq=m.seq OR t.reply=m.seq)) AND m.seq NOT IN (SELECT seq FROM abandoned_branch_rows)
      AND NOT EXISTS(SELECT 1 FROM retry_notices n WHERE n.seq=m.seq AND n.replaced=1)
      AND NOT EXISTS(SELECT 1 FROM branch_receipts r WHERE r.seq=m.seq AND
        (r.session IS NOT COALESCE((SELECT kodax_session_id FROM kodax_sessions WHERE chat=m.chat),
                                   (SELECT session FROM archived_receipt_sessions WHERE chat=m.chat))
        OR EXISTS(SELECT 1 FROM branch_turns t WHERE t.seq=r.anchor AND t.visible=0)));
    CREATE VIEW IF NOT EXISTS visible_messages AS SELECT m.* FROM current_branch_messages m WHERE NOT EXISTS
      (SELECT 1 FROM reply_links l WHERE l.seq=m.seq AND l.kind='duty_continuation');
    COMMIT;
    CREATE INDEX IF NOT EXISTS branch_replies ON branch_turns(reply);
    CREATE INDEX IF NOT EXISTS messages_chat_latest ON messages(chat,stamp DESC,seq DESC);
    CREATE INDEX IF NOT EXISTS messages_latest ON messages(stamp DESC,seq DESC);
    CREATE TABLE IF NOT EXISTS chat_checkpoints(
      id TEXT PRIMARY KEY,chat TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
      cutoffSeq INTEGER NOT NULL,kind TEXT NOT NULL,title TEXT NOT NULL DEFAULT '',
      summary TEXT NOT NULL DEFAULT '',createdAt INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS chat_checkpoints_chat_latest ON chat_checkpoints(chat,cutoffSeq DESC,createdAt DESC);
    CREATE TABLE IF NOT EXISTS usage_ledger(
      id INTEGER PRIMARY KEY AUTOINCREMENT, stamp INTEGER NOT NULL, day TEXT NOT NULL,
      chat TEXT,bot TEXT NOT NULL,provider TEXT,model TEXT,kind TEXT NOT NULL,
      inputTokens INTEGER NOT NULL DEFAULT 0,outputTokens INTEGER NOT NULL DEFAULT 0,
      cacheReadTokens INTEGER NOT NULL DEFAULT 0,cacheWriteTokens INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS usage_tools(
      session TEXT NOT NULL,id TEXT NOT NULL,day TEXT NOT NULL,chat TEXT,bot TEXT NOT NULL,
      name TEXT NOT NULL,state TEXT NOT NULL,result TEXT,PRIMARY KEY(session,id));
    CREATE INDEX IF NOT EXISTS usage_tools_day ON usage_tools(day);
    CREATE INDEX IF NOT EXISTS usage_ledger_day ON usage_ledger(day);
    CREATE INDEX IF NOT EXISTS usage_ledger_bot_day ON usage_ledger(bot,day);
    CREATE TABLE IF NOT EXISTS pinned_chats(chat TEXT PRIMARY KEY REFERENCES chats(id) ON DELETE CASCADE,position INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS delegations(id TEXT PRIMARY KEY,chat TEXT,owner TEXT,helper TEXT,goal TEXT,status TEXT,summary TEXT);
    CREATE TABLE IF NOT EXISTS duties(id TEXT PRIMARY KEY,chat TEXT,bot TEXT,goal TEXT,kind TEXT,period INTEGER,path TEXT,due INTEGER,marker TEXT,missed TEXT,enabled INTEGER,state TEXT,lastAdvice TEXT);
  `);
  // Existing Bot identities keep following their saved connection until a model is chosen.
  if (
    !db
      .prepare('PRAGMA table_info(bots)')
      .all()
      .some((c) => c.name === 'model')
  )
    db.exec('ALTER TABLE bots ADD COLUMN model TEXT');
  if (!db.prepare('PRAGMA table_info(bots)').all().some(c => c.name === 'effort'))
    db.exec("ALTER TABLE bots ADD COLUMN effort TEXT NOT NULL DEFAULT 'default'");
  if (!db.prepare('PRAGMA table_info(connections)').all().some(c => c.name === 'engine'))
    db.exec("ALTER TABLE connections ADD COLUMN engine TEXT NOT NULL DEFAULT 'kodax'");
  if (!db.prepare('PRAGMA table_info(duties)').all().some(c => c.name === 'calendar'))
    db.exec('ALTER TABLE duties ADD COLUMN calendar TEXT');
  if (!db.prepare('PRAGMA table_info(duties)').all().some(c => c.name === 'reviewNote'))
    db.exec("ALTER TABLE duties ADD COLUMN reviewNote TEXT");
  if (!db.prepare('PRAGMA table_info(duties)').all().some(c => c.name === 'createdBy'))
    db.exec('ALTER TABLE duties ADD COLUMN createdBy TEXT');
  db.exec(`BEGIN IMMEDIATE;
    CREATE TABLE IF NOT EXISTS bot_memories(id TEXT PRIMARY KEY,bot TEXT REFERENCES bots(id),topic TEXT,content TEXT,updatedAt INTEGER,UNIQUE(bot,topic));
    INSERT OR IGNORE INTO bot_memories SELECT lower(hex(randomblob(16))),id,'默认记忆',memory,unixepoch()*1000 FROM bots WHERE trim(memory)<>'';
    UPDATE bots SET memory='' WHERE memory<>'';
    COMMIT;`);
  if(!db.prepare('PRAGMA table_info(usage_ledger)').all().some(c=>c.name==='hostRequest'))
    db.exec('ALTER TABLE usage_ledger ADD COLUMN hostRequest TEXT');
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS usage_host_request ON usage_ledger(hostRequest)');
  const run = (s, ...p) => db.prepare(s).run(...p);
  const all = (s, ...p) => db.prepare(s).all(...p);
  const one = (s, ...p) => db.prepare(s).get(...p);
  const atomic = (fn) => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const value = fn();
      db.exec('COMMIT');
      return value;
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  };
  atomic(() => {
    if(!all('PRAGMA table_info(duties)').some(c=>c.name==='triggers'))
      db.exec('ALTER TABLE duties ADD COLUMN triggers TEXT');
    const hasQueue=one("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='queued_inputs'");
    for(const row of all('SELECT * FROM duties WHERE triggers IS NULL')) {
      const triggers=[legacyTrigger(row)];
      run('UPDATE duties SET triggers=?,due=? WHERE id=?',JSON.stringify(triggers),row.kind==='watch'?null:row.due,row.id);
      if(hasQueue) {
        const {id,bot,chat,goal,kind,period,calendar,path,missed,enabled}=row;
        const oldVersion=JSON.stringify([id,bot,chat,goal,kind,period,calendar,path,missed,enabled]);
        run(`UPDATE queued_inputs SET payload=json_set(payload,'$.expected',?)
          WHERE chat=? AND json_extract(payload,'$.dutyRun')=? AND json_extract(payload,'$.expected')=?`,
          dutyVersion({...row,triggers}),chat,id,oldVersion);
      }
    }
    if(!one("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='chat_read_state'")){
      db.exec(`CREATE TABLE chat_read_state(chat TEXT PRIMARY KEY REFERENCES chats(id) ON DELETE CASCADE,
        lastReadSeq INTEGER NOT NULL DEFAULT 0, markedUnread INTEGER NOT NULL DEFAULT 0);
        INSERT INTO chat_read_state(chat,lastReadSeq) SELECT c.id,COALESCE(MAX(m.seq),0)
        FROM chats c LEFT JOIN visible_messages m ON m.chat=c.id GROUP BY c.id`);
    }
    db.exec('CREATE INDEX IF NOT EXISTS messages_chat_seq ON messages(chat,seq)');
    db.exec(`CREATE TABLE IF NOT EXISTS chat_drafts(chat TEXT PRIMARY KEY REFERENCES chats(id) ON DELETE CASCADE,
      parts TEXT NOT NULL,speaker TEXT NOT NULL DEFAULT '',updatedAt INTEGER NOT NULL,
      preview TEXT NOT NULL,omittedImages INTEGER NOT NULL DEFAULT 0)`);
    const archiveColumns=all('PRAGMA table_info(archived_bots)').map(c=>c.name);
    if(!archiveColumns.includes('archivedAt')) {
      db.exec('ALTER TABLE archived_bots ADD COLUMN archivedAt INTEGER');
      db.exec('DELETE FROM pinned_chats WHERE chat IN (SELECT id FROM archived_bots)');
    }
    if(!archiveColumns.includes('previousGroups')) db.exec("ALTER TABLE archived_bots ADD COLUMN previousGroups TEXT NOT NULL DEFAULT '[]'");
    if(!all('PRAGMA table_info(pinned_chats)').some(c=>c.name==='position')) {
      db.exec('ALTER TABLE pinned_chats ADD COLUMN position INTEGER NOT NULL DEFAULT 0');
      db.exec("DELETE FROM pinned_chats WHERE chat='kbot' OR chat IN (SELECT id FROM archived_bots)");
      const legacy=all(`SELECT p.chat FROM pinned_chats p JOIN chats c ON c.id=p.chat
        LEFT JOIN visible_messages m ON m.seq=(SELECT seq FROM visible_messages WHERE chat=c.id ORDER BY stamp DESC,seq DESC LIMIT 1)
        ORDER BY m.stamp DESC,m.seq DESC,c.rowid DESC`);
      legacy.forEach(({chat},position)=>run('UPDATE pinned_chats SET position=? WHERE chat=?',position,chat));
    }
    const columns=all('PRAGMA table_info(chats)').map(c=>c.name);
    if(!columns.includes('draftEpoch')) db.exec('ALTER TABLE chats ADD COLUMN draftEpoch INTEGER NOT NULL DEFAULT 0');
    if(!columns.includes('owner')) db.exec('ALTER TABLE chats ADD COLUMN owner TEXT');
    if(!columns.includes('charter')) db.exec("ALTER TABLE chats ADD COLUMN charter TEXT NOT NULL DEFAULT ''");
    db.exec(`UPDATE chats SET owner=CASE WHEN EXISTS(SELECT 1 FROM json_each(members) WHERE value='kbot')
      THEN 'kbot' ELSE json_extract(members,'$[0]') END WHERE kind='group' AND owner IS NULL AND json_array_length(members)>0`);
  });
  function createBot(
    { name, role = '', connection = null, model = null, mode = 'ask-on-write', engine = 'kodax', effort = 'default', avatarShape, avatarColor },
    id = randomUUID()
  ) {
    if (!name?.trim()) throw Error('请填写同事姓名');
    return atomic(() => {
      const look = newAppearance(id,{avatarShape,avatarColor},all(
        'SELECT avatarShape,avatarColor FROM bots WHERE id NOT IN (SELECT id FROM archived_bots)'));
      run(
        'INSERT INTO bots(id,name,role,connection,model,mode,engine,effort,avatarShape,avatarColor) VALUES(?,?,?,?,?,?,?,?,?,?)',
        id,
        name.trim(),
        role,
        connection,
        model,
        mode, engine, effort, look.avatarShape, look.avatarColor
      );
      run('INSERT INTO chats(id,title,kind,members) VALUES(?,?,?,?)', id, name.trim(), 'direct', JSON.stringify([id]));
      return id;
    });
  }
  if (!all('PRAGMA table_info(bots)').some(c => c.name === 'avatarShape')) atomic(() => {
    db.exec('ALTER TABLE bots ADD COLUMN avatarShape TEXT; ALTER TABLE bots ADD COLUMN avatarColor TEXT');
    for (const {id} of all('SELECT id FROM bots')) {
      const look = originalAppearance(id);
      run('UPDATE bots SET avatarShape=?,avatarColor=? WHERE id=?',look.avatarShape,look.avatarColor,id);
    }
  });
  const historicalBots=all("SELECT id FROM bots").map(b=>b.id);
  if (!one("SELECT id FROM bots WHERE id='kbot'"))
    createBot({ name: 'KBot', role: '个人助理与团队协调' }, 'kbot');
  function createGroup(title, members, {owner,charter='',creator}={}) {
    const ids = [...new Set(members)];
    if (
      !title?.trim() ||
      !ids.length ||
      ids.some(
        (id) =>
          !one('SELECT id FROM bots WHERE id=? AND id NOT IN (SELECT id FROM archived_bots)', id)
      )
    )
      throw Error('请选择有效成员和群名');
    const id = randomUUID();
    if (owner!==undefined && !ids.includes(owner)) throw Error('群主必须是所选成员');
    const leader=owner ?? (ids.includes('kbot') ? 'kbot' : ids.includes(creator) ? creator : ids[0]);
    if(typeof charter!=='string') throw Error('群公告须为文本');
    run('INSERT INTO chats(id,title,kind,members,owner,charter) VALUES(?,?,?,?,?,?)',id,title.trim(),'group',JSON.stringify(ids),leader,charter.trim());
    return id;
  }
  const append = (chat, author, body) =>
    run(
      'INSERT INTO messages(chat,author,body,stamp) VALUES(?,?,?,?)',
      chat,
      author,
      body,
      Date.now()
    );
  function sessionBinding(chat, bot) {
    if (chat !== bot || !one("SELECT 1 FROM chats WHERE id=? AND kind='direct'", chat)) return null;
    return {
      get: () => one('SELECT kodax_session_id FROM kodax_sessions WHERE chat=?',chat)?.kodax_session_id,
      save: id => run('INSERT INTO kodax_sessions(chat,kodax_session_id) VALUES(?,?)',chat,id),
      forget: id => run('DELETE FROM kodax_sessions WHERE chat=? AND kodax_session_id=?',chat,id),
    };
  }
  return { db, run, all, one, historicalBots, atomic, append, createBot, createGroup, sessionBinding };
}
