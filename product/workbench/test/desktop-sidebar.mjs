import assert from 'node:assert/strict';

export async function verify(ev,until,restart) {
  const api=(op,arg)=>ev('window.kbot.call('+JSON.stringify(op)+','+JSON.stringify(arg)+')');
  const a=await api('saveBot',{name:'甲'}),b=await api('saveBot',{name:'乙'});
  const g=await api('createGroup',{title:'群',members:[a,b]});
  const chat=id=>'#chat-'+id;
  const order=ids=>until(async()=>JSON.stringify(await ev('[...document.querySelectorAll("#pinnedChats .chat")].map(el=>el.id.slice(5))'))===JSON.stringify(ids),'置顶顺序应为 '+ids.join(','));
  const element=selector=>'document.querySelector('+JSON.stringify(selector)+')';
  const dragStart=id=>ev(`{
    window.sidebarTransfer=new DataTransfer();
    ${element(chat(id))}.dispatchEvent(new DragEvent('dragstart',{bubbles:true,dataTransfer:window.sidebarTransfer}));
  }`);
  const drop=async(target,after=false)=>{
    await ev(`{
      const el=${element(target)},r=el.getBoundingClientRect();
      for(const type of ['dragover','drop']) el.dispatchEvent(new DragEvent(type,{
        bubbles:true,cancelable:true,dataTransfer:window.sidebarTransfer,clientY:r.top+r.height*${after?'0.8':'0.2'}
      }));
    }`);
  };
  await until(()=>ev('!!'+element(chat(g))),'侧栏群聊未显示');
  assert.equal(await ev(element('#primaryBot')+'.draggable'),false);
  assert.equal(await ev(element(chat(a))+".closest('.chat-row').draggable"),true);
  assert.equal(await ev(`(()=>{
    const dataTransfer=new DataTransfer();dataTransfer.items.add(new File(['附件'],'附件.txt'));
    return ${element('#recentList')}.dispatchEvent(new DragEvent('dragover',{dataTransfer,bubbles:true,cancelable:true}));
  })()`),true,'外部附件被侧栏拖拽处理器拦截');
  await dragStart(a);
  assert.equal(await ev(element('#pinnedSection')+'.innerText.includes("拖到此处置顶")'),true);
  await drop('#pinnedSection');await order([a]);
  await dragStart(b);await drop(chat(a),true);await order([a,b]);
  await dragStart(g);await drop(chat(b));await order([a,g,b]);
  await dragStart(b);await drop(chat(a));await order([b,a,g]);
  await dragStart(a);await drop('#recentList');await order([b,g]);
  ev=await restart();
  await order([b,g]);
  const menu='[role=menu]:popover-open';
  const openMenu=async(id,keyboard=false)=>{
    await ev(`{
      const button=${element(chat(id))};button.focus();
      button.dispatchEvent(${keyboard?"new KeyboardEvent('keydown',{key:'F10',shiftKey:true,bubbles:true,cancelable:true})":"new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:100,clientY:220})"});
    }`);
    assert.equal(await ev('!!'+element(menu)),true);
    assert.equal(await ev('!!document.querySelector("dialog[open]")'),false);
  };
  const choose=text=>ev('[...document.querySelectorAll('+JSON.stringify(menu+' [role=menuitem]')+')].find(el=>el.textContent==='+JSON.stringify(text)+').click()');
  await openMenu(g,true);
  await ev.press('ArrowDown');
  assert.equal(await ev('document.activeElement.textContent'),'上移');
  await ev.press('Enter');await order([g,b]);
  await openMenu(b);
  await ev.escape();
  assert.equal(await ev('!!'+element(menu)),false);
  assert.equal(await ev('document.activeElement.id'),'chat-'+b);
  await openMenu(a);
  const outside=await ev(`(()=>{const r=${element('#primaryBot')}.getBoundingClientRect();return {x:r.left+2,y:r.top+2};})()`);
  for(const type of ['mousePressed','mouseReleased'])await ev.mouseButton(type,outside);
  assert.equal(await ev('!!'+element(menu)),false);
  await openMenu(a);await choose('置顶');await order([a,g,b]);
  await openMenu(a);await choose('取消置顶');await order([g,b]);
  await openMenu(g);await choose('群聊资料与设置');
  await until(()=>ev('document.querySelector("#profileDialog[open] .identity strong")?.textContent==="群"'),'资料操作未打开目标群聊');
  await ev.escape();
  await openMenu(a);await choose('清空当前对话');
  assert.match(await ev(element('#dialogTitle')+'.textContent'),/甲/);
  await ev(element('#closeDialog')+'.click()');
  await openMenu(a);await choose('归档同事');await ev(element('#save')+'.click()');
  await until(()=>ev('!'+element(chat(a))),'菜单归档未移除目标同事');
  await openMenu(g);await choose('删除群聊');await ev(element('#save')+'.click()');
  await until(()=>ev('!'+element(chat(g))),'菜单删除未移除目标群聊');
  await order([b]);
}
