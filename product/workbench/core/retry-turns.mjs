// A notice points to the exact user input that produced it. Replacing it only
// changes the visible conversation; work records keep their original receipt.
export function recordFailure(s,chat,body,input,actor) {
  const message=s.append(chat,'system',body);
  if(input)s.run('INSERT INTO retry_notices(seq,input,actor) VALUES(?,?,?)',message.lastInsertRowid,input,actor ?? null);
  return message;
}

// Guidance is a user-authored receipt within a turn, never the start of a new one.
const userInput=`author='user' AND NOT EXISTS(SELECT 1 FROM reply_links g WHERE g.seq=u.seq AND g.kind='guidance')`;
function importLegacyFailures(s) {
  for(const room of s.all('SELECT id,kind FROM chats')) {
    const user=s.one(`SELECT seq,body FROM visible_messages u WHERE chat=? AND ${userInput} ORDER BY seq DESC LIMIT 1`,room.id);
    if(!user)continue;
    const tail=s.all(`SELECT m.seq,m.author,m.body,w.bot,w.origin,
      CASE WHEN json_valid(l.ref) THEN json_extract(l.ref,'$.route.entry') END AS entry FROM visible_messages m
      LEFT JOIN reply_links l ON l.seq=m.seq AND l.kind='progress'
      LEFT JOIN bot_work w ON w.replySeq=m.seq WHERE m.chat=? AND m.seq>?
      AND NOT EXISTS(SELECT 1 FROM reply_links g WHERE g.seq=m.seq AND g.kind='guidance') ORDER BY m.seq`,room.id,user.seq);
    const failed=row=>row.author==='system' && /^(已取消$|上次工作中断。|(?:.* )?未完成 · |.* 的前置结果，本轮未派发。$|可继续发言的同事不足两位|收束未完成，请以已公开发言为准)/u.test(row.body);
    if(!tail.length || !tail.every(row=>(failed(row) || row.author!=='system' && !row.body?.trim())
      && (!row.origin || row.origin===room.kind)))continue;
    let actor=null;
    if(room.kind==='group') {
      const entries=new Set(tail.map(r=>r.entry).filter(Boolean));
      if(entries.size!==1)continue;
      if(entries.has('指定成员')) {
        const speakers=new Set(tail.map(r=>r.bot).filter(Boolean));
        // Older groups did not persist the dropdown choice. Only recover it
        // when the work receipt identifies an unambiguous single responder.
        if(speakers.size!==1 || /[@＠]/u.test(user.body))continue;
        actor=[...speakers][0];
      } else if(!entries.has('自动选人') && !entries.has('群内点名'))continue;
    }
    for(const {seq} of tail)s.run('INSERT OR IGNORE INTO retry_notices(seq,input,actor) VALUES(?,?,?)',seq,user.seq,actor);
  }
}

export function recoverInterruptedTurns(s) {
  s.atomic(()=>{
    const legacy=!s.all('PRAGMA table_info(inflight)').some(column=>column.name==='input');
    if(legacy)s.db.exec('ALTER TABLE inflight ADD COLUMN input INTEGER; ALTER TABLE inflight ADD COLUMN requestedActor TEXT');
    for(const item of s.all('SELECT * FROM inflight')) {
      const body='上次工作中断。'+(item.action ? '请核对最后的动作：'+item.action : '可在这里继续交代。');
      recordFailure(s,item.chat,body,item.input,item.requestedActor);
    }
    if(legacy)importLegacyFailures(s);
    s.run('DELETE FROM inflight');
  });
}

export function latestFailedInput(s,id) {
  const row=s.one(`SELECT u.seq,n.actor FROM visible_messages u JOIN retry_notices n ON n.input=u.seq AND n.replaced=0
    JOIN visible_messages notice ON notice.seq=n.seq
    WHERE u.seq=(SELECT max(seq) FROM visible_messages u WHERE chat=? AND ${userInput})
    AND NOT EXISTS(SELECT 1 FROM archived_bots WHERE id=u.chat)
    AND NOT EXISTS(SELECT 1 FROM visible_messages m WHERE m.chat=u.chat AND m.seq>u.seq
      AND m.author NOT IN ('system','user') AND trim(m.body)<>'')
    AND NOT EXISTS(SELECT 1 FROM chat_checkpoints WHERE chat=u.chat AND cutoffSeq>=u.seq)
    LIMIT 1`,id);
  return row ? {seq:row.seq,...(row.actor && {actor:row.actor})} : null;
}
