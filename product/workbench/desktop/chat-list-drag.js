import {$,action,call} from './view-elements.js';

export function chatListDrag(refresh) {
  const sidebar=$('sidebar'),pinned=$('pinnedSection'),recent=$('recentList').parentElement;
  const mime='application/x-kbot-chat';
  let source,indicator;
  function clearIndicator() {
    if(indicator) delete indicator.dataset.dropEdge;
    indicator=null;
  }
  function render() {
    pinned.hidden=!source && !$('pinnedChats').childElementCount;
    $('pinDropHint').hidden=!source || !!$('pinnedChats').childElementCount;
    $('recentHeading').hidden=pinned.hidden || (!source && !$('recentList').childElementCount);
  }
  function finish() {
    clearIndicator();
    source=null;
    sidebar.classList.remove('dragging-chat');
    render();
  }
  sidebar.addEventListener('dragstart',e=>{
    const row=e.target.closest('.chat-row');
    if(!row)return;
    source=row.dataset.chat;
    e.dataTransfer.setData(mime,source);
    e.dataTransfer.effectAllowed='move';
    sidebar.classList.add('dragging-chat');
    render();
  });
  sidebar.addEventListener('dragend',finish);
  for(const zone of [pinned,recent]) {
    const accepts=e=>source && e.dataTransfer.types.includes(mime) &&
      (zone===pinned || $('pinnedChats').contains($('chat-'+source)));
    function destination(y) {
      const rows=[...$('pinnedChats').children].filter(row=>row.dataset.chat!==source);
      const before=rows.find(row=>{const r=row.getBoundingClientRect();return y<r.top+r.height/2;});
      return {rows,before,index:before?rows.indexOf(before):rows.length};
    }
    zone.addEventListener('dragover',e=>{
      if(!accepts(e))return;
      e.preventDefault();
      e.dataTransfer.dropEffect='move';
      clearIndicator();
      if(zone===pinned) {
        const {rows,before}=destination(e.clientY);
        indicator=before || rows.at(-1) || pinned;
        indicator.dataset.dropEdge=before?'before':'after';
      } else {
        indicator=recent;
        indicator.dataset.dropEdge='inside';
      }
    });
    zone.addEventListener('dragleave',e=>{if(!zone.contains(e.relatedTarget))clearIndicator();});
    zone.addEventListener('drop',action(async e=>{
      if(!accepts(e) || e.dataTransfer.getData(mime)!==source)return;
      e.preventDefault();
      const id=source,{rows,index}=destination(e.clientY);
      const alreadyPinned=$('pinnedChats').contains($('chat-'+id));
      finish();
      if(zone===pinned && alreadyPinned) {
        const ids=rows.map(row=>row.dataset.chat);
        ids.splice(index,0,id);
        await call('reorderPinnedChats',ids);
      } else await call('setChatPinned',{id,pinned:zone===pinned,index});
      await refresh();
    }));
  }
  return render;
}
