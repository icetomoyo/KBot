function statusIcon(name) {
  const ns='http://www.w3.org/2000/svg';
  const icon=document.createElementNS(ns,'svg'), use=document.createElementNS(ns,'use');
  icon.setAttribute('class','ico');
  icon.setAttribute('aria-hidden','true');
  use.setAttribute('href','#team-icon-'+name);
  icon.append(use);
  return icon;
}

export function guidanceRecord(message,content) {
  const record=document.createElement('aside'), label=document.createElement('strong');
  record.className='guidance-record';
  record.dataset.noteSeq=message.seq;
  label.append(statusIcon('circle-check'),'已接收引导');
  const time=document.createElement('time'), stamp=new Date(message.stamp);
  time.dateTime=stamp.toISOString();
  time.title=stamp.toLocaleString();
  time.textContent=stamp.toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'});
  const text=document.createElement(content?'div':'p');
  text.className='guidance-content';
  text.append(content || message.body);
  record.append(label,time,text);
  return record;
}

export function renderQueue(panel, rows, busy, call, action, chat) {
  const signature = JSON.stringify([chat,busy,rows]);
  if (panel.queueSignature===signature) return;
  panel.queueSignature=signature;
  const sameChat=panel.dataset.chat===chat;
  const focused=sameChat && panel.contains(document.activeElement) && document.activeElement.dataset.queueAction;
  const expanded=new Set(sameChat?[...panel.querySelectorAll('[aria-expanded="true"]')].map(el=>el.dataset.queueAction):[]);
  const top=sameChat?panel.scrollTop:0;
  panel.dataset.chat=chat;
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
    const box=document.createElement('section'), title=document.createElement('strong');
    box.className=guiding?'queue-guidance':'queue-ordinary';
    const paused=!guiding && items[0].paused;
    const label=guiding?'引导待接收':paused?'队列暂停':'排队中';
    title.textContent=label+(items.length>1?' · '+items.length:'');
    title.prepend(statusIcon(guiding?'clock':paused?'pause':'layers'));
    title.title=guiding?'等待本轮接收':paused || '本轮结束后按顺序发送';
    box.setAttribute('aria-label',label);
    const body=document.createElement('div');
    body.className='queue-messages';
    const list=document.createElement('ol');
    list.id=guiding?'guidanceItems':'queuedItems';
    for (const row of items) {
      const li=document.createElement('li'), preview=document.createElement('span');
      preview.textContent=row.preview; preview.title=row.preview;
      const message=document.createElement('div');
      message.className='queue-preview';
      message.append(preview);
      const reasonText=row.queueReason || (!guiding && row.paused!==paused && row.paused);
      if (reasonText) {
        const reason=document.createElement('small');
        reason.textContent=reasonText;
        message.append(reason);
      }
      li.append(message);
      if (!guiding) {
        const actions=document.createElement('div');
        actions.className='queue-actions';
        if (row.steerRun) actions.append(button('引导本轮','steer-'+row.id,'在当前 Bot 下一次请求模型时送入',
          ()=>call('steerQueued',{chat,id:row.id,run:row.steerRun})));
        const remove=button('移除',String(row.id),'移除这条排队消息',()=>call('removeQueued',{chat,id:row.id}));
        remove.setAttribute('aria-label','移除待发送消息：'+row.preview);
        actions.append(remove);li.append(actions);
      }
      list.append(li);
    }
    body.append(list);
    if(items.length>2){
      const key=guiding?'more-guidance':'more-queued';
      const more=document.createElement('button');
      more.type='button';more.dataset.queueAction=key;more.setAttribute('aria-controls',list.id);
      function show(all){
        for(const li of [...list.children].slice(2))li.hidden=!all;
        more.setAttribute('aria-expanded',String(all));
        more.textContent=all?'收起':'查看其余 '+(items.length-2)+' 条';
      }
      more.onclick=()=>show(more.getAttribute('aria-expanded')!=='true');
      show(expanded.has(key));body.append(more);
    }
    if(paused){
      const note=document.createElement('div');
      note.className='queue-paused';note.textContent=paused;
      if(!busy)note.append(button('继续队列','resume','按顺序发送待处理消息',()=>call('resumeQueue',chat)));
      body.append(note);
    }
    box.append(title,body); panel.append(box);
  }
  section(rows.filter(row=>row.guiding),true);
  section(rows.filter(row=>!row.guiding),false);
  panel.scrollTop=top;
  if(focused){
    const target=[...panel.querySelectorAll('button')].find(b=>b.dataset.queueAction===focused && !b.closest('[hidden]'));
    (target || (rows.length?panel:document.getElementById('input'))).focus({preventScroll:true});
  }
}
