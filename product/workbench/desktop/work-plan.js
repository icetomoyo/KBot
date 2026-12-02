const states={pending:'待办',in_progress:'进行中',completed:'已完成',failed:'失败',skipped:'已跳过',cancelled:'已取消'};
const marks={pending:'○',in_progress:'●',completed:'✓',failed:'!',skipped:'–',cancelled:'×'};

export function showPlan(anchor,progress,choices,{live=false,actorName=''}={}) {
  const parent=anchor.parentElement;
  let card=parent.querySelector(':scope > .work-plan');
  const plan=progress?.plan;
  if (!plan?.items.length) { card?.remove(); return; }
  const doc=parent.ownerDocument;
  if (!card) {
    card=doc.createElement('details');
    card.className='work-plan';
    const summary=doc.createElement('summary');
    summary.append(doc.createElement('strong'),doc.createElement('span'));
    const more=doc.createElement('button');
    more.type='button';
    card.append(summary,doc.createElement('ol'),more);
    anchor.before(card);
  }
  if (card.planSnapshot===plan && card.planLive===live) return;
  card.planSnapshot=plan;
  card.planLive=live;
  card.dataset.replyId=progress.id;
  const [summary,list,more]=card.children;
  const key=progress.id+(live?'/live':'/saved');
  const done=plan.items.filter(item=>item.status==='completed').length;
  const total=plan.items.length;
  const end=plan.end || (!live && done<total ? '本轮结束' : '');
  const choice=choices.get(key) || {};
  card.open=choice.open ?? (live || done<total || Boolean(end));
  summary.firstChild.textContent=actorName ? actorName+'的工作计划' : '工作计划';
  summary.lastChild.textContent=[end,done+'/'+total+' 已完成'].filter(Boolean).join(' · ');
  const next=plan.items.find(item=>item.status==='pending');
  const preview=plan.items.filter(item=>item.status==='in_progress' || item.status==='failed' || item===next);
  function paint() {
    const rows=choice.all || total<=5 ? plan.items : preview.length ? preview : plan.items.slice(0,3);
    list.replaceChildren(...rows.map(item=>{
      const row=doc.createElement('li'), mark=doc.createElement('span'), label=doc.createElement('span');
      row.dataset.state=item.status;
      mark.setAttribute('aria-hidden','true');
      mark.textContent=marks[item.status] || '○';
      label.textContent=item.subject;
      const tag=doc.createElement('small');
      tag.textContent=item.status==='in_progress' && !live ? '结束时进行中' : states[item.status] || '状态未知';
      row.append(mark,label,tag);
      return row;
    }));
    more.hidden=total<=5 || preview.length===total;
    more.textContent=choice.all?'只看重点步骤':'查看全部 '+total+' 步';
  }
  summary.onclick=e=>{
    e.preventDefault();
    choice.open=card.open=!card.open;
    choices.set(key,choice);
  };
  more.onclick=()=>{ choice.all=!choice.all; choices.set(key,choice); paint(); };
  paint();
}
