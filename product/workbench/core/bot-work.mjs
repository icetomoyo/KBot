import { win32 } from 'node:path';
import { closeSync, fstatSync, openSync, readSync, statSync } from 'node:fs';

const prefixBytes = 16 * 1024;
function fileOutline(path, guard, redact) {
  const ext = win32.extname(path).toLowerCase();
  if (!['.md','.markdown','.txt'].includes(ext)) return '';
  let fd;
  try {
    fd = openSync(guard(path),'r');
    const opened = fstatSync(fd,{bigint:true});
    const checked = statSync(guard(path),{bigint:true});
    if (!opened.isFile() || opened.dev !== checked.dev || opened.ino !== checked.ino) return '';
    const bytes = Buffer.alloc(prefixBytes);
    const n = readSync(fd,bytes,0,bytes.length,0);
    const clipped = opened.size > n;
    let text = new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,n),{stream:clipped});
    if (/[\x00-\x08\x0e-\x1f]/.test(text)) return '';
    if (clipped) text = text.slice(0,Math.max(0,text.lastIndexOf('\n')));
    const lines = [], markdown = ext !== '.txt';
    let fence = '';
    for (const line of redact(text).split(/\r?\n/)) {
      if (markdown) {
        const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
        if (marker) {
          if (!fence) fence = marker[1];
          else if (marker[1].startsWith(fence) && !marker[2].trim()) fence = '';
          continue;
        }
        const heading = !fence && /^ {0,3}#{1,2}\s+(.+?)\s*$/.exec(line);
        if (heading) lines.push(heading[1].replace(/\s+#+$/,'').trim());
      } else if (line.trim()) lines.push(line.trim());
      if (lines.length === (markdown ? 9 : 2)) break;
    }
    return lines.join(' · ').slice(0,markdown ? 240 : 160);
  } catch { return ''; }
  finally { if (fd !== undefined) closeSync(fd); }
}

