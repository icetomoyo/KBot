import {createHash,randomUUID} from 'node:crypto';
import {basename,isAbsolute} from 'node:path';
import {statSync} from 'node:fs';

export function teamAssignments({s,goals,work,queue,bot,publicBot,parts,drain,changed,redact,guard}) {
  s.db.exec('CREATE TABLE IF NOT EXISTS work_assignments(id TEXT PRIMARY KEY REFERENCES bot_work(id) ON DELETE CASCADE, origin TEXT, returnBot TEXT, requestKey TEXT UNIQUE)');
  if (!s.all('PRAGMA table_info(work_assignments)').some(c=>c.name==='synthesis'))
    s.db.exec('ALTER TABLE work_assignments ADD COLUMN synthesis INTEGER NOT NULL DEFAULT 0');
  if (!s.all('PRAGMA table_info(work_assignments)').some(c=>c.name==='waiting'))
    s.db.exec('ALTER TABLE work_assignments ADD COLUMN waiting TEXT');
  s.run("UPDATE queued_inputs SET payload=json_remove(payload,'$.text') WHERE json_type(payload,'$.synthesis')='text' AND json_type(payload,'$.text') IS NOT NULL");
  function target(id) {
    const member=typeof id==='string' && bot(id);
    if (!member) throw Object.assign(Error('接单同事不存在或已归档'), {code:'E_BOT_UNKNOWN'});
    if (!publicBot(member).configured) throw Object.assign(Error('接单同事连接尚未就绪'), {code:'E_BOT_CONNECTION'});
    return member;
  }
  function images(job) {
    const recipient=target(job.botId);
    if(job.refs.length && !publicBot(recipient).capabilities.imageInput) throw Error('接单同事当前模型无法接收图片');
    return parts.resolveRefs(job.origin,job.issuer,job.refs,job.refs);
  }
  function fileGrant(ctx,paths) {
    if(!Array.isArray(paths) || paths.length>8 || paths.some(path=>typeof path!=='string' || !isAbsolute(path)))
      throw Error('随单文件请提供至多八条已获准的绝对路径');
    const files=[],selected=[];
    for(const input of paths){
      const path=guard(input);
      const fromMessage=!ctx.nested && !ctx.assignment && !ctx.duty && ctx.selectedFiles?.some(value=>{
        try{return guard(value)===path;}catch{return false;}
      });
      if(fromMessage)
        selected.push(path);
      else if(!work.sharedPath(path,ctx)) throw Error('随单文件需由用户在本条消息选择，或来自原会话的可见交付');
      files.push(path);
    }
    return {files:[...new Set(files)],selected:[...new Set(selected)]};
  }
  function assignmentText(job) {
    return (job.supplemented?'继续原派单：':'来自 '+bot(job.issuer).name+' 的后台派单：')+job.goal+
      (job.material?'\n随单材料：'+job.material:'')+(job.files?.length?'\n只读随单文件：'+JSON.stringify(job.files):'')+
      (job.supplemented?'\n本单已经补件一次。请按现有证据交回结论。仍有缺项时明确写出异议、影响和待核事实，交给原接单人与用户商量下一步。':'');
  }
  function assign(ctx,issuer,options) {
    if(ctx.longGoal)return goals.assign(ctx,issuer,options,link=>createAssignment(ctx,issuer,options,link));
    if(options.autonomous!=null || options.tokenBudget!=null)throw Error('自主派单需要活跃的长程目标');
    return createAssignment(ctx,issuer,options);
  }
  function createAssignment(ctx,issuer,{botId,goal,material='',imageRefs=[],files=[],summarize=false,autonomous=false,tokenBudget},link) {
    const recipient=target(botId);
    const chain=[...new Set([...(ctx.policyChain||[]),...ctx.chain])];
    if(chain.includes(botId)) throw Error('不能向自己或这条派单链上的同事重复派单');
    if(!goal?.trim() || goal.length>4000 || material.length>32000) throw Error('请提供简明目标和必要材料');
    parts.resolveRefs(ctx.chat,issuer,imageRefs,ctx.imageRefs);
    if(imageRefs.length && !publicBot(recipient).capabilities.imageInput) throw Error('接单同事当前模型无法接收图片');
    const grant=fileGrant(ctx,files);
    files=grant.files;
    const key=createHash('sha256').update(JSON.stringify([ctx.workId,issuer,botId,goal,material,imageRefs,...(files.length?[files]:[])])).digest('hex');
    const existing=s.one('SELECT w.id,w.state FROM work_assignments a JOIN bot_work w ON w.id=a.id WHERE requestKey=?',key);
    if(existing) {
      if(!link && summarize===true) s.run('UPDATE work_assignments SET synthesis=1 WHERE id=? AND synthesis=0',existing.id);
      return JSON.stringify({status:existing.state,id:existing.id,bot:recipient.name});
    }
    const job={id:randomUUID(),origin:ctx.chat,parent:ctx.workId,...(link && {goalId:link.goalId,autonomous,tokenBudget,session:ctx.longGoal.session,anchor:ctx.userSeq}),issuer,returnBot:ctx.chain[0],botId,goal:redact(goal),
      material:redact(material),refs:imageRefs,files,selected:grant.selected,chain,policyGoal:redact(ctx.policyGoal || ctx.goal)};
    const text=assignmentText(job);
    s.atomic(()=>{
      work.start({id:job.id,chat:botId,bot:botId,origin:'assignment',parent:job.parent,requester:issuer,goal:job.goal,state:'排队中'});
      if(link)s.run('UPDATE bot_work SET goal_id=?,autonomous=?,sub_budget=?,rework_count=?,rework_root=? WHERE id=?',
        link.goalId,Number(autonomous),tokenBudget??null,link.rework,link.root??null,job.id);
      s.run('INSERT INTO work_assignments(id,origin,returnBot,requestKey,synthesis) VALUES(?,?,?,?,?)',job.id,ctx.chat,job.returnBot,key,Number(!link && summarize===true));
      queue.add(botId,{text,actor:botId,assignment:job},text,queue.head(botId)?.paused || '');
    });
    changed();
    setImmediate(()=>drain(botId));
    return JSON.stringify({status:'已派单',id:job.id,bot:recipient.name});
  }
  function visible(job) {
    const room=s.one('SELECT members FROM chats WHERE id=?',job.origin);
    return room && bot(job.returnBot) && JSON.parse(room.members).includes(job.returnBot)
      && s.one('SELECT 1 FROM bot_work WHERE id=? AND chat=?',job.parent,job.origin);
  }
  function validate(job) {
    if(!visible(job) || job.chain.some(id=>!bot(id)))
      throw Error('发起工作或同事已不可用');
    const scope={chat:job.origin,group:s.one('SELECT kind FROM chats WHERE id=?',job.origin)?.kind==='group'};
    for(const path of job.files ?? [])
      if(guard(path)!==path || !statSync(path,{throwIfNoEntry:false})?.isFile() || !(job.selected?.includes(path) || work.sharedPath(path,scope)))
        throw Error('随单文件已不可用，请在原会话核对');
    return images(job);
  }
  function claim(job) {
    const blocks=validate(job);
    if(!s.run("UPDATE bot_work SET state='进行中' WHERE id=? AND state='排队中'",job.id).changes) throw Error('此派单已处理');
    return blocks;
  }
  function pause(job,question,seq) {
    if (!visible(job)) throw Error('发起工作或同事已不可用');
    work.finish(job.id,'待补件',seq,question);
    s.run('UPDATE work_assignments SET waiting=? WHERE id=?',JSON.stringify({job,question}),job.id);
    const message=s.append(job.origin,job.returnBot,bot(job.botId).name+' 核对时还需要资料：'+question);
    if(job.session)s.run('INSERT INTO branch_receipts VALUES(?,?,?)',message.lastInsertRowid,job.session,job.anchor??null);
    s.run("INSERT INTO reply_links VALUES(?,'assignment_input',?)",message.lastInsertRowid,job.id);
  }
  function waiting(ctx,owner) {
    if(ctx.nested || ctx.silent || ctx.assignment || ctx.synthesis) return [];
    return s.all(`SELECT a.id,b.name AS bot,json_extract(a.waiting,'$.question') AS question FROM work_assignments a
      JOIN bot_work w ON w.id=a.id JOIN bots b ON b.id=w.bot WHERE a.origin=? AND a.returnBot=?
      AND w.state='待补件' AND a.waiting IS NOT NULL ORDER BY w.started`,ctx.chat,owner);
  }
  function resume(ctx,owner,{id,material='',imageRefs=[],files=[]}) {
    const choices=waiting(ctx,owner), choice=id ? choices.find(r=>r.id===id) : choices.length===1 && choices[0];
    if (!choice) throw Error(choices.length>1?'有多份待补件的委托，请核对问题后指定原派单 ID':'此会话没有对应的待补件委托');
    if (typeof material!=='string' || material.length>32000 || !(material.trim() || files.length || imageRefs.length))
      throw Error('请提供用户补充的材料或文件引用');
    const {job,question}=JSON.parse(s.one('SELECT waiting FROM work_assignments WHERE id=?',choice.id).waiting);
    parts.resolveRefs(ctx.chat,owner,imageRefs,ctx.imageRefs);
    job.refs=[...new Set([...job.refs,...imageRefs])];
    const grant=fileGrant(ctx,files);
    job.files=[...new Set([...(job.files??[]),...grant.files])];
    if(job.files.length>8) throw Error('本单最多接收八份文件');
    job.selected=[...new Set([...(job.selected??[]),...grant.selected])];
    validate(job);
    const supplement='待核问题：'+question+'\n用户补件：'+redact(material.trim());
    job.material=[job.material,supplement].filter(Boolean).join('\n');
    job.supplemented=true;
    const text=assignmentText(job);
    s.atomic(()=>{
      if(!s.run("UPDATE bot_work SET state='排队中',ended=NULL WHERE id=? AND state='待补件'",job.id).changes) throw Error('该派单已经续办');
      s.run('UPDATE work_assignments SET waiting=NULL WHERE id=?',job.id);
      queue.add(job.botId,{text,actor:job.botId,assignment:job},'补件续办：'+job.goal,queue.head(job.botId)?.paused || '');
    });
    changed();setImmediate(()=>drain(job.botId));
    return JSON.stringify({status:'原派单已续办',id:job.id,bot:choice.bot});
  }
  function report(job,status,reply,attachments=[]) {
    if(!visible(job) || s.one("SELECT 1 FROM reply_links WHERE kind='assignment' AND ref=?",job.id)) return;
    const files=status==='已回复' ? [...new Set([...attachments,...JSON.parse(s.one('SELECT outputs FROM bot_work WHERE id=?',job.id)?.outputs || '[]')])] : [];
    if(job.goalId)goals.reported(job.goalId);
    const body=redact(reply).trim();
    const summary=body.length>300?body.slice(0,300).trimEnd()+'…（回报节选）':body;
    const msg=s.append(job.origin,'system',[(bot(job.botId)?.name || '同事')+' 的后台派单'+status,summary,...files.slice(0,10).map(p=>basename(p))].filter(Boolean).join('\n'));
    if(job.session)s.run('INSERT INTO branch_receipts VALUES(?,?,?)',msg.lastInsertRowid,job.session,job.anchor??null);
    s.run("INSERT INTO reply_links VALUES(?,'assignment',?)",msg.lastInsertRowid,job.id);
    for(const path of files){
      s.run('INSERT OR IGNORE INTO files VALUES(?,?)',job.origin,path);
      s.run("INSERT OR IGNORE INTO reply_links VALUES(?,'files',?)",msg.lastInsertRowid,path);
    }
    queueSummary(job.parent);
    return msg.lastInsertRowid;
  }
  function summaryVisible(parent,room,owner) {
    return bot(owner) && s.one("SELECT 1 FROM bot_work w JOIN chats c ON c.id=w.chat,json_each(c.members) m WHERE w.id=? AND w.chat=? AND m.value=? AND (w.state='已回复' OR (w.origin='duty' AND w.state='静默结束'))",parent,room,owner);
  }
  function summaryFiles(parent,room,owner) {
    if(!summaryVisible(parent,room,owner)) return [];
    return s.all(`SELECT DISTINCT f.ref FROM bot_work w JOIN work_assignments a ON a.id=w.id
      JOIN reply_links receipt ON receipt.kind='assignment' AND receipt.ref=w.id
      JOIN messages m ON m.seq=receipt.seq AND m.chat=a.origin
      JOIN reply_links f ON f.seq=m.seq AND f.kind='files'
      WHERE w.parent=? AND a.origin=? AND a.returnBot=? AND w.state='已回复'`,parent,room,owner)
      .map(row=>row.ref);
  }
  function summaryInput(parent,room,owner) {
    if(!summaryVisible(parent,room,owner)) return;
    const results=s.all(`SELECT b.name,w.state,m.body,answer.body AS answer,
      (SELECT json_group_array(f.ref) FROM reply_links f WHERE f.seq=m.seq AND f.kind='files') AS files
      FROM work_assignments a JOIN bot_work w ON w.id=a.id
      JOIN bots b ON b.id=w.bot LEFT JOIN messages answer ON w.state='已回复' AND answer.seq=w.replySeq AND answer.author=w.bot AND answer.chat=w.chat
      LEFT JOIN reply_links l ON l.kind='assignment' AND l.ref=a.id LEFT JOIN messages m ON m.seq=l.seq AND m.chat=a.origin
      WHERE w.parent=? ORDER BY w.started,w.rowid`,parent);
    if(!results.length || results.some(r=>!r.body)) return;
    const original=s.one(`SELECT COALESCE((SELECT m.body FROM messages m WHERE m.chat=w.chat
      AND w.origin IN ('direct','group') AND m.author='user' AND m.seq<w.replySeq
      ORDER BY m.seq DESC LIMIT 1),w.topic) AS goal FROM bot_work w WHERE w.id=?`,parent).goal;
    return '请按原委托汇总这些专员的最终回报，保留关键异议、依据和未核实项。若专员仅提到详见附件或回报不够判断结论，请用读取工具核对相应交付的相关章节和末尾说明。无法查到时注明未核实。原目标：'+original+
      '\n同事回报：\n'+results.map(r=>{
        if(!r.answer) {
          if(r.state!=='已回复') return r.body;
          const paths=JSON.parse(r.files);
          return r.body+'\n原答复全文已不可用，请注明仅据原会话回执，无法核实的异议和结论须保留。'+
            (paths.length?'\n本单交付文件：'+paths.join('\n'):'');
        }
        const files=JSON.parse(r.files);
        return r.name+' 的完整回报：\n'+r.answer+(files.length?'\n本单交付文件：\n'+files.join('\n'):'');
      }).join('\n\n');
  }
  // Queue the identity only. A specialist may clear their chat before dispatch.
  function queueSummary(parent) {
    const requested=s.one('SELECT a.origin,a.returnBot FROM work_assignments a JOIN bot_work w ON w.id=a.id WHERE w.parent=? AND a.synthesis=1 LIMIT 1',parent);
    if(!requested || !summaryVisible(parent,requested.origin,requested.returnBot)) return;
    const missing=s.one(`SELECT 1 FROM work_assignments a JOIN bot_work w ON w.id=a.id WHERE w.parent=?
      AND NOT EXISTS(SELECT 1 FROM reply_links l JOIN messages m ON m.seq=l.seq
        WHERE l.kind='assignment' AND l.ref=a.id AND m.chat=a.origin) LIMIT 1`,parent);
    if(missing) return;
    s.run('UPDATE work_assignments SET synthesis=2 WHERE synthesis=1 AND id IN (SELECT id FROM bot_work WHERE parent=?)',parent);
    queue.add(requested.origin,{actor:requested.returnBot,synthesis:parent},'收齐同事回报，等待汇总',queue.head(requested.origin)?.paused || '');
    setImmediate(()=>drain(requested.origin));
  }
  function remove(chat,id,reason='') {
    const row=s.one('SELECT payload FROM queued_inputs WHERE chat=? AND id=?',chat,id);
    if(!row) return;
    const job=JSON.parse(row.payload).assignment;
    s.atomic(()=>{
      queue.remove(chat,id);
      if(job){work.finish(job.id,'已取消');report(job,'已取消',reason);}
    });
  }
  function beforeClear(chat) {
    for(const {id,waiting:payload} of s.all(`SELECT a.id,a.waiting FROM work_assignments a JOIN bot_work w ON w.id=a.id
      WHERE a.waiting IS NOT NULL AND (a.origin=? OR w.chat=?)`,chat,chat)) {
      const {job}=JSON.parse(payload);
      s.run("UPDATE bot_work SET state='已取消' WHERE id=?",id);
      s.run('UPDATE work_assignments SET waiting=NULL WHERE id=?',id);
      if(job.origin!==chat) report(job,'已取消','接单会话已清空');
    }
    for(const row of s.all("SELECT id,chat,payload FROM queued_inputs WHERE chat=? OR json_extract(payload,'$.assignment.origin')=?",chat,chat)){
      const job=JSON.parse(row.payload).assignment;
      if(!job) continue;
      queue.remove(row.chat,row.id);
      work.finish(job.id,'已取消');
      if(job.origin!==chat) report(job,'已取消','接单会话已清空');
      setImmediate(()=>drain(row.chat));
    }
    // The origin retains its receipt and the link to sibling assignments when
    // the specialist clears their own messages. Do not retain private excerpts.
    s.run(`UPDATE bot_work AS w SET chat=a.origin,replySeq=NULL,topic='',summary='',outputs='[]'
      FROM work_assignments a JOIN reply_links l ON l.kind='assignment' AND l.ref=a.id
      JOIN messages m ON m.seq=l.seq AND m.chat=a.origin
      WHERE w.id=a.id AND w.chat=? AND a.origin<>w.chat`,chat);
    s.run('UPDATE bot_work SET parent=NULL WHERE parent IN (SELECT id FROM bot_work WHERE chat=?)',chat);
    s.run('DELETE FROM work_assignments WHERE origin=?',chat);
  }
  function cancel({taskId,chatId,status}) {
    if(status==='排队中'){
      const row=s.one("SELECT id FROM queued_inputs WHERE chat=? AND json_extract(payload,'$.assignment.id')=?",chatId,taskId);
      if(!row) throw Error('派单已经离开队列');
      remove(chatId,row.id,'发起人撤回');
      setImmediate(()=>drain(chatId));
      return;
    }
    const row=s.one('SELECT waiting FROM work_assignments WHERE id=?',taskId);
    if(status!=='待补件' || !row?.waiting) throw Error('派单状态已变化');
    const {job}=JSON.parse(row.waiting);
    s.atomic(()=>{
      if(!s.run("UPDATE bot_work SET state='已取消' WHERE id=? AND state='待补件'",taskId).changes)
        throw Error('派单状态已变化');
      s.run('UPDATE work_assignments SET waiting=NULL WHERE id=?',taskId);
      report(job,'已取消','发起人撤回');
    });
  }
  for(const job of s.all(`SELECT a.*,w.bot AS botId,w.parent FROM work_assignments a JOIN bot_work w ON w.id=a.id
    WHERE w.state='中断待核对' AND NOT EXISTS(SELECT 1 FROM reply_links l WHERE l.kind='assignment' AND l.ref=w.id)`))
    s.atomic(()=>report(job,'中断待核对','重开后请先核对原结果'));
  return {assign,claim,validate,pause,waiting,resume,report,remove,cancel,target,beforeClear,queueSummary,summaryInput,summaryFiles};
}
