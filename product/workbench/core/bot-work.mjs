import { randomUUID } from 'node:crypto';
import { win32, join, isAbsolute, relative, resolve, sep } from 'node:path';
import { mkdir, mkdtemp, open, unlink, rmdir } from 'node:fs/promises';
import { closeSync, createWriteStream, fstatSync, openSync, readSync, statSync } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { localWorkspaceFile } from './path-policy.mjs';
import { groupError } from './group-tools.mjs';

const prefixBytes = 16 * 1024;
export function fileOutline(path, guard, redact) {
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

export function deliveryInfo(path,guard,redact) {
  try {
    if (typeof path!=='string' || !isAbsolute(path) || redact(path)!==path) return null;
    const canonical=guard(path);
    if (redact(canonical)!==canonical) return null;
    const stat=statSync(canonical);
    return stat.isFile() ? {canonical,size:stat.size,modified:stat.mtimeMs} : null;
  } catch { return null; }
}

// One entry per named participant, independent of model turns, tools and engines.
export function botWork(store, clock, redact, guard, safeChatText) {
  store.db.exec(`CREATE TABLE IF NOT EXISTS bot_work(
    id TEXT PRIMARY KEY, chat TEXT NOT NULL REFERENCES chats(id), bot TEXT NOT NULL,
    origin TEXT NOT NULL, parent TEXT, requester TEXT, duty TEXT, state TEXT NOT NULL,
    started INTEGER NOT NULL, ended INTEGER, replySeq INTEGER REFERENCES messages(seq) ON DELETE SET NULL,
    topic TEXT NOT NULL DEFAULT '',summary TEXT NOT NULL DEFAULT '',outputs TEXT NOT NULL DEFAULT '[]');
    CREATE TABLE IF NOT EXISTS duty_run_journal(
      work TEXT PRIMARY KEY REFERENCES bot_work(id) ON DELETE CASCADE,
      stamp INTEGER NOT NULL, steps TEXT NOT NULL DEFAULT '[]', previous TEXT);
    CREATE INDEX IF NOT EXISTS bot_work_actor ON bot_work(bot,started);
    CREATE INDEX IF NOT EXISTS bot_work_completed_day ON bot_work(ended)
      WHERE origin<>'delegation' AND state IN ('已回复','静默结束');
    CREATE INDEX IF NOT EXISTS bot_work_duty_runs ON bot_work(duty,started DESC) WHERE origin='duty';
    CREATE INDEX IF NOT EXISTS bot_work_duty_outputs ON bot_work(duty,ended DESC)
      WHERE outputs<>'[]' AND duty IS NOT NULL;
    CREATE INDEX IF NOT EXISTS bot_work_duty_reports ON bot_work(duty,bot,chat,ended)
      WHERE state='已回复' AND duty IS NOT NULL;
    CREATE INDEX IF NOT EXISTS bot_work_reply ON bot_work(replySeq) WHERE replySeq IS NOT NULL;
    CREATE INDEX IF NOT EXISTS messages_author_seq ON messages(author,seq);
    CREATE INDEX IF NOT EXISTS files_path ON files(path);
    CREATE TABLE IF NOT EXISTS retired_delivery_paths(path TEXT PRIMARY KEY);
    CREATE INDEX IF NOT EXISTS reply_file_path ON reply_links(ref) WHERE kind='files';
    CREATE TABLE IF NOT EXISTS shared_file_authors(seq INTEGER REFERENCES messages(seq) ON DELETE CASCADE,
      path TEXT NOT NULL,bot TEXT NOT NULL,PRIMARY KEY(seq,path));
    UPDATE bot_work SET state='中断待核对' WHERE state='进行中';`);
  if (!store.one("SELECT sql FROM sqlite_master WHERE name='team_outputs'")?.sql.includes('shared_file_authors')) store.atomic(()=>store.db.exec(`
    DROP VIEW IF EXISTS team_outputs;
    CREATE VIEW team_outputs AS
      SELECT w.bot,w.chat,w.origin,j.value AS path,COALESCE(w.ended,w.started) AS stamp,w.topic,w.summary FROM bot_work w,json_each(w.outputs) j
      WHERE w.origin<>'delegation' OR NOT EXISTS(SELECT 1 FROM chats c WHERE c.id=w.chat AND c.kind='group')
      UNION ALL SELECT COALESCE(f.bot,owner.ref,assigned.bot,m.author),m.chat,
        CASE WHEN f.bot IS NOT NULL OR owner.ref IS NOT NULL THEN 'shared' WHEN assigned.id IS NOT NULL THEN 'assignment' ELSE 'legacy' END,
        l.ref,m.stamp,'','' FROM messages m JOIN reply_links l ON l.seq=m.seq
      LEFT JOIN reply_links owner ON owner.seq=m.seq AND owner.kind='shared_author'
      LEFT JOIN shared_file_authors f ON f.seq=m.seq AND f.path=l.ref
      LEFT JOIN reply_links receipt ON receipt.seq=m.seq AND receipt.kind='assignment'
      LEFT JOIN bot_work assigned ON assigned.id=receipt.ref
      WHERE l.kind='files' AND NOT EXISTS(SELECT 1 FROM bot_work w WHERE w.replySeq=m.seq);`));
  function start({id,chat,bot,origin,parent=null,requester=null,duty=null,goal='',state='进行中'}) {
    const topic = redact(goal).trim().split(/\r?\n/,1)[0].slice(0,200);
    store.run("INSERT INTO bot_work(id,chat,bot,origin,parent,requester,duty,state,started,topic) VALUES(?,?,?,?,?,?,?,?,?,?)",
      id,chat,bot,origin,parent,requester,duty,state,clock(),topic);
    return id;
  }
  function finish(id,state,seq=null,reply='') {
    store.run("UPDATE bot_work SET state=?,ended=?,replySeq=?,summary=? WHERE id=? AND state IN ('进行中','排队中')",
      state,clock(),seq,redact(reply).trim().split(/\r?\n/,1)[0].slice(0,300),id);
  }
  function file(id,path) {
    store.run(`UPDATE bot_work SET outputs=json_insert(outputs,'$[#]',?) WHERE id=?
      AND NOT EXISTS(SELECT 1 FROM json_each(outputs) WHERE value=?)`,path,id,path);
  }
  // A background job runs in the specialist's DM, but reports to the issuer.
  // Only members of the originating group may look up that group's material.
  function audience(ctx) {
    if(!ctx.assignment) return ctx;
    const group=store.one("SELECT id FROM chats WHERE id=? AND kind='group' AND EXISTS(SELECT 1 FROM json_each(members) WHERE value=?)",ctx.assignment.origin,ctx.chain.at(-1));
    return {...ctx,chat:group?.id??null,group:!!group};
  }
  function inspect(ctx,viewer,target) {
    const personal = ctx.chat===viewer && !ctx.nested && !ctx.duty && !ctx.assignment;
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
      const files = hidden || row.chat!==ctx.chat ? [] : describeFiles(JSON.parse(outputs));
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
        const files = chat===ctx.chat ? describeFiles(links.map(l=>l.ref)) : [];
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
    const recent = rows.map(({chat,origin,state,started,updatedAt,outputs})=>{
      const recorded=JSON.parse(outputs);
      const shareNames = chat===ctx.chat && !(origin==='delegation' && ctx.group);
      const paths=shareNames ? recorded.filter(available) : [];
      return {origin,state,started,updatedAt,outputCount:shareNames?paths.length:recorded.length,...(shareNames?{deliveries:paths.slice(0,3).map(p=>redact(win32.basename(p)).slice(0,120)),
        paths:paths.filter(p=>p.length<=300).slice(0,2)}:{}),
        ...(origin==='legacy'?{attribution:'早期记录'}:{})};
    });
    return recent;
  }
  function available(path) {
    return !!deliveryInfo(path,guard,redact);
  }
  function describeFiles(paths) {
    return paths.slice(0,10).filter(available).map(path=>({name:win32.basename(path),outline:fileOutline(path,guard,redact)}));
  }
  // Persist only the displayed operation and its status. Command arguments, tool output and file contents stay out.
  function reviewText(value,limit){
    return redact(value)
      .replace(/\b(Bearer|Basic)\s+[^\s,;]+/gi,'$1 [已隐藏]')
      .replace(/((?:api[_-]?key|access[_-]?token|password|client[_-]?secret)\s*["']?\s*[:=]\s*["']?)[^\s"',;&}]+/gi,'$1[已隐藏]')
      .slice(0,limit);
  }
  function checkpointDuty(workId,steps) {
    const safe=steps.slice(-13).map(step=>({
      label:reviewText(step.label,80),status:reviewText(step.status,30),
      ...(step.target && {target:reviewText(step.target,140)})
    }));
    store.run(`INSERT INTO duty_run_journal(work,stamp,steps) VALUES(?,?,?)
      ON CONFLICT(work) DO UPDATE SET stamp=excluded.stamp,steps=excluded.steps WHERE steps<>excluded.steps`,
      workId,clock(),JSON.stringify(safe));
  }
  function interruption(d) {
    if(d.reviewNote)return {reason:reviewText(d.reviewNote,240),at:null,outputs:[],steps:[]};
    const row=store.one(`SELECT w.state,w.started,w.ended,w.summary,w.outputs,j.stamp,j.previous,
      COALESCE(j.steps,(SELECT l.ref FROM reply_links l JOIN messages m ON m.seq=l.seq
        WHERE l.seq=w.replySeq AND m.chat=w.chat AND m.author IN (w.bot,'system') AND l.kind='activity'
        AND CASE WHEN json_valid(l.ref) THEN json_type(l.ref)='array' ELSE 0 END LIMIT 1)) AS steps
      FROM bot_work w LEFT JOIN duty_run_journal j ON j.work=w.id
      WHERE w.duty=? AND w.chat=? AND w.bot=? AND w.origin='duty' ORDER BY w.started DESC,w.rowid DESC LIMIT 1`,d.id,d.chat,d.bot);
    const fallback='上次执行中断，实际结果待核对。';
    if(!row)return {reason:fallback,at:null,outputs:[],steps:[]};
    const prior=JSON.parse(row.previous || '{}');
    const files=[...new Set([...JSON.parse(row.outputs),...(prior.outputs || [])])];
    const steps=[...(prior.steps || []),...JSON.parse(row.steps || '[]')].filter(step=>typeof step?.label==='string');
    return {reason:reviewText(row.summary || (row.state==='已回复'?'上次已登记回复，请核实实际交付。':fallback),240),
      at:row.ended ?? row.stamp ?? row.started,outputs:files.slice(0,12).map(p=>reviewText(p,512)),
      historyIncomplete:prior.historyIncomplete===true || steps.length>12 || !steps.length || prior.steps?.length===0,
      steps:steps.slice(-12).map(step=>({label:reviewText(step.label,80),target:reviewText(step.target,140),
        status:['执行中','准备','待确认'].includes(step.status)?'中断，结果未知':redact(step.status).slice(0,30)}))};
  }
  function startDuty(d,previous){
    const id=start({id:randomUUID(),chat:d.chat,bot:d.bot,origin:'duty',duty:d.id,goal:safeChatText(d.goal)});
    if(previous)store.run('INSERT INTO duty_run_journal(work,stamp,previous) VALUES(?,?,?)',id,clock(),JSON.stringify(previous));
    return id;
  }
  function dutyReports({id,chat,bot}) {
    return store.all(`SELECT ended,topic,summary FROM bot_work WHERE duty=? AND bot=? AND chat=?
      AND state='已回复' ORDER BY ended DESC,rowid DESC LIMIT 3`,id,bot,chat)
      .map(({ended,topic,summary})=>({ended,topic:safeChatText(topic),summary:safeChatText(summary)}));
  }
  function dutyIndex({id,chat,bot}) {
    const rows=store.all(`SELECT ended,topic,summary,outputs FROM bot_work WHERE duty=? AND bot=? AND chat=?
      AND state IN ('已回复','静默结束') AND outputs<>'[]' ORDER BY ended DESC,rowid DESC LIMIT 5`,id,bot,chat);
    return rows.map(({ended,topic,summary,outputs})=>({ended,topic:safeChatText(topic).slice(0,120),summary:safeChatText(summary).slice(0,160),
      files:JSON.parse(outputs).filter(path=>path.length<=512 && available(path)).slice(0,2)
        .map(path=>({name:win32.basename(path),path,outline:fileOutline(path,guard,redact)}))}));
  }
  function brief(ctx,row,files) {
    // Stored goals and reply excerpts belong to their conversation. Across rooms,
    // derive the brief exclusively from material already shared for handoff.
    const sameAudience = ctx.chat===row.chat && !ctx.nested && !(ctx.group && row.origin==='delegation');
    const outline = files.find(f=>f.outline)?.outline || '';
    return {topic:redact((sameAudience && row.topic) || outline.split(' · ',1)[0] || files[0]?.name || '').slice(0,160),
      summary:redact((sameAudience && row.summary) || outline).slice(0,160)};
  }
  // A forwarded snapshot belongs to the receiving room even after its author leaves.
  const visibleOutput=`(t.origin='shared' OR EXISTS(SELECT 1 FROM bots b WHERE b.id=t.bot
    AND NOT EXISTS(SELECT 1 FROM archived_bots a WHERE a.id=b.id)))`;
  function output(path,ctx) {
    return store.one(`SELECT t.bot FROM team_outputs t WHERE t.path=? AND t.chat=?
      AND (?=0 OR t.origin<>'delegation') AND ${visibleOutput}
      ORDER BY stamp DESC LIMIT 1`,path,ctx.chat,Number(!!ctx.group));
  }
  function sharedPath(path,ctx) { return !!output(path,ctx) && available(path); }
  function assertAudience(path,ctx) {
    if(ctx.assignment && !ctx.nested && store.one("SELECT 1 FROM bot_work w,json_each(w.outputs) f WHERE w.id=? AND f.value=?",ctx.assignment.id,path)) return;
    ctx=audience(ctx);
    // Native search checks every candidate. Ordinary local files have no record
    // in either index and need no work-history lookup.
    const registered=ctx.discussion || store.one('SELECT 1 FROM retired_delivery_paths WHERE path=?',path)
      || store.one('SELECT 1 FROM files WHERE path=? LIMIT 1',path)
      || store.one("SELECT 1 FROM reply_links WHERE kind='files' AND ref=? LIMIT 1",path);
    if (registered && !output(path,ctx))
      throw Object.assign(Error('该文件不属于本会话的共享交付。请在原会话选择交付并转发。'), {code:'E_PATH_AUDIENCE'});
  }
  // A forwarded attachment keeps the version the user shared.
  async function postFiles(ctx,author,group,body,inputs,workspace,privateRequest,recheck,onPosted) {
    ctx=audience(ctx);
    function sourceInfo(input) {
      const raw=resolve(workspace,input), rel=relative(workspace,raw);
      if (!isAbsolute(input) && (isAbsolute(rel) || rel==='..' || rel.startsWith('..'+sep))) return;
      const source=guard(raw);
      if (relative(raw,source) || redact(raw)!==raw || redact(source)!==source) return;
      let owner=output(source,ctx)?.bot;
      if (!owner && privateRequest && localWorkspaceFile(workspace,raw,guard,redact)) {
        assertAudience(source,ctx);
        if (!store.one('SELECT 1 FROM team_outputs WHERE path=? LIMIT 1',source)) owner=author;
      }
      if (owner) {
        const stat=statSync(source,{bigint:true,throwIfNoEntry:false});
        if (stat?.isFile()) return {source,owner,stat};
      }
    }
    const sameVersion=(a,b)=>a.dev===b.dev && a.ino===b.ino && a.size===b.size && a.ctimeNs===b.ctimeNs && a.mtimeNs===b.mtimeNs;
    const copies=[];
    try {
      const base=join(guard('.'),'shared-files',group);
      if (relative(base,guard(base))) throw groupError('群共享目录已变更，请重新选择。');
      await mkdir(base,{recursive:true});
      const seen=new Set();
      for (const input of inputs) {
        const info=sourceInfo(input);
        if (!info) throw groupError('只能转发当前会话已登记的交付或本人私聊中工作区内可共享的文件。');
        if (seen.has(info.source)) continue;
        seen.add(info.source);
        const dir=await mkdtemp(join(base,'post-'));
        const path=join(dir,win32.basename(info.source));
        copies.push({...info,input,dir,path});
        if (relative(path,guard(path))) throw groupError('群共享目录已变更，请重新选择。');
        const fd=await open(info.source,'r');
        try {
          if (!sameVersion(info.stat,await fd.stat({bigint:true}))) throw groupError('文件已变更，请重新选择。');
          await pipeline(fd.createReadStream(),createWriteStream(path,{flags:'wx'}));
        } finally { await fd.close(); }
      }
      recheck();
      for (const copy of copies) {
        const fresh=sourceInfo(copy.input);
        if (!fresh || fresh.owner!==copy.owner || !sameVersion(copy.stat,fresh.stat) ||
            relative(copy.path,guard(copy.path)) || !available(copy.path))
          throw groupError('文件已变更，请重新选择。');
      }
      store.atomic(()=>{
        const seq=store.append(group,author,body).lastInsertRowid;
        for (const {path,owner} of copies) {
          store.run('INSERT INTO shared_file_authors VALUES(?,?,?)',seq,path,owner);
          store.run("INSERT INTO reply_links VALUES(?,'files',?)",seq,path);
          store.run('INSERT INTO files VALUES(?,?)',group,path);
        }
        onPosted?.(seq);
      });
    } catch (error) {
      for (const {dir,path} of copies) {
        // Do not follow a replaced parent when discarding a failed snapshot.
        try { if (relative(dir,guard(dir))) continue; } catch { continue; }
        await unlink(path).catch(()=>{});
        await rmdir(dir).catch(()=>{});
      }
      if (error.code==='E_GROUP_ACTION' || ctx.signal.aborted) throw error;
      throw groupError('无法共享该文件，请核对本会话交付范围、文件路径与可读权限。');
    }
  }
  function deliverables({botId=null,query=''}={},limit=20,ctx={},includeBrief=true) {
    const result=[],seen=new Set();
    for (const row of store.db.prepare(`SELECT t.*,COALESCE(b.name,d.name) AS botName FROM team_outputs t
      LEFT JOIN bots b ON b.id=t.bot LEFT JOIN deleted_bots d ON d.id=t.bot
      WHERE t.chat=? AND (? IS NULL OR bot=?) AND ${visibleOutput}
      ORDER BY stamp DESC`).iterate(ctx.chat,botId,botId)) {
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
  function readOwn(id,{chatId=null,query='',limit=5}={},ctx={}) {
    // Cross-room continuity uses selfIndex; detailed excerpts stay with their audience.
    if (!ctx.chat || (chatId && chatId!==ctx.chat)) return {records:[],excerpts:[]};
    chatId = ctx.chat;
    const count=Math.max(1,Math.min(10,Math.trunc(limit)||5));
    const access="EXISTS(SELECT 1 FROM chats c,json_each(c.members) m WHERE c.id=w.chat AND m.value=?)";
    const records=store.all(`SELECT origin,state,topic,summary,outputs,started FROM bot_work w WHERE w.bot=?
      AND (?=0 OR w.origin<>'delegation') AND (w.origin='delegation' OR ${access}) AND (? IS NULL OR w.chat=?) AND instr(topic||summary,?)>0
      ORDER BY started DESC,rowid DESC LIMIT ?`,id,Number(!!ctx.group),id,chatId,chatId,query,count);
    const excerpts=store.all(`SELECT m.chat,m.seq,substr(m.body,1,480) AS excerpt FROM messages m JOIN chats c ON c.id=m.chat
      WHERE EXISTS(SELECT 1 FROM json_each(c.members) WHERE value=?) AND (m.author=? OR (c.id=? AND m.author='user'))
      AND (? IS NULL OR m.chat=?) AND instr(m.body,?)>0 ORDER BY m.seq DESC LIMIT ?`,id,id,id,chatId,chatId,query,count);
    return {records:records.map(({outputs,...r})=>({...r,deliveries:JSON.parse(outputs).filter(path=>sharedPath(path,ctx)).slice(0,10)})),excerpts};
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
        result.recentWork=selfIndex({...ctx,workId:''},b.id).map(r=>({source:r.origin,status:r.state,updatedAt:r.updatedAt,
          goal:r.deliveries?.join('、') || titles[r.origin],deliverables:r.deliveries||[],attribution:r.attribution}));
      }
      return result;
    });
  }
  return {start,startDuty,interruption,checkpointDuty,finish,file,assertAudience,postFiles,audience,dutyIndex,dutyReports,
    inspect:(ctx,viewer,target)=>inspect(audience(ctx),viewer,target),
    selfIndex:(ctx,id,redact)=>selfIndex(audience(ctx),id,redact),
    roster:(bots,pending,details,ctx={})=>roster(bots,pending,details,audience(ctx)),
    readOwn:(id,args,ctx={})=>readOwn(id,args,audience(ctx)),
    deliverables:(args,limit,ctx={},brief)=>deliverables(args,limit,audience(ctx),brief),
    sharedPath:(path,ctx)=>sharedPath(path,audience(ctx))};
}