// One entry per named participant, independent of model turns, tools and engines.
export function botWork(store, clock, redact, guard) {
  store.db.exec(`CREATE TABLE IF NOT EXISTS bot_work(
    id TEXT PRIMARY KEY, chat TEXT NOT NULL REFERENCES chats(id), bot TEXT NOT NULL,
    origin TEXT NOT NULL, parent TEXT, requester TEXT, duty TEXT, state TEXT NOT NULL,
    started INTEGER NOT NULL, ended INTEGER, replySeq INTEGER REFERENCES messages(seq) ON DELETE SET NULL,
    topic TEXT NOT NULL DEFAULT '',summary TEXT NOT NULL DEFAULT '',outputs TEXT NOT NULL DEFAULT '[]');
    CREATE INDEX IF NOT EXISTS bot_work_actor ON bot_work(bot,started);
    CREATE INDEX IF NOT EXISTS bot_work_reply ON bot_work(replySeq) WHERE replySeq IS NOT NULL;
    CREATE INDEX IF NOT EXISTS messages_author_seq ON messages(author,seq);
    UPDATE bot_work SET state='中断待核对' WHERE state='进行中';`);
  if (!store.all('PRAGMA table_info(team_outputs)').some(c=>c.name==='topic')) store.atomic(()=>store.db.exec(`
    DROP VIEW IF EXISTS team_outputs;
    CREATE VIEW team_outputs AS
      SELECT w.bot,w.chat,w.origin,j.value AS path,COALESCE(w.ended,w.started) AS stamp,w.topic,w.summary FROM bot_work w,json_each(w.outputs) j
      WHERE w.origin<>'delegation' OR NOT EXISTS(SELECT 1 FROM chats c WHERE c.id=w.chat AND c.kind='group')
      UNION ALL SELECT m.author,m.chat,'legacy',l.ref,m.stamp,'','' FROM messages m JOIN reply_links l ON l.seq=m.seq
      WHERE l.kind='files' AND NOT EXISTS(SELECT 1 FROM bot_work w WHERE w.replySeq=m.seq);`));
  function start({id,chat,bot,origin,parent=null,requester=null,duty=null,goal='',state='进行中'}) {
    const topic = redact(goal).trim().split(/\r?\n/,1)[0].slice(0,200);
    store.run("INSERT INTO bot_work(id,chat,bot,origin,parent,requester,duty,state,started,topic) VALUES(?,?,?,?,?,?,?,?,?,?)",
      id,chat,bot,origin,parent,requester,duty,state,clock(),topic);
    return id;
  }
  function finish(id,state,seq=null,reply='') {
    if (state==='静默结束') store.run("DELETE FROM bot_work WHERE id=? AND outputs='[]' AND NOT EXISTS(SELECT 1 FROM bot_work WHERE parent=?)",id,id);
    store.run("UPDATE bot_work SET state=?,ended=?,replySeq=?,summary=? WHERE id=? AND state IN ('进行中','排队中')",
      state,clock(),seq,redact(reply).trim().split(/\r?\n/,1)[0].slice(0,300),id);
  }
  function file(id,path) {
    store.run(`UPDATE bot_work SET outputs=json_insert(outputs,'$[#]',?) WHERE id=?
      AND NOT EXISTS(SELECT 1 FROM json_each(outputs) WHERE value=?)`,path,id,path);
  }
  function inspect(ctx,viewer,target) {
    const personal = ctx.chat===viewer && !ctx.nested && !ctx.duty;
    const supervisor = personal && viewer==='kbot';
    const chats = new Set([ctx.chat]);
    if (supervisor) chats.add(target.id);
    if (personal) for (const row of store.all("SELECT id FROM chats WHERE kind='group' AND EXISTS (SELECT 1 FROM json_each(members) WHERE value=?)",viewer))
      chats.add(row.id);
    const scope = JSON.stringify([...chats]);
    const visible = `chat IN (SELECT value FROM json_each(?)) AND id<>? AND (CASE WHEN origin='delegation'
      THEN (requester=? OR bot=? OR (? AND chat=?)) ELSE ? END)`;
    const args = [scope,ctx.workId,viewer,viewer,Number(supervisor),target.id,Number(!ctx.nested)];
    const rows = store.all(`SELECT id,chat,origin,parent,requester,duty,state,started,ended,replySeq,topic,summary,outputs FROM bot_work
      WHERE bot=? AND ${visible} ORDER BY started DESC,rowid DESC LIMIT 8`,target.id,...args);
    const running = !!store.one(`SELECT 1 FROM bot_work WHERE bot=? AND state='进行中' AND ${visible} LIMIT 1`,target.id,...args);
    const recent = rows.map(({outputs,topic,summary,...row})=>{
      const hidden = ctx.group && row.origin==='delegation';
      const files = hidden ? [] : describeFiles(JSON.parse(outputs));
      return {...row, ...brief(ctx,{...row,topic,summary},files), deliverables:files,
        deliveries:files.map(f=>f.name),evidence:'工作记录'};
    });
    // Old profiles have reply and delegation receipts, but no start time or reliable trigger.
    if (!ctx.nested) {
      const replies = store.all(`SELECT m.seq,m.chat,m.stamp FROM messages m WHERE m.author=?
        AND m.chat IN (SELECT value FROM json_each(?))
        AND NOT EXISTS(SELECT 1 FROM bot_work w WHERE w.replySeq=m.seq)
        AND m.seq NOT IN (SELECT n.value FROM reply_links l,json_each(l.ref,'$.notes') n WHERE l.kind='progress' AND n.type='integer')
        ORDER BY m.seq DESC LIMIT 8`,target.id,scope);
      for (const {seq,chat,stamp} of replies) {
        const links = store.all("SELECT ref FROM reply_links WHERE seq=? AND kind='files' LIMIT 10",seq);
        const files = describeFiles(links.map(l=>l.ref));
        recent.push({chat,replySeq:seq,ended:stamp,state:'已回复',origin:'legacy',attribution:'早期记录',evidence:'旧回复记录',
          ...brief(ctx,{chat,origin:'legacy'},files),deliverables:files,linkedDeliveries:files.map(f=>f.name)});
      }
    }
    const oldDelegations = store.all(`SELECT d.id,d.status FROM delegations d WHERE d.helper=?
      AND d.chat IN (SELECT value FROM json_each(?)) AND (d.owner=? OR d.helper=? OR (? AND d.chat=?))
      AND NOT EXISTS(SELECT 1 FROM bot_work w WHERE w.id=d.id) ORDER BY d.rowid DESC LIMIT 5`,
      target.id,scope,viewer,viewer,Number(supervisor),target.id);
    const last = !ctx.nested && store.one('SELECT MAX(stamp) AS stamp FROM messages WHERE author=? AND chat IN (SELECT value FROM json_each(?))',target.id,scope);
    return {bot:target.name,scope:supervisor?'同事私聊、主 Bot 私聊与主 Bot 所在群的可见记录':
      personal?'本私聊及本人所在群的可见记录':'本会话的可见记录',running,lastReplyAt:last?.stamp??null,
      recent:recent.sort((a,b)=>(b.ended??b.started)-(a.ended??a.started)).slice(0,8),oldDelegations,
      ...(viewer===target.id?{ownRecentAcrossChats:selfIndex(ctx,viewer)}:{})};
  }
  // A Bot may recognise its own past work across rooms. Private titles and
  // filenames stay in their audience; an index entry alone grants no file access.
  function selfIndex(ctx,id,redact=s=>s) {
    const rows = store.all(`SELECT chat,origin,state,started,updatedAt,outputs FROM (
      SELECT chat,origin,state,started,COALESCE(ended,started) AS updatedAt,outputs FROM bot_work WHERE bot=? AND id<>?
      UNION ALL SELECT m.chat,'legacy','已回复',m.stamp,m.stamp,(SELECT json_group_array(l.ref) FROM reply_links l
        WHERE l.seq=m.seq AND l.kind='files') FROM messages m WHERE m.author=?
        AND NOT EXISTS(SELECT 1 FROM bot_work w WHERE w.replySeq=m.seq)
        AND m.seq NOT IN (SELECT n.value FROM reply_links l,json_each(l.ref,'$.notes') n WHERE l.kind='progress' AND n.type='integer')
      ) ORDER BY updatedAt DESC,started DESC LIMIT 3`,id,ctx.workId,id);
    return rows.map(({chat,origin,state,started,updatedAt,outputs})=>{
      const paths=JSON.parse(outputs).filter(available), names=paths.map(name=>win32.basename(name));
      const shareNames = origin!=='delegation' || chat===ctx.chat && !ctx.group;
      return {origin,state,started,updatedAt,outputCount:names.length,...(shareNames?{deliveries:names.slice(0,3).map(n=>redact(n).slice(0,120)),
        paths:paths.filter(p=>p.length<=300).slice(0,2)}:{}),
        ...(origin==='legacy'?{attribution:'早期记录'}:{})};
    });
  }
  function available(path) {
    try {return redact(path)===path && statSync(guard(path)).isFile();} catch {return false;}
  }
  function describeFiles(paths) {
    return paths.slice(0,10).filter(available).map(path=>({name:win32.basename(path),outline:fileOutline(path,guard,redact)}));
  }
  function brief(ctx,row,files) {
    // Stored goals and reply excerpts belong to their conversation. Across rooms,
    // derive the brief exclusively from material already shared for handoff.
    const sameAudience = ctx.chat===row.chat && !ctx.nested && !(ctx.group && row.origin==='delegation');
    const outline = files.find(f=>f.outline)?.outline || '';
    return {topic:redact((sameAudience && row.topic) || outline.split(' · ',1)[0] || files[0]?.name || '').slice(0,160),
      summary:redact((sameAudience && row.summary) || outline).slice(0,160)};
  }
  function sharedPath(path) {
    return !!store.one('SELECT 1 FROM team_outputs t JOIN bots b ON b.id=t.bot WHERE t.path=? AND NOT EXISTS(SELECT 1 FROM archived_bots a WHERE a.id=b.id) LIMIT 1',path) && available(path);
  }
  function deliverables({botId=null,query=''}={},limit=20,ctx={},includeBrief=true) {
    const result=[],seen=new Set();
    for (const row of store.db.prepare(`SELECT t.*,b.name AS botName FROM team_outputs t JOIN bots b ON b.id=t.bot
      WHERE (? IS NULL OR bot=?) AND NOT EXISTS(SELECT 1 FROM archived_bots a WHERE a.id=b.id)
      ORDER BY stamp DESC`).iterate(botId,botId)) {
      const name=win32.basename(row.path),key=row.bot+'\n'+row.path;
      if ((ctx.group && row.origin==='delegation') || seen.has(key) || !name.toLowerCase().includes(query.toLowerCase())) continue;
      seen.add(key);
      if(!available(row.path)) continue;
      const detail = includeBrief ? {name,outline:fileOutline(row.path,guard,redact)} : null;
      result.push({name,path:row.path,botId:row.origin==='legacy'?null:row.bot,botName:row.origin==='legacy'?null:row.botName,
        replyBotId:row.bot,attribution:row.origin==='legacy'?'早期记录':'实际写入',chat:row.chat,updatedAt:row.stamp,goal:name,
        ...(detail && {origin:row.origin,outline:detail.outline,...brief(ctx,row,[detail])})});
      if(result.length===limit) break;
    }
    return result;
  }
  function readOwn(id,{chatId=null,query='',limit=5}={}) {
    const count=Math.max(1,Math.min(10,Math.trunc(limit)||5));
    const access="EXISTS(SELECT 1 FROM chats c,json_each(c.members) m WHERE c.id=w.chat AND m.value=?)";
    const records=store.all(`SELECT origin,state,topic,summary,outputs,started FROM bot_work w WHERE w.bot=?
      AND (w.origin='delegation' OR ${access}) AND (? IS NULL OR w.chat=?) AND instr(topic||summary,?)>0
      ORDER BY started DESC,rowid DESC LIMIT ?`,id,id,chatId,chatId,query,count);
    const excerpts=store.all(`SELECT m.chat,m.seq,substr(m.body,1,480) AS excerpt FROM messages m JOIN chats c ON c.id=m.chat
      WHERE EXISTS(SELECT 1 FROM json_each(c.members) WHERE value=?) AND (m.author=? OR (c.id=? AND m.author='user'))
      AND (? IS NULL OR m.chat=?) AND instr(m.body,?)>0 ORDER BY m.seq DESC LIMIT ?`,id,id,id,chatId,chatId,query,count);
    return {records:records.map(({outputs,...r})=>({...r,deliveries:JSON.parse(outputs).slice(0,10)})),excerpts};
  }
  function roster(bots,pending,details=true,ctx={}) {
    const recent = new Map(store.all(`SELECT bot,MAX(stamp) AS lastActiveAt,MAX(active) AS busy FROM (
      SELECT bot,MAX(COALESCE(ended,started)) AS stamp,MAX(state='进行中') AS active FROM bot_work GROUP BY bot
      UNION ALL SELECT author,MAX(stamp),0 FROM messages GROUP BY author) GROUP BY bot`).map(row=>[row.bot,row]));
    const duties = new Map(store.all('SELECT bot,count(*) AS n FROM duties WHERE enabled=1 GROUP BY bot').map(row=>[row.bot,row.n]));
    const waiting = new Set([...pending.values()].map(p=>p.bot));
    return bots.map(b=>{
      const busy=!!recent.get(b.id)?.busy,wait=waiting.has(b.id);
      const result={...b,busy,waitingForApproval:wait,currentActivity:wait?'等待确认':busy?'工作中':null,
        lastActiveAt:recent.get(b.id)?.lastActiveAt??null,dutyCount:duties.get(b.id)??0};
      if(details){
        result.recentDeliveries=deliverables({botId:b.id},5,ctx,false);
        const titles={direct:'私聊答复',group:'群内工作',delegation:'同事咨询',assignment:'后台派单',duty:'长期职责',legacy:'历史回复'};
        result.recentWork=selfIndex({workId:''},b.id).map(r=>({source:r.origin,status:r.state,updatedAt:r.updatedAt,
          goal:r.deliveries?.join('、') || titles[r.origin],deliverables:r.deliveries||[],attribution:r.attribution}));
      }
      return result;
    });
  }
  return {start,finish,file,inspect,selfIndex,roster,readOwn,deliverables,sharedPath};
}
