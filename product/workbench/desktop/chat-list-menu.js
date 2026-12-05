import {$,action,call,state} from './view-elements.js';

export function chatListMenu({refresh,openProfile,chatOperations,exportChat}) {
  const menu=$('chatListMenu'),sidebar=$('sidebar');
  let trigger;
  function show(event) {
    const row=event.target.closest('.chat-row');
    const primary=event.target.closest('#primaryBot');
    const chat=state?.chats.find(c=>c.id===(primary?'kbot':row?.dataset.chat));
    if(!chat)return;
    event.preventDefault();
    trigger=primary || row.querySelector('.chat');
    const {left,bottom}=trigger.getBoundingClientRect();
    const keyboard=event.type==='keydown' || (!event.clientX && !event.clientY);
    menu.replaceChildren();
    function item(label,run,disabled=false) {
      const button=document.createElement('button');
      button.setAttribute('role','menuitem');
      button.textContent=label;
      button.disabled=disabled;
      button.onclick=action(async()=>{
        menu.hidePopover();
        trigger.focus();
        await run();
      });
      menu.append(button);
    }
    if(!primary)item(chat.pinned?'取消置顶':'置顶',async()=>{
      await call('setChatPinned',{id:chat.id,pinned:!chat.pinned});
      await refresh();
    });
    if(chat.pinned) {
      const ids=state.chats.filter(c=>c.pinned).map(c=>c.id),from=ids.indexOf(chat.id);
      for(const [label,offset] of [['上移',-1],['下移',1]]) {
        const to=from+offset;
        item(label,async()=>{
          const ordered=ids.slice();
          ordered.splice(from,1);
          ordered.splice(to,0,chat.id);
          await call('reorderPinnedChats',ordered);
          await refresh();
        },to<0 || to>=ids.length);
      }
    }
    const unread=!!(chat.unreadCount || chat.markedUnread);
    item(unread?'标为已读':'标为未读',async()=>{
      await call('markChatRead',{chat:chat.id,unread:!unread});
      await refresh();
    });
    item(chat.kind==='group'?'群聊资料与设置':'打开资料与设置',()=>openProfile(chat.id));
    item('导出对话（Markdown）…',()=>exportChat(chat));
    for(const [label,run] of chatOperations(chat))item(label,run);
    menu.showPopover();
    menu.style.left=Math.max(0,Math.min(keyboard?left:event.clientX,innerWidth-menu.offsetWidth))+'px';
    menu.style.top=Math.max(0,Math.min(keyboard?bottom:event.clientY,innerHeight-menu.offsetHeight))+'px';
    menu.firstElementChild.focus({preventScroll:true});
  }
  sidebar.addEventListener('contextmenu',show);
  sidebar.addEventListener('keydown',e=>{
    if(e.key==='ContextMenu' || (e.shiftKey && e.key==='F10'))show(e);
  });
  menu.addEventListener('keydown',e=>{
    if(e.key==='Escape') {
      e.preventDefault();e.stopPropagation();
      menu.hidePopover();trigger?.focus();
      return;
    }
    const buttons=[...menu.querySelectorAll('button:enabled')];
    const current=buttons.indexOf(document.activeElement);
    const next={ArrowDown:current+1,ArrowUp:current-1,Home:0,End:buttons.length-1}[e.key];
    if(next!==undefined) {
      e.preventDefault();buttons[(next+buttons.length)%buttons.length].focus();
    } else if(e.key==='Tab')menu.hidePopover();
  });
}
