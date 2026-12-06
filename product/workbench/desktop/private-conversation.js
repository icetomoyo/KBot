import {$,call,action,selected,state,byId,notice} from './view-elements.js';
import {focusHeaderAction} from './header-actions.js';

const warning='分支切换与重试不会撤销磁盘上已经产生的文件修改。';
export function privateConversation({refresh}) {
  let edit, side, busy=false, opening=0;
  const panel=$('sidePanel');
  const request=()=>({chat:side.chat,id:side.id});
  async function change(args) {
    if(busy)return;
    busy=true;
    for(const b of $('thread').querySelectorAll('.branch-action'))b.disabled=true;
    try {await call('changeBranch',args);} finally {busy=false;await refresh();}
  }
  $('branchEdit').onclose=action(async()=>{
    const original=edit;edit=null;
    if(original && $('branchEdit').returnValue==='apply' && original.chat===selected)
      await change({...original,text:$('branchText').value});
  });
  function render(c) {
    const direct=c.kind==='direct' && !c.archived && byId(c.id)?.engine==='kodax';
    $('sideChat').hidden=!direct;
    if(side && side.chat!==c.id)closeSide();
    if(edit && edit.chat!==c.id)$('branchEdit').close('cancel');
    const nav=state.navigation;
    if(!direct || !nav?.turns.length)return;
    const disabled=busy || state.busyChats.includes(c.id) || !!state.queue.length;
    for(const turn of nav.turns) {
      const args={chat:c.id,seq:turn.seq,session:nav.session};
      function button(seq,label,fn,title=warning) {
        const header=$('thread').querySelector('[data-seq="'+seq+'"] > small');
        if(!header)return;
        const b=document.createElement('button');b.className='branch-action';b.type='button';b.textContent=label;
        b.title=title;b.disabled=disabled;b.onclick=action(fn);header.append(b);
      }
      button(turn.seq,'编辑重发',()=>{
        edit=args;const layout=state.messageParts.find(p=>p.seq===turn.seq)?.layout;
        $('branchText').value=layout ? layout.filter(p=>typeof p==='string').join('') : state.messages.find(m=>m.seq===turn.seq).body;
        $('branchEdit').returnValue='cancel';$('branchEdit').showModal();$('branchText').focus();
      });
      if(turn===nav.turns.at(-1))button(turn.reply,'重试',()=>change(args));
      if(turn.choices.length>1) {
        const index=turn.choices.indexOf(turn.seq);
        const anchor=$('thread').querySelector('[data-seq="'+turn.seq+'"]') ? turn.seq : turn.reply;
        if(index>0)button(anchor,'‹',()=>change({...args,choice:turn.choices[index-1]}),'上一分支。'+warning);
        const count=document.createElement('span');count.textContent=(index+1)+' / '+turn.choices.length;
        $('thread').querySelector('[data-seq="'+anchor+'"] > small')?.append(count);
        if(index+1<turn.choices.length)button(anchor,'›',()=>change({...args,choice:turn.choices[index+1]}),'下一分支。'+warning);
      }
    }
  }
  function status(running,partial,approval) {
    $('sideSend').disabled=running;$('sideStop').hidden=!running;
    $('sidePartial').textContent=partial || '';
    $('sidePermission').hidden=!approval;$('sidePermission').firstElementChild.textContent=approval || '';
  }
  async function open() {
    const chat=selected, revision=++opening;
    const data=await call('openSide',chat);
    if(chat!==selected || revision!==opening)return;
    side={id:data.id,chat};
    $('sideHistory').replaceChildren(...data.messages.map(m=>{
      const p=document.createElement('p'),who=document.createElement('b');
      who.textContent=m.role==='user'?'你':m.role==='assistant'?byId(chat).name:'工作台';
      p.append(who,document.createTextNode(m.text));return p;
    }));
    status(data.running,data.partial,data.approval);
    if(!panel.open)panel.show();
    $('sideHistory').scrollTop=$('sideHistory').scrollHeight;
    $('sideText').focus();
  }
  $('sideChat').onclick=action(open);
  function closeSide(){
    side=null;opening++;$('sideText').value='';
    if(panel.open)panel.close();
  }
  $('sideClose').onclick=closeSide;
  panel.onkeydown=e=>{if(e.key==='Escape'){e.preventDefault();e.stopPropagation();closeSide();focusHeaderAction($('sideChat'));}};
  panel.oncancel=event=>{event.preventDefault();closeSide();};
  $('sideForm').onsubmit=e=>{
    e.preventDefault();if(!side || $('sideSend').disabled)return;
    const text=$('sideText').value.trim();if(!text)return;
    const args=request();$('sideText').value='';status(true,'');
    const p=document.createElement('p');p.textContent='你　'+text;$('sideHistory').append(p);
    call('sendSide',{...args,text}).catch(error=>{if(side?.id===args.id){notice(error.message);status(false,'');}});
  };
  $('sideStop').onclick=action(()=>call('stopSide',request()));
  for(const [id,allow] of [['sideAllow',true],['sideDeny',false]])
    $(id).onclick=action(()=>call('decideSide',{...request(),allow}));
  function event(e) {
    if(!panel.open || side?.id!==e.id || side.chat!==e.chat)return;
    if(e.type==='side_finished')open().catch(error=>notice(error.message));
    else status(true,e.partial,e.approval);
  }
  return {render,event};
}
