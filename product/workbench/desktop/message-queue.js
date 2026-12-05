export function renderQueue(panel, rows, busy, call, action, chat) {
  const signature = JSON.stringify([chat,busy,rows]);
  if (panel.queueSignature===signature) return;
  panel.queueSignature=signature;
  const focused = panel.contains(document.activeElement) && document.activeElement.dataset.queueAction;
  panel.hidden = !rows.length;
  panel.replaceChildren();
  function button(label, key, title, fn) {
    const el=document.createElement('button');
    el.type='button'; el.textContent=label; el.title=title; el.dataset.queueAction=key;
    el.onclick=action(async()=>{
      el.disabled=true;
      try { await fn(); } finally { el.disabled=false; }
    });
    return el;
  }
  function section(items,guiding) {
    if (!items.length) return;
    const box=document.createElement('section'), header=document.createElement('header'), title=document.createElement('strong');
    box.className=guiding?'queue-guidance':'queue-ordinary';
    title.textContent=(guiding?'本轮引导':'排队中')+' · '+items.length;
    const hint=document.createElement('small');
    hint.textContent=guiding?'等待本轮接收':items[0].paused || '本轮结束后按顺序发送';
    header.append(title,hint);
    if (!guiding && items[0].paused && !busy)
      header.append(button('继续队列','resume','按顺序发送待处理消息',()=>call('resumeQueue',chat)));
    const list=document.createElement('ol');
    for (const row of items) {
      const li=document.createElement('li'), preview=document.createElement('span');
      preview.textContent=row.preview; preview.title=row.preview;
      li.append(preview);
      if (!guiding) {
        if (row.steerRun) li.append(button('引导','steer-'+row.id,'在当前 Bot 下一次请求模型时送入',
          ()=>call('steerQueued',{chat,id:row.id,run:row.steerRun})));
        const remove=button('移除',String(row.id),'移除这条排队消息',()=>call('removeQueued',{chat,id:row.id}));
        remove.setAttribute('aria-label','移除待发送消息：'+row.preview);
        li.append(remove);
      }
      list.append(li);
    }
    box.append(header,list); panel.append(box);
  }
  section(rows.filter(row=>row.guiding),true);
  section(rows.filter(row=>!row.guiding),false);
  if (focused) [...panel.querySelectorAll('button')].find(b=>b.dataset.queueAction===focused)?.focus({preventScroll:true});
}
