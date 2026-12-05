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
function category(step) {
  if (step.tool) return categoryByTool.get(step.tool) || '其他工具';
  return ({联网搜索:'搜索',读取网页:'读网页'})[step.label] || '工具活动';
}
export function parallelHeading(steps = []) {
  const running = steps.filter(s=>s.status === '执行中');
  if (running.length < 2) return '';
  const web = running.every(s=>['搜索','读网页'].includes(category(s)));
  return (web ? '联网调研' : '正在并行处理') + ' · ' + running.length + ' 项工具待返回';
}
// Keep every invocation in the receipt; group only consecutive completed rows in the view.
export function visibleSteps(steps) {
  const rows=[];
  for(const step of steps) {
    const previous=rows.at(-1);
    const legacy=!step.target && !previous?.target &&
      (step.tool==='list_duties' || (step.tool==='manage_duty' && step.label==='管理长期职责'));
    if(previous && previous.tool===step.tool && previous.label===step.label &&
      previous.actorId===step.actorId && previous.actor===step.actor && previous.approved===step.approved &&
      previous.status==='已完成' && step.status==='已完成' &&
      (legacy || ((step.tool==='list_duties' || step.tool==='manage_duty' && step.label==='查看长期职责') &&
        step.sameResult && previous.target===step.target))) {
      rows[rows.length-1]={...previous,count:(previous.count||1)+1};
    } else rows.push(step);
  }
  return rows;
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

export function appendProgressNotes(container, progress, messages, renderMarkdown) {
  if (progress?.route) {
    const p = container.ownerDocument.createElement('p');
    const {entry,scope,speaker,stage,round,rounds} = progress.route;
    p.textContent = [entry,speaker,rounds && '讨论第 '+round+'/'+rounds+' 轮',scope,stage && '停在'+stage].filter(Boolean).join(' · ');
    container.append(p);
  }
  if (!progress?.notes.length) return;
  const old = progress.notes.some(Number.isInteger) && new Map(messages.map(m=>[m.seq,m.body]));
  for (const note of progress.notes) {
    const text = Number.isInteger(note) ? old.get(note) : note?.text;
    if (typeof text !== 'string') continue;
    if (progress.legacy && Number.isInteger(note)) {
      const body = container.ownerDocument.createElement('section');
      body.className = 'legacy-note';
      body.dataset.noteSeq = note;
      body.append(renderMarkdown(text));
      container.append(body);
    } else {
      const p = container.ownerDocument.createElement('p');
      if (Number.isInteger(note)) p.dataset.noteSeq=note;
      p.textContent = text;
      container.append(p);
    }
  }
}

// The live disclosure shows the latest update and three tools by default. Only a
// deliberate request for the full history pins it open when the reply is saved.
export function liveWorkLog(block, live, messages, choices, drawSteps) {
  const steps = live.steps || [], progress = live.progress;
  if (!steps.length && !progress?.notes.length) return;
  let details = block.querySelector('.live-worklog');
  if (!details) {
    details = document.createElement('details');
    details.className = 'worklog live-worklog';
    const list = document.createElement('ol');
    list.className = 'reply-steps';
    const more = document.createElement('button');
    more.type = 'button';
    details.append(document.createElement('summary'), document.createElement('section'), list, more);
    block.querySelector('.stream-text').before(details);
  }
  const key = progress?.id || live.turnId;
  details.dataset.replyId = key;
  const [summary,notes,list,more] = details.children;
  const info = processSummary(progress,steps);
  function paint() {
    const mode = choices.get(key) || (progress?.plan ? 'closed' : 'recent');
    details.open = mode !== 'closed';
    summary.textContent = ['工作进展',info || steps.length + ' 项工具活动'].join(' · ');
    if (!details.open) return;
    const all = mode === 'all';
    notes.replaceChildren();
    if (progress?.notes.length)
      appendProgressNotes(notes,all ? progress : {notes:progress.notes.slice(-1)},messages);
    const rows=visibleSteps(steps);
    drawSteps(list,all ? rows : rows.slice(-3));
    more.hidden = !(rows.length > 3 || progress?.notes.length > 1);
    more.textContent = all ? '只看最新进展' : '查看全部经过';
  }
  summary.onclick = e => {
    e.preventDefault();
    choices.set(key, details.open ? 'closed' : 'all');
    paint();
  };
  more.onclick = () => { choices.set(key,choices.get(key) === 'all' ? 'recent' : 'all'); paint(); };
  paint();
}

export function groupQueueText(queue, name) {
  const status={pending:'待发言',running:'进行中',done:'已完成',failed:'失败',skipped:'已跳过'};
  const roles={synthesizer:'收口',closer:'辩论收束'};
  return '本轮发言队列 · '+queue.map(slot=>name(slot.bot)+(roles[slot.role]?' · '+roles[slot.role]:'')+'（'+status[slot.status]+'）').join(' · ');
}
