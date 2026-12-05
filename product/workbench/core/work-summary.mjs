export function progressForReplies(chat, messages, links) {
  const progress = new Map(links.filter(l => l.kind === 'progress').map(l => [l.seq, JSON.parse(l.ref)]));
  if (chat.kind !== 'direct') return progress;

  // Old research traces named the web actions but had no tool ID or preamble links.
  // Group consecutive speech visually without assigning a model event type to it.
  const linked = new Set(links.map(l => l.seq));
  const legacyReports = new Set(links.filter(l => l.kind === 'activity' && !progress.has(l.seq)
    && JSON.parse(l.ref).some(s => !s.tool && (s.label === '联网搜索' || s.label === '读取网页'))).map(l => l.seq));
  for (let i = 0; i < messages.length; i++) {
    const report = messages[i];
    if (!legacyReports.has(report.seq) || report.author !== chat.id) continue;
    let start = i;
    while (start > 0 && messages[start - 1].author === report.author && !linked.has(messages[start - 1].seq)) start--;
    if (start < i && messages[start - 1]?.author === 'user')
      progress.set(report.seq, { notes: messages.slice(start, i).map(m => m.seq), legacy: true });
  }
  return progress;
}

const categories = {
  搜索:['web_search'], 读网页:['web_fetch'],
  文件操作:['read_file','read_document','write_file','edit_file','list_files','search_files','multi_edit','insert_after_anchor','undo'],
  命令执行:['run_command'], 请教同事:['delegate_to_bot'], 扩展与技能:['list_mcp_tools','call_mcp','mcp_search','mcp_describe','mcp_call','skill','read_skill'],
  团队操作:['team_roster','inspect_work','manage_task','manage_bot','manage_group','list_bots','get_bot_work','read_my_work','assign_task','list_team_deliverables','list_model_connections','create_bot','rename_bot','create_group','update_group','delete_group','list_groups','group_post'],
  记忆:['memory','list_memories','save_memory','delete_memory'], 待办:['todo_create','todo_update','todo_list','todo_get'],
  长期职责:['schedule_task','manage_duty','list_duties','suggest','duty_submit_suggestion','duty_mark_quiet'],
};
const categoryByTool = new Map(Object.entries(categories).flatMap(([group,names])=>names.map(name=>[name,group])));
export function category(step) {
  if (step.tool) return categoryByTool.get(step.tool) || '其他工具';
  return ({联网搜索:'搜索',读取网页:'读网页'})[step.label] || '工具活动';
}
export function processSummary(progress, steps = []) {
  const counts = new Map();
  for (const step of steps) {
    const group = category(step);
    counts.set(group,(counts.get(group) || 0)+1);
  }
  const failures = steps.filter(s => s.status === '失败').length;
  return [steps.length === 100 && '最近 100 项', progress?.thinking && '有思考信号',
    progress?.notes.length && progress.notes.length + (progress.legacy ? ' 条此前发言' : ' 条进度说明'),
    ...Array.from(counts,([group,n])=>group+' '+n+' 次'),
    failures && failures + ' 项失败'].filter(Boolean).join(' · ');
}

export function foldedNoteIds(progresses) {
  const ids = new Set();
  for (const progress of progresses) for (const note of progress?.notes || [])
    if (Number.isInteger(note)) ids.add(note);
  return ids;
}
