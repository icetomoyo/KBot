import { $, action, call, notice, selected, state } from './view-elements.js';
import {compactionForm} from './compaction-form.js';

const tokenCount = n => n >= 1000 ? Number((n / 1000).toFixed(1)) + 'k' : String(n);

export function contextControls({editor,refresh}) {
  const inFlight=new Set();
  const settings=$('chatCompaction');
  const summary=settings.querySelector('summary');
  let formKey;
  function render() {
    const usage=state.contextUsage;
    const known=Number.isFinite(usage?.used) && Number.isFinite(usage?.limit) && usage.limit>0;
    const ratio=known ? usage.used / usage.limit : 0;
    const level=usage?.overflow ? 'overflow' : !known ? 'unknown' : ratio>=0.85 ? 'high' : ratio>=0.70 ? 'warning' : 'normal';
    const gauge=$('contextGauge'), compact=$('compactChat');
    gauge.dataset.level=level;
    const estimate=usage?.source==='estimate';
    const detail=known ? (estimate?'估算':'最近一轮')+'上下文用量 '+usage.used.toLocaleString()+' / '+
      usage.limit.toLocaleString()+' Token（'+Math.round(ratio*100)+'%）' : '当前会话暂无模型上下文用量。';
    const overflow=level==='overflow';
    gauge.dataset.count=known && !overflow;
    const caption=overflow?'上下文已满':known?(estimate?'约 ':'')+tokenCount(usage.used)+' / '+tokenCount(usage.limit):'上下文';
    gauge.textContent=caption+(['high','overflow'].includes(level)?' · 压缩':'');
    gauge.title=(overflow?'上轮输入超出模型上下文。':'')+detail;
    gauge.setAttribute('aria-label','对话上下文，'+gauge.title);
    $('contextUsageDetail').textContent=gauge.title;
    const policy=state.chatCompaction;
    settings.hidden=!policy;
    const key=JSON.stringify([selected,policy]);
    if(key!==formKey){
      const editing=settings.open && settings.contains(document.activeElement);
      formKey=key;
      settings.open=false;
      settings.querySelector('div').replaceChildren(...(policy?[compactionForm(policy,refresh,selected)]:[]));
      if(editing && policy)summary.focus({preventScroll:true});
    }
    if(policy){
      const limit=known?Math.min(Math.floor(usage.limit*policy.percent/100),policy.tokens || Infinity):0;
      const threshold=limit?' · 约 '+tokenCount(limit)+' Token':policy.tokens?' · 上限 '+tokenCount(policy.tokens)+' Token':'';
      summary.textContent='自动压缩 · '+policy.percent+'%'+threshold+'（'+(policy.inherited?'跟随全局':'此私聊')+'）';
      summary.title=known?'按最近一轮模型的上下文窗口估算。实际触发点还受模型可用容量约束。':'模型的上下文窗口确定后会显示预计触发用量。';
    }
    compact.textContent=inFlight.has(selected)?'处理中…':overflow?'压缩历史并准备续办':'压缩历史';
    const disabled=inFlight.has(selected) || state.busyChats.includes(selected) || !state.messages.length;
    compact.disabled=$('startNewTopic').disabled=disabled;
  }
  const history=$('longItems'),entries=history.querySelector('div');
  history.ontoggle=action(async()=>{
    entries.replaceChildren();
    if(!history.open)return;
    const chat=selected, items=await call('longItems',chat);
    if(chat!==selected || !history.open)return;
    if(!items.length)entries.textContent='此会话暂无长输出。';
    for(const item of items){
      const button=document.createElement('button'),output=document.createElement('pre');
      button.textContent=item.label+(item.total?' · '+item.total+' 字符':'');
      let cursor;
      button.onclick=action(async()=>{
        button.disabled=true;
        try{
          const page=await call('itemPage',{chat,itemId:item.id,part:item.part,cursor});
          if(chat!==selected)return;
          cursor=page.nextCursor;output.append(document.createTextNode(page.text));
          button.textContent=cursor?'读取下一页':'已读完';button.disabled=!cursor;
        }catch(error){button.disabled=false;throw error;}
      });
      entries.append(button,output);
    }
  });
  $('contextMenu').addEventListener('toggle',()=>{if(!$('contextMenu').matches(':popover-open')){history.open=false;settings.open=false;}});
  for (const op of ['compactChat','startNewTopic']) {
    $(op).onclick=action(async () => {
      const chat=selected, recover=op==='compactChat' && state.contextUsage?.overflow;
      if (inFlight.has(chat)) return;
      inFlight.add(chat);
      render();
      try {
        const changed=await call(op,chat);
        if (selected!==chat) return;
        $('contextMenu').hidePopover();
        if(changed?.compacted===false){notice('Host 已检查上下文，目前无需压缩。');return;}
        if (!changed) {notice('当前已是新话题。');return;}
        if (recover && !editor.parts().length) {
          editor.set(['请从上一条请求中断处继续，先核实已完成的操作，再处理剩余部分。']);
          $('input').focus();
          notice('历史已压缩。核对输入框中的续办请求后即可发送。');
        } else notice(op==='compactChat'?'历史已压缩。':'已开启新话题。');
      } finally {
        inFlight.delete(chat);
        await refresh();
      }
    });
  }
  return render;
}

export function insertTopicDividers(thread,checkpoints) {
  const boundaries=(checkpoints || []).filter(c=>c.kind==='new_topic').sort((a,b)=>a.cutoffSeq-b.cutoffSeq);
  if (!boundaries.length) return;
  const rows=[...thread.querySelectorAll('.message[data-seq]')];
  let i=0;
  for (const cp of boundaries) {
    while(i<rows.length && Number(rows[i].dataset.seq)<=cp.cutoffSeq) i++;
    const divider=document.createElement('div');
    divider.className='topic-divider';
    divider.dataset.cutoff=cp.cutoffSeq;
    divider.setAttribute('role','separator');
    const date=new Date(cp.createdAt);
    divider.textContent='新话题 · '+date.toLocaleString([], {month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});
    thread.insertBefore(divider,rows[i] || null);
  }
}
