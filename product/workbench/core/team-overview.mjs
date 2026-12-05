import {presentSuggestion} from './duty-suggestions.mjs';

// Desktop-only: this directory spans private conversations and is never a model tool.
export function teamOverview({s,pending,questions,active,live,clock,redact,reviewSummary}) {
  function badge() {
    const {suggestionCount}=s.one("SELECT COUNT(*) AS suggestionCount FROM suggestions WHERE state='待决定'");
    const reviews=s.one("SELECT COUNT(*) AS n FROM duties WHERE state='待核对'").n;
    return {pendingCount:pending.size+questions.list().length+reviews,runningCount:active.size,suggestionCount};
  }
  function read({includeCompleted=false}={}) {
    const bots=new Map(s.all('SELECT id,name FROM bots').map(b=>[b.id,redact(b.name)]));
    const chats=new Map(s.all('SELECT id,title FROM chats').map(c=>[c.id,redact(c.title)]));
    const names=({chat,bot})=>({chatTitle:chats.get(chat) ?? '',botName:bots.get(bot) ?? ''});
    const present=(row,fields=[])=>{
      const result={...row,...names(row)};
      for(const field of fields) if(typeof result[field]==='string') result[field]=redact(result[field]);
      return result;
    };
    const openQuestions=questions.list();
    const waiting=new Set([...pending.values(),...openQuestions].map(p=>p.chat));
    const running=[...active].map(([chat,task])=>{
      const current=live.get(chat);
      const participants=[...task.participants];
      const phase=task.controller.signal.aborted ? 'stopping' : waiting.has(chat) ? 'waiting' : current?.phase || task.kind;
      const label=phase==='stopping' ? '正在停止' : phase==='waiting' ? (openQuestions.some(q=>q.chat===chat)?'等你回答':'等你确认') :
        current?.label || (task.kind==='compact' ? '正在压缩历史' : '正在开启新话题');
      return present({chat,turnId:task.turnId,bot:current ? current.bot : null,phase,label,goal:task.goal,
        started:current?.started ?? task.started,participants,...(current && {
          steps:current.steps, plan:current.progress?.plan
        })},['label']);
    });
    const queued=s.all(`SELECT q.id,q.id AS queueId,q.chat,q.preview,q.paused,
      COALESCE(w.bot,json_extract(q.payload,'$.actor'),CASE WHEN c.kind='direct' THEN q.chat END) AS bot,
      w.id AS taskId,a.origin AS originChat,CASE WHEN q.paused<>'' THEN '已暂停' ELSE '排队中' END AS state
      FROM queued_inputs q JOIN chats c ON c.id=q.chat
      LEFT JOIN bot_work w ON w.id=json_extract(q.payload,'$.assignment.id')
      LEFT JOIN work_assignments a ON a.id=w.id WHERE q.id NOT IN (SELECT id FROM queued_steers) ORDER BY q.id`);
    queued.push(...s.all(`SELECT w.id,NULL AS queueId,w.chat,w.bot,w.id AS taskId,a.origin AS originChat,
      w.state,json_extract(a.waiting,'$.question') AS preview,'' AS paused FROM work_assignments a
      JOIN bot_work w ON w.id=a.id WHERE w.state='待补件' AND a.waiting IS NOT NULL ORDER BY w.started`));
    const midnight=new Date(clock());
    midnight.setHours(0,0,0,0);
    const tomorrow=new Date(midnight);
    tomorrow.setDate(tomorrow.getDate()+1);
    const bounds=[midnight.getTime(),tomorrow.getTime()];
    const completedWhere="origin<>'delegation' AND state IN ('已回复','静默结束') AND ended>=? AND ended<?";
    const completedCount=s.one('SELECT COUNT(*) AS n FROM bot_work WHERE '+completedWhere,...bounds).n;
    return {
      completedCount, ...(includeCompleted && {completed:s.all(`SELECT id,chat,bot,state,topic,ended
        FROM bot_work WHERE ${completedWhere} ORDER BY ended DESC,rowid DESC`,...bounds).map(row=>present(row,['topic']))}),
      pending:[...pending.values()].map(({id,chat,bot,label,detail,grantSuggestions,createdAt})=>present({id,chat,bot,label,detail,grantSuggestions,createdAt},['label'])),
      questions:openQuestions.map(q=>present(q)),
      suggestions:s.all(`SELECT a.duty,a.topic,a.chat,a.bot,a.body,d.goal AS dutyGoal,f.form,f.createdAt FROM suggestions a
        JOIN duties d ON d.id=a.duty LEFT JOIN suggestion_forms f USING(duty,topic)
        WHERE a.state='待决定' ORDER BY a.rowid`).map(row=>present(presentSuggestion(row),['body','dutyGoal'])),
      running,queued:queued.map(row=>present(row,['preview','paused'])),
      duties:s.all(`SELECT id,chat,bot,goal,kind,state,enabled,due,period,calendar,path,triggers,missed,reviewNote,
        CASE WHEN state='待核对' THEN '异常' WHEN state='已完成' THEN state WHEN enabled THEN '启用' ELSE '暂停' END AS category
        FROM duties ORDER BY (state='待核对') DESC,enabled DESC,(state='已完成'),due,id`).map(row=>reviewSummary(present(row,['goal','path']))),
      recentWork:s.all(`SELECT id,chat,bot,origin,state,started,ended,
        MAX(0,ended-started) AS durationMs,topic,summary FROM bot_work
        WHERE origin IN ('assignment','duty') AND state NOT IN ('排队中','进行中','待补件')
        ORDER BY COALESCE(ended,started) DESC,rowid DESC LIMIT 20`).map(row=>present(row,['topic','summary'])),
    };
  }
  return {read,badge};
}
