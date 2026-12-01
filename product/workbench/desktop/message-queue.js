export function renderQueue(panel, rows, busy, call, action, chat) {
  const focused = panel.dataset.chat === chat && panel.contains(document.activeElement) && document.activeElement.dataset.queueAction;
  panel.dataset.chat = chat;
  panel.hidden = !rows.length;
  panel.replaceChildren();
  if (!rows.length) return;
  const reason = rows[0].paused;
  const header = document.createElement('div');
  header.textContent = '待发送 ' + rows.length + ' 条 · ' + (reason || '本轮结束后按顺序发送');
  if (reason && !busy) {
    const resume = document.createElement('button');
    resume.dataset.queueAction = 'resume';
    resume.textContent = '继续队列';
    resume.onclick = action(()=>call('resumeQueue',chat));
    header.append(resume);
  }
  panel.append(header);
  const list = document.createElement('ol');
  for (const row of rows) {
    const li = document.createElement('li'), preview = document.createElement('span'), remove = document.createElement('button');
    preview.textContent = row.preview; preview.title = row.preview;
    remove.textContent = '移除';
    remove.dataset.queueAction = String(row.id);
    remove.setAttribute('aria-label','移除待发送消息：' + row.preview);
    remove.onclick = action(()=>call('removeQueued',{chat,id:row.id}));
    li.append(preview,remove); list.append(li);
  }
  panel.append(list);
  if (focused) (Array.from(panel.querySelectorAll('button')).find(b => b.dataset.queueAction === focused)
    || panel.querySelector('button'))?.focus({preventScroll:true});
}
