import {createHash,randomUUID} from 'node:crypto';
import {basename} from 'node:path';

export function teamAssignments({s,work,queue,bot,publicBot,parts,drain,changed,redact}) {
  s.db.exec('CREATE TABLE IF NOT EXISTS work_assignments(id TEXT PRIMARY KEY REFERENCES bot_work(id) ON DELETE CASCADE, origin TEXT, returnBot TEXT, requestKey TEXT UNIQUE)');
  function target(id) {
    const member=bot(id);
    if (!member || !publicBot(member).configured) throw Error('接单同事不存在、已归档或连接尚未就绪');
    return member;
  }
  function images(job) {
    const recipient=target(job.botId);
    if(job.refs.length && !publicBot(recipient).capabilities.imageInput) throw Error('接单同事当前模型无法接收图片');
    return parts.resolveRefs(job.origin,job.issuer,job.refs,job.refs);
  }
  function assign(ctx,issuer,{botId,goal,material='',imageRefs=[]}) {
    const recipient=target(botId);
    const chain=[...new Set([...(ctx.policyChain||[]),...ctx.chain])];
    if(chain.includes(botId)) throw Error('不能向自己或这条派单链上的同事重复派单');
    if(!goal?.trim() || goal.length>4000 || material.length>32000) throw Error('请提供简明目标和必要材料');
    parts.resolveRefs(ctx.chat,issuer,imageRefs,ctx.imageRefs);
    if(imageRefs.length && !publicBot(recipient).capabilities.imageInput) throw Error('接单同事当前模型无法接收图片');
    const key=createHash('sha256').update(JSON.stringify([ctx.workId,issuer,botId,goal,material,imageRefs])).digest('hex');
    const existing=s.one('SELECT w.id,w.state FROM work_assignments a JOIN bot_work w ON w.id=a.id WHERE requestKey=?',key);
    if(existing) return JSON.stringify({status:existing.state,id:existing.id,bot:recipient.name});
    const job={id:randomUUID(),origin:ctx.chat,parent:ctx.workId,issuer,returnBot:ctx.chain[0],botId,goal:redact(goal),
      material:redact(material),refs:imageRefs,chain,policyGoal:redact(ctx.policyGoal || ctx.goal)};
    const text='来自 '+bot(issuer).name+' 的后台派单：'+job.goal+(job.material?'\n随单材料：'+job.material:'');
    s.atomic(()=>{
      work.start({id:job.id,chat:botId,bot:botId,origin:'assignment',parent:job.parent,requester:issuer,goal:job.goal,state:'排队中'});
      s.run('INSERT INTO work_assignments VALUES(?,?,?,?)',job.id,ctx.chat,job.returnBot,key);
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
    return images(job);
  }
  function claim(job) {
    const blocks=validate(job);
    if(!s.run("UPDATE bot_work SET state='进行中' WHERE id=? AND state='排队中'",job.id).changes) throw Error('此派单已处理');
    return blocks;
  }
  function report(job,status,reply,attachments=[]) {
    if(!visible(job) || s.one("SELECT 1 FROM reply_links WHERE kind='assignment' AND ref=?",job.id)) return;
    const files=[...new Set([...attachments,...JSON.parse(s.one('SELECT outputs FROM bot_work WHERE id=?',job.id)?.outputs || '[]')])];
    const summary=redact(reply).trim().slice(0,300);
    const msg=s.append(job.origin,'system',[(bot(job.botId)?.name || '同事')+' 的后台派单'+status,summary,...files.slice(0,10).map(p=>basename(p))].filter(Boolean).join('\n'));
    s.run("INSERT INTO reply_links VALUES(?,'assignment',?)",msg.lastInsertRowid,job.id);
    for(const path of files){
      s.run('INSERT OR IGNORE INTO files VALUES(?,?)',job.origin,path);
      s.run("INSERT OR IGNORE INTO reply_links VALUES(?,'files',?)",msg.lastInsertRowid,path);
    }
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
    for(const row of s.all("SELECT id,chat,payload FROM queued_inputs WHERE chat=? OR json_extract(payload,'$.assignment.origin')=?",chat,chat)){
      const job=JSON.parse(row.payload).assignment;
      if(!job) continue;
      queue.remove(row.chat,row.id);
      work.finish(job.id,'已取消');
      if(job.origin!==chat) report(job,'已取消','接单会话已清空');
      setImmediate(()=>drain(row.chat));
    }
    s.run('UPDATE bot_work SET parent=NULL WHERE parent IN (SELECT id FROM bot_work WHERE chat=?)',chat);
    s.run('DELETE FROM work_assignments WHERE origin=?',chat);
  }
  for(const job of s.all(`SELECT a.*,w.bot AS botId,w.parent FROM work_assignments a JOIN bot_work w ON w.id=a.id
    WHERE w.state='中断待核对' AND NOT EXISTS(SELECT 1 FROM reply_links l WHERE l.kind='assignment' AND l.ref=w.id)`))
    s.atomic(()=>report(job,'中断待核对','重开后请先核对原结果'));
  return {assign,claim,validate,report,remove,target,beforeClear};
}
