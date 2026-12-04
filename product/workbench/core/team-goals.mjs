import {mkdirSync} from 'node:fs';
import {join} from 'node:path';

const outstanding=['排队中','进行中','待补件'];
const budgetOf=value=>{
  if(!Number.isSafeInteger(value) || value<=0)throw Error('预算必须为正整数');
  return value;
};
export function teamGoals({s,root,host,active,bot,connection,queue,drain,changed,clock,notify}) {
  s.db.exec(`CREATE TABLE IF NOT EXISTS goals(id TEXT PRIMARY KEY,chat_id TEXT NOT NULL,bot_id TEXT NOT NULL,
    session TEXT NOT NULL,objective TEXT NOT NULL,criteria TEXT NOT NULL,token_budget INTEGER,created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,recovered INTEGER DEFAULT 0,child_work TEXT,cleared INTEGER DEFAULT 0,rework_blocked INTEGER DEFAULT 0);
    CREATE INDEX IF NOT EXISTS goals_session ON goals(session,cleared);
    CREATE TABLE IF NOT EXISTS assignment_usage(work TEXT NOT NULL,receipt TEXT NOT NULL,tokens INTEGER NOT NULL,PRIMARY KEY(work,receipt));`);
  const cols=s.all('PRAGMA table_info(bot_work)').map(c=>c.name);
  s.atomic(()=>{for(const [name,type] of Object.entries({goal_id:'TEXT',autonomous:'INTEGER DEFAULT 0',sub_budget:'INTEGER',
    rework_count:'INTEGER DEFAULT 0',rework_root:'TEXT',charged_at:'INTEGER',charge_confirmed:'INTEGER DEFAULT 0',charge_base:'INTEGER',reported:'INTEGER DEFAULT 0'}))
    if(!cols.includes(name))s.db.exec('ALTER TABLE bot_work ADD COLUMN '+name+' '+type);});
  const locks=new Map(),pausing=new Set(),controls=new Set();
  let closed=false;
  function serial(chat,fn) {
    const prev=locks.get(chat) || Promise.resolve();
    const next=prev.catch(()=>{}).then(fn);
    locks.set(chat,next);
    return next.finally(()=>{if(locks.get(chat)===next)locks.delete(chat);});
  }
  const find=id=>s.one('SELECT * FROM goals WHERE id=? AND cleared=0',id);
  const local=session=>session && s.one('SELECT * FROM goals WHERE session=? AND cleared=0 ORDER BY created_at DESC,rowid DESC LIMIT 1',session);
  const children=id=>s.all('SELECT w.*,b.name FROM bot_work w JOIN bots b ON b.id=w.bot WHERE w.goal_id=? ORDER BY w.started,w.rowid',id);
  const pending=id=>children(id).filter(r=>outstanding.includes(r.state));
  async function actual(row) {
    if(!row)return null;
    try {
      const {goal}=await host.goalGet({sessionId:row.session});
      return goal?.id===row.id?goal:null;
    } catch(error) {
      if(error.kodaxCode!=='not_found')throw error;
      s.run('UPDATE goals SET cleared=1 WHERE id=?',row.id);
      return null;
    }
  }
  const current=chat=>local(s.sessionBinding(chat,chat)?.get());
  async function boundGoal(chat){
    const row=current(chat);
    if(!row)return {};
    let goal=await actual(row);
    if(goal)return {row,goal};
    if(!find(row.id))return {};
    // Distinct paths in one Host Session can carry different goal IDs.
    ({goal}=await host.goalGet({sessionId:row.session}));
    const bound=goal && find(goal.id);
    return bound?.session===row.session?{row:bound,goal}:{};
  }
  async function view(chat) {
    if(!host?.goalGet || bot(chat)?.engine!=='kodax')return null;
    const {row,goal}=await boundGoal(chat);
    if(!goal)return null;
    const team=pending(goal.id).map(({id,bot,name,state})=>({id,bot,name,state}));
    const unsettled=children(goal.id).filter(w=>w.charged_at!=null && !w.charge_confirmed).map(w=>w.id);
    return {...goal,objective:row.objective,criteria:row.criteria,team,unsettled,recovered:!!row.recovered,
      status:goal.status==='active' && team.length?'waiting_team':goal.status};
  }
  async function createSession(chat,bind) {
    const owner=bot(chat),workspace=join(root,'bots',chat,'workspace');
    mkdirSync(workspace,{recursive:true});
    const {session}=await host.command('session.create',{title:owner.name,projectRoot:workspace,policy:{tools:[]}});
    if(bind){if(bind.get()){await host.command('session.delete',{sessionId:session.id});return bind.get();}bind.save(session.id);}
    return session.id;
  }
  async function create(chat,session,objective,criteria,budget,child=null) {
    const {goal}=await host.goalCreate({sessionId:session,objective:criteria?objective+'\n\n验收标准：\n'+criteria:objective,tokenBudget:budget});
    s.run('INSERT INTO goals(id,chat_id,bot_id,session,objective,criteria,token_budget,created_at,updated_at,child_work) VALUES(?,?,?,?,?,?,?,?,?,?)',
      goal.id,chat,chat,session,objective,criteria,budget,clock(),clock(),child);
    return find(goal.id);
  }
  function enqueue(row,text,{receipts=[],first=false}={}) {
    const existing=s.one("SELECT id,payload FROM queued_inputs WHERE chat=? AND json_extract(payload,'$.goalWake')=?",row.chat_id,row.id);
    if(existing && receipts.length){
      const payload=JSON.parse(existing.payload);
      if(receipts.some(id=>!payload.receipts?.includes(id))){
        payload.text=text;
        payload.receipts=receipts;
        s.run('UPDATE queued_inputs SET payload=? WHERE id=?',JSON.stringify(payload),existing.id);
      }
    } else if(!existing)queue.add(row.chat_id,{text,actor:row.bot_id,goalWake:row.id,first,receipts},text,queue.head(row.chat_id)?.paused || '');
    setImmediate(()=>{if(!closed)drain(row.chat_id);});
  }
  async function control({chat,action,objective,criteria='',tokenBudget,goalId}) {
    // Do not wait for a tool handler while holding the lock it needs to finish.
    if(action==='pause' && (await boundGoal(chat)).row?.id===goalId){
      const task=active.get(chat);
      pausing.add(goalId);
      if(task?.finished){task.controller.abort();await task.finished;}
    }
    return serial(chat,async()=>{
      const bound=s.sessionBinding(chat,chat),owner=bot(chat);
      if(!owner || owner.engine!=='kodax' || !host?.goalCreate || !bound)throw Error('长程目标仅支持持久私聊');
      if(action==='start') {
        if(active.has(chat) || queue.head(chat))throw Error('请先结束当前工作');
        if(typeof objective!=='string' || !objective.trim() || typeof criteria!=='string' || objective.length+criteria.length>3500)throw Error('请输入有效的目标和验收标准（最多 3500 字）');
        connection(owner);
        const budget=budgetOf(tokenBudget??2000000);
        const row=await create(chat,bound.get() || await createSession(chat,bound),objective.trim(),criteria.trim(),budget);
        enqueue(row,row.objective,{first:true});
      } else {
        const {row,goal}=await boundGoal(chat);
        if(!row || !goal || row.id!==goalId)throw Error('目标已改变，请刷新');
        if(action==='pause') {
          if(active.has(chat))throw Error('当前回合已改变，请重试');
          if((await actual(row))?.status==='active')await host.goalPause({sessionId:row.session});
        } else if(action==='clear'){
          if(active.has(chat) || pending(row.id).length)throw Error('请先结束目标及在途派单');
          await settle(row,{wake:false});
          await host.goalClear({sessionId:row.session});
          s.run('UPDATE goals SET cleared=1 WHERE id=?',row.id);
        } else if(action==='resume'){
          await settle(row,{wake:false});
          if(tokenBudget!=null && budgetOf(tokenBudget)<=goal.tokensUsed)throw Error('新预算必须高于已用额度');
          await host.goalResume({sessionId:row.session,...(tokenBudget!=null && {tokenBudget})});
          s.run('UPDATE goals SET recovered=0,rework_blocked=0,token_budget=?,updated_at=? WHERE id=?',tokenBudget??goal.tokenBudget,clock(),row.id);
          const paused=s.all("SELECT id,chat FROM queued_inputs WHERE paused<>'' AND (json_extract(payload,'$.goalWake')=? OR (paused='重新打开后待继续' AND json_extract(payload,'$.assignment.goalId')=?))",row.id,row.id);
          for(const child of s.all("SELECT g.* FROM goals g JOIN bot_work w ON w.id=g.child_work WHERE w.goal_id=? AND g.recovered=1 AND w.state IN ('排队中','待补件')",row.id)){
            if((await actual(child))?.status==='paused')await host.goalResume({sessionId:child.session});
            s.run('UPDATE goals SET recovered=0 WHERE id=?',child.id);
          }
          for(const job of paused){
            s.run("UPDATE queued_inputs SET paused='' WHERE id=?",job.id);
            setImmediate(()=>{if(!closed)drain(job.chat);});
          }
          if(!pending(row.id).length && !await settle(row))enqueue(row,'继续推进目标：'+row.objective);
        } else throw Error('未知目标操作');
      }
      changed();return view(chat);
    }).finally(()=>{if(action==='pause')pausing.delete(goalId);});
  }
  async function recover() {
    if(!host?.goalGet)return;
    // A process can exit between Host creation and saving the coordinator row.
    for(const {chat,kodax_session_id:session} of s.all('SELECT * FROM kodax_sessions')){
      let goal;
      try{({goal}=await host.goalGet({sessionId:session}));}
      catch(error){if(error.kodaxCode==='not_found')continue;throw error;}
      if(goal && !find(goal.id))s.run('INSERT OR IGNORE INTO goals(id,chat_id,bot_id,session,objective,criteria,token_budget,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)',
        goal.id,chat,chat,session,goal.objective,'',goal.tokenBudget,clock(),clock());
    }
    for(const row of s.all('SELECT * FROM goals WHERE cleared=0')){
      const goal=await actual(row);
      if(goal?.status==='active'){
        await host.goalPause({sessionId:row.session});
        s.run('UPDATE goals SET recovered=1,updated_at=? WHERE id=?',clock(),row.id);
      }
      if(goal)try{await settle(row,{wake:false});}catch(error){notify(error.message);}
    }
  }
  async function forTurn(chat,assignment) {
    let row;
    if(assignment?.autonomous) {
      row=s.one('SELECT * FROM goals WHERE child_work=? AND cleared=0',assignment.id);
      if(!row)row=await create(chat,await createSession(chat),assignment.goal,'',assignment.tokenBudget,assignment.id);
    } else if(!assignment)row=(await boundGoal(chat)).row;
    const goal=await actual(row);
    if(goal?.status==='active')return {...row,used:goal.tokensUsed,budget:goal.tokenBudget};
  }
  async function authorize(ctx,issuer,options) {
    const row=ctx.longGoal;
    if(!row) {
      if(options.autonomous!=null || options.tokenBudget!=null)throw Error('自主派单需要主 Bot 的活跃目标');
      return;
    }
    const goal=await actual(row);
    if(goal?.status!=='active' || pausing.has(row.id))throw Error('目标已暂停或结束');
    if(options.autonomous!=null && typeof options.autonomous!=='boolean')throw Error('无效的自主派单模式');
    if(options.autonomous || options.tokenBudget!=null) {
      if(issuer!=='kbot' || !options.autonomous)throw Error('仅主 Bot 可为自主派单划拨预算');
      if(bot(options.botId)?.engine!=='kodax')throw Error('自主派单需要支持长程目标的 KodaX 专员');
      const reserved=children(row.id).filter(w=>!w.charge_confirmed).reduce((sum,w)=>{
        const used=usage(w.id);
        return sum+(outstanding.includes(w.state)?Math.max(w.sub_budget || 0,used):used);
      },0);
      if(budgetOf(options.tokenBudget)>goal.tokenBudget-goal.tokensUsed-reserved)throw Error('子预算超过目标剩余额度');
    }
    if(typeof options.goal!=='string')throw Error('请提供派单目标');
    const key=options.goal.trim().split(/\r?\n/,1)[0].slice(0,200);
    const prior=options.reworkOf?s.one('SELECT * FROM bot_work WHERE goal_id=? AND bot=? AND id=?',row.id,options.botId,options.reworkOf):
      s.one('SELECT * FROM bot_work WHERE goal_id=? AND bot=? AND topic=? ORDER BY rework_count DESC LIMIT 1',row.id,options.botId,key);
    if(options.reworkOf && (!prior || outstanding.includes(prior.state)))throw Error('返工必须引用本目标下该专员已结案的派单');
    const root=prior && (prior.rework_root || prior.id);
    const rework=root?1+s.one('SELECT MAX(rework_count) AS n FROM bot_work WHERE id=? OR rework_root=?',root,root).n:0;
    if(rework>3 || find(row.id)?.rework_blocked){
      s.run('UPDATE goals SET rework_blocked=1 WHERE id=?',row.id);
      throw Error('返工已达上限，停止返工并调用 update_goal({status:"blocked",blocker_kind:"team_rework"}) 请用户决策');
    }
    return {goalId:row.id,rework,root};
  }
  function noteUsage(work,e) {
    if(!work || e.type!=='usage')return;
    const n=(e.inputTokens??0)+(e.outputTokens??0);
    if(Number.isSafeInteger(n) && n>0)s.run('INSERT OR IGNORE INTO assignment_usage VALUES(?,?,?)',work,e.requestId || crypto.randomUUID(),n);
  }
  const usage=id=>s.one('SELECT COALESCE(SUM(tokens),0) AS n FROM assignment_usage WHERE work=?',id).n;
  async function settle(row,{wake=true}={}) {
    if(!row || closed || active.has(row.chat_id))return false;
    const waiting=children(row.id).filter(r=>!outstanding.includes(r.state) && !r.reported);
    if(!waiting.length)return false;
    for(const w of waiting){
      const n=usage(w.id);
      const goal=await actual(row);
      if(!goal)return false;
      if(w.charged_at==null){
        if(!s.run('UPDATE bot_work SET charged_at=?,charge_base=? WHERE id=? AND charged_at IS NULL',clock(),goal.tokensUsed,w.id).changes)continue;
        if(n)await host.goalCharge({sessionId:row.session,tokens:n});
        s.run('UPDATE bot_work SET charge_confirmed=1 WHERE id=?',w.id);
      }else if(!w.charge_confirmed){
        if(goal.tokensUsed!==w.charge_base+n)throw Error('子单记账结果待核对：'+w.id);
        s.run('UPDATE bot_work SET charge_confirmed=1 WHERE id=?',w.id);
      }
    }
    if(!wake || pausing.has(row.id) || pending(row.id).length || (await actual(row))?.status!=='active' || s.sessionBinding(row.chat_id,row.bot_id)?.get()!==row.session)return false;
    if(waiting.some(w=>!s.one('SELECT charge_confirmed AS ok FROM bot_work WHERE id=?',w.id).ok))return false;
    const reports=waiting.map(w=>{
      const answer=w.replySeq && s.one('SELECT body FROM messages WHERE seq=? AND chat=? AND author=?',w.replySeq,w.chat,w.bot)?.body;
      const receipt=s.one("SELECT m.seq,m.body FROM reply_links l JOIN messages m ON m.seq=l.seq WHERE l.kind='assignment' AND l.ref=? AND m.chat=?",w.id,row.chat_id);
      const files=receipt?s.all("SELECT ref FROM reply_links WHERE seq=? AND kind='files'",receipt.seq).map(r=>r.ref):[];
      const paths=[...new Set([...JSON.parse(w.outputs),...files])];
      const evidence=answer || receipt?.body || w.summary;
      const excerpt=evidence.length>8000?evidence.slice(0,4000)+'\n（中段省略，用 manage_task 的 read_report 按派单 ID 分页核对）\n'+evidence.slice(-4000):evidence;
      const rework=w.rework_count>=3?'返工已达上限，如仍未通过，请停止返工并调用 update_goal({status:"blocked",blocker_kind:"team_rework"}) 请用户决策':'';
      return [[w.name,w.id,w.state].join(' · '),excerpt,...paths,rework].filter(Boolean).join('\n');
    });
    enqueue(row,'本批专员已回报，请验收交付并继续目标。\n'+reports.join('\n'),{receipts:waiting.map(w=>w.id)});
    return true;
  }
  function reported(id) {
    if(!id || closed)return;
    setImmediate(()=>{
      if(closed)return;
      const row=find(id);
      if(row)serial(row.chat_id,()=>settle(row)).then(()=>{if(!closed)changed();},e=>notify(e.message));
    });
  }
  function finished(chat) {
    for(const row of s.all(`SELECT DISTINCT g.id FROM goals g JOIN bot_work w ON w.goal_id=g.id
      WHERE g.chat_id=? AND g.cleared=0 AND w.reported=0 AND w.state NOT IN ('排队中','进行中','待补件')`,chat))reported(row.id);
  }
  function wake(chat,queued,dispatch) {
    return serial(chat,async()=>{
      if(closed || active.has(chat) || queue.head(chat)?.id!==queued.id)return;
      const payload=queue.input(queued.id),row=find(payload.goalWake);
      if(!row || pausing.has(row.id) || s.sessionBinding(chat,chat)?.get()!==row.session || (await actual(row))?.status!=='active' || pending(row.id).length){
        queue.remove(chat,queued.id);setImmediate(()=>{if(!closed)drain(chat);});changed();return;
      }
      dispatch(payload);
    });
  }
  function close(){
    closed=true;
    const pending=[...controls,...locks.values()];
    return pending.length?Promise.allSettled(pending):null;
  }
  function trackControl(input){
    const task=control(input);
    controls.add(task);
    return task.finally(()=>controls.delete(task));
  }
  const reconcile=chat=>serial(chat,async()=>settle((await boundGoal(chat)).row));
  return {assign:(ctx,issuer,options,perform)=>serial(ctx.longGoal.chat_id,async()=>perform(await authorize(ctx,issuer,options))),view,control:trackControl,reconcile,recover,forTurn,authorize,pending,children,actual,find,reported,finished,wake,noteUsage,close,current};
}
