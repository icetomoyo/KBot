import {category,processSummary} from '../core/work-summary.mjs';
export {progressForReplies,foldedNoteIds,processSummary} from '../core/work-summary.mjs';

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
