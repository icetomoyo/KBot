import { $, action, byId, call, chart, selected, state, syncActivityAvatars } from './view-elements.js';
import { resultLabel } from './team-search.mjs';
import { chatListDrag } from './chat-list-drag.js';
import { chatListMenu } from './chat-list-menu.js';

export function chatList({switchChat,refresh,openProfile,chatOperations,exportChat}) {
  const rows=new Map();
  const pinned=$('pinnedChats'),recent=$('recentList');
  const renderSections=chatListDrag(refresh);
  chatListMenu({refresh,openProfile,chatOperations,exportChat});
  function metadata(parent) {
    const preview=document.createElement('span'),badge=document.createElement('span'),time=document.createElement('time');
    preview.className='chat-preview';
    badge.className='chat-unread';
    time.className='chat-time';
    parent.append(time,badge,preview);
    return {preview,badge,time};
  }
  function updatePreview(preview,chat) {
    preview.textContent=chat.hasDraft?'[草稿] '+chat.draftPreview:chat.lastMessagePreview;
    preview.classList.toggle('is-draft',chat.hasDraft);
    preview.hidden=!preview.textContent;
  }
  function updateMeta({preview,badge,time},chat) {
    updatePreview(preview,chat);
    badge.hidden=!chat.unreadCount && !chat.markedUnread;
    badge.textContent=chat.unreadCount?String(chat.unreadCount):'';
    badge.ariaLabel=chat.unreadCount?chat.unreadCount+' 条未读消息':'未读';
    time.hidden=chat.lastMessageAt==null;
    if(!time.hidden){
      const at=new Date(chat.lastMessageAt);
      time.dateTime=at.toISOString();
      time.textContent=at.toDateString()===new Date().toDateString()
        ?at.toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'}):at.toLocaleDateString([],{month:'numeric',day:'numeric'});
    }
  }
  const primaryMeta=metadata($('primaryBot').querySelector('.primary-meta'));

  function createRow(id) {
    const row=document.createElement('div');
    row.className='chat-row';
    row.dataset.chat=id;
    row.draggable=true;
    const button=document.createElement('button'),label=document.createElement('span');
    button.className='chat';
    button.id='chat-'+id;
    button.setAttribute('aria-haspopup','menu');
    button.setAttribute('aria-keyshortcuts','Shift+F10');
    button.onclick=()=>switchChat(id);
    const body=document.createElement('span');
    body.className='chat-summary';
    body.append(label);
    button.append(body);
    const meta=metadata(body);
    const pin=document.createElement('button');
    pin.id='pin-'+id;
    pin.className='pin-chat icon-btn-sm';
    pin.innerHTML='<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="m15 3 6 6-3 1-4 4-1 4-7-7 4-1 4-4zM9 15l-6 6"/></svg>';
    pin.onclick=action(async()=>{
      await call('setChatPinned',{id,pinned:pin.getAttribute('aria-pressed')!=='true'});
      await refresh();
    });
    row.append(button,pin);
    return {row,button,label,pin,meta};
  }

  function update(entry,chat) {
    const {button,label,pin}=entry;
    updateMeta(entry.meta,chat);
    const colleague=chat.kind==='direct' && byId(chat.id);
    const waiting=state.waitingChats.includes(chat.id) || colleague?.waitingForApproval;
    const name=chat.title+(state.questionChats?.includes(chat.id)?' · 等你回答':waiting?' · 等你确认':colleague?.busy?' · 工作中':'');
    const duplicate=colleague && state.bots.some(b=>b.id!==chat.id && b.name===chat.title);
    const detail=duplicate?(colleague.role || '同事 · '+chat.id.slice(-6)):'';
    if(entry.name!==name || entry.detail!==detail){
      if(detail)label.replaceChildren(resultLabel(name,detail));
      else label.textContent=name;
      entry.name=name;
      entry.detail=detail;
    }
    const members=JSON.stringify([chat.kind,...chat.members.slice(0,4)]);
    if(entry.members!==members){
      entry.portrait?.remove();
      entry.portrait=chart(chat,54,'sidebar/'+chat.id);
      button.prepend(entry.portrait);
      entry.members=members;
    } else syncActivityAvatars(entry.portrait);
    button.setAttribute('aria-current',String(chat.id===selected));
    button.classList.toggle('current',chat.id===selected);
    button.classList.toggle('chat-busy',!!(state.busyChats.includes(chat.id) || colleague?.busy) && !waiting);
    button.title=colleague?.lastActiveAt?'最近活跃 '+new Date(colleague.lastActiveAt).toLocaleString():'';
    pin.title=(chat.pinned?'取消置顶':'置顶')+'「'+chat.title+'」';
    pin.setAttribute('aria-label',pin.title);
    pin.setAttribute('aria-pressed',String(chat.pinned));
  }

  function render() {
    updateMeta(primaryMeta,state.chats.find(chat=>chat.id==='kbot'));
    const chats=state.chats.filter(chat=>chat.id!=='kbot');
    const present=new Set(chats.map(chat=>chat.id));
    for(const [id,entry] of rows){
      if(!present.has(id)){entry.row.remove();rows.delete(id);}
    }
    let pinnedCount=0,recentCount=0;
    for(const chat of chats){
      let entry=rows.get(chat.id);
      if(!entry){entry=createRow(chat.id);rows.set(chat.id,entry);}
      update(entry,chat);
      const list=chat.pinned?pinned:recent;
      const next=list.children[chat.pinned?pinnedCount++:recentCount++] ?? null;
      if(entry.row===next)continue;
      if(entry.row.isConnected)list.moveBefore(entry.row,next);
      else list.insertBefore(entry.row,next);
    }
    renderSections();
  }
  function renderDraft(chat) {
    const meta=chat.id==='kbot'?primaryMeta:rows.get(chat.id)?.meta;
    if(meta)updatePreview(meta.preview,chat);
  }
  return {render,renderDraft};
}
