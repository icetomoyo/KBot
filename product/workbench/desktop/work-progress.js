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

export function processSummary(progress, steps = []) {
  const count = (tool, oldLabel) => steps.filter(s => s.tool === tool || s.label === oldLabel).length;
  const searches = count('web_search','联网搜索'), pages = count('web_fetch','读取网页');
  const failures = steps.filter(s => s.status === '失败').length;
  return [steps.length === 100 && '最近 100 项', progress?.thinking && '有思考信号',
    progress?.notes.length && progress.notes.length + (progress.legacy ? ' 条此前发言' : ' 条进度说明'),
    searches && '搜索 ' + searches + ' 次', pages && '读网页 ' + pages + ' 次',
    failures && failures + ' 项失败'].filter(Boolean).join(' · ');
}

export function appendProgressNotes(container, progress, messages, renderMarkdown) {
  if (!progress?.notes.length) return;
  const ids = new Set(progress.notes);
  for (const m of messages) {
    if (!ids.has(m.seq)) continue;
    if (progress.legacy) {
      const body = document.createElement('section');
      body.className = 'legacy-note';
      body.append(renderMarkdown(m.body));
      container.append(body);
    } else {
      const p = document.createElement('p');
      p.textContent = m.body;
      container.append(p);
    }
  }
}

// Keep one disclosure mounted while streamed events update the status and steps.
export function liveWorkLog(block, live, messages, expanded, drawSteps) {
  const steps = live.steps || [];
  if (!steps.length && !live.progress?.notes.length) return;
  let details = block.querySelector('.worklog');
  if (!details) {
    details = document.createElement('details');
    details.className = 'worklog live-worklog';
    const list = document.createElement('ol');
    list.className = 'reply-steps';
    details.append(document.createElement('summary'),document.createElement('section'),list);
    block.querySelector('.stream-text').before(details);
  }
  const key = 'live-' + live.chat + '-' + live.bot + '-' + live.started;
  const summary = processSummary(live.progress,steps);
  details.firstChild.textContent = ['工作进展',summary || steps.length + ' 项工具活动'].join(' · ');
  function showDetails() {
    const notes = details.children[1];
    notes.replaceChildren();
    if (details.open) appendProgressNotes(notes,live.progress,messages);
    drawSteps(details.lastChild,details.open ? steps : [], details.open);
  }
  if (!details.ontoggle) details.open = expanded.has(key);
  details.ontoggle = () => {
    if (!details.isConnected) return;
    if (details.open) expanded.add(key);
    else expanded.delete(key);
    showDetails();
  };
  if (details.open) showDetails();
}
