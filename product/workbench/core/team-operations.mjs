// The existing conversation queue serializes manual duty runs and replies to
// colleagues. Both store references so a removed duty/message cannot be replayed.
export function teamOperations({s,bot,active,queue,assignments,stop,drain,changed}) {
  const invalid=message=>Object.assign(Error(message),{code:'E_TEAM_ACTION'});
  function enqueue(chat,payload,label) {
    queue.add(chat,payload,label,queue.head(chat)?.paused || '');
    setImmediate(()=>drain(chat));
    return {chat,status:'已排队'};
  }
  function dutyVersion({id,bot,chat,goal,triggers,missed,enabled}) {
    const rules=typeof triggers==='string'?JSON.parse(triggers):triggers;
    // A tick advances due dates and fingerprints without changing the approved settings.
    const definitions=rules.map(({due,marker,firedAt,...definition})=>definition);
    return JSON.stringify([id,bot,chat,goal,definitions,missed,enabled]);
  }
  function runDuty(id,expected) {
    const duty=s.one('SELECT * FROM duties WHERE id=?',id);
    if(!duty || !bot(duty.bot) || !s.one('SELECT 1 FROM chats,json_each(members) WHERE chats.id=? AND value=?',duty.chat,duty.bot))
      throw invalid('职责或负责人不可用');
    if(dutyVersion(duty)!==expected) throw invalid('职责设置已变化，请核对后再试跑。');
    if(!['就绪','已暂停','待补查','已完成'].includes(duty.state)) throw invalid('职责正在执行或等待核对');
    const queued=s.one("SELECT id FROM queued_inputs WHERE chat=? AND json_extract(payload,'$.dutyRun')=? AND json_extract(payload,'$.expected')=?",duty.chat,id,expected);
    if(queued) return {id,chat:duty.chat,bot:duty.bot,status:'已排队'};
    const result=enqueue(duty.chat,{dutyRun:id,expected},'立即试跑：'+duty.goal);
    changed();
    return {...result,id,bot:duty.bot};
  }
  function notifyGroup(chat,sender,seq,targets,summarize) {
    if(targets.length) enqueue(chat,{groupReply:{sender,seq,targets,summarize}},'等待'+targets.map(id=>bot(id).name).join('、')+'回应');
  }
  function status(ctx,viewer) {
    const supervisor=ctx.chat===viewer && viewer==='kbot' && !ctx.nested && !ctx.assignment && !ctx.duty && !ctx.synthesis && ctx.userInitiated!==false;
    const tasks=s.all(`SELECT w.id AS taskId,w.bot AS botId,w.chat AS chatId,w.state AS status,
      CASE WHEN a.origin=? OR w.chat=? THEN w.topic ELSE '' END AS goal,
      a.origin AS originChat FROM work_assignments a JOIN bot_work w ON w.id=a.id
      WHERE w.state IN ('排队中','进行中','待补件') AND (? OR a.origin=? OR (w.bot=? AND w.chat=?)) ORDER BY w.started`,
      ctx.chat,ctx.chat,Number(supervisor),ctx.chat,viewer,ctx.chat);
    const running=[];
    for(const [chatId,turn] of active) {
      if(!supervisor && ctx.chat!==chatId) continue;
      running.push({chatId,turnId:turn.turnId,participants:[...turn.participants],status:turn.controller.signal.aborted?'正在停止':'进行中'});
    }
    return {tasks,running};
  }
  function cancellation(ctx,viewer,{taskId,chatId,botId}) {
    if (viewer!=='kbot' || ctx.chat!==viewer || ctx.nested || ctx.duty || ctx.group || ctx.assignment || ctx.synthesis || ctx.userInitiated===false)
      throw invalid('仅能在与 KBot 的直接私聊中停止任务');
    if([taskId,chatId,botId].filter(Boolean).length!==1) throw invalid('请指定一项任务 ID、会话 ID 或同事 ID');
    const visible=status(ctx,viewer);
    const task=taskId && visible.tasks.find(row=>row.taskId===taskId);
    if(taskId && !task) throw invalid('未找到可撤回的派单');
    if(task && ['排队中','待补件'].includes(task.status))
      return {label:'撤回派单 · '+(bot(task.botId)?.name || task.botId),task};
    // A participant can have finished a consultation while the originating turn
    // is still running. A bot ID targets its own inbox; groups require their chat ID.
    const candidates=visible.running.filter(row=>task ? active.get(row.chatId)?.assignment===taskId :
      row.chatId===(chatId || botId));
    if(candidates.length!==1) throw invalid('请核对运行中的会话 ID 后停止');
    const turn=candidates[0];
    if(turn.chatId===ctx.chat) throw invalid('不能停止正在处理本请求的回合');
    return {label:'停止工作 · '+turn.participants.map(id=>bot(id)?.name || id).join('、'),turn};
  }
  function cancel(ctx,viewer,args,expected) {
    const plan=cancellation(ctx,viewer,args);
    if(JSON.stringify(plan)!==JSON.stringify(expected)) throw invalid('目标已变化，请重新核对任务状态');
    if(plan.task) {
      assignments.cancel(plan.task);
      changed();
      return {taskId:plan.task.taskId,status:'已取消'};
    }
    if(!stop({chat:plan.turn.chatId,turnId:plan.turn.turnId})) throw invalid('原回合已经结束');
    return {turnId:plan.turn.turnId,status:'已请求停止'};
  }
  return {dutyVersion,runDuty,notifyGroup,status,cancellation,cancel};
}
