const node=(tag,txt)=>{const el=document.createElement(tag);el.textContent=txt ?? '';return el;};
function highlight(text,query) {
  const span=node('span',text);
  const i=query?text.toLowerCase().indexOf(query.toLowerCase()):-1;
  if(i>=0) span.replaceChildren(text.slice(0,i),node('mark',text.slice(i,i+query.length)),text.slice(i+query.length));
  return span;
}

export function archiveSearch({dialog,input,caption,peers,call,openMessage,previewFile,notice}) {
  const list=dialog.querySelector('#archiveRows'), filter=dialog.querySelector('#directoryBotFilter');
  let generation=0,timer,cursor=0,items=[],pane;
  function invalidate() {
    ++generation; clearTimeout(timer);items=[];cursor=0;
    input.removeAttribute('aria-activedescendant');
  }
  function activate(view) {
    invalidate();
    pane=view;
    if(pane==='files') filter.replaceChildren(new Option('全部同事',''),...peers().map(b=>new Option(b.name,b.id)));
  }
  function select(i,scroll) {
    cursor=i;
    for(const [n,row] of [...list.children].entries()) row.setAttribute('aria-selected',n===i);
    if(list.children[i]) {
      input.setAttribute('aria-activedescendant',list.children[i].id);
      if(scroll) list.children[i].scrollIntoView({block:'nearest'});
    }
  }
  function jump(item) {
    dialog.close();
    openMessage(item.chat,pane==='messages'?item.seq:undefined);
  }
  function fileAction(name,label,fn) {
    const btn=node('button',label);
    btn.dataset.action=name;btn.type='button';
    btn.onclick=async()=>{try {await fn();} catch(e){notice(e.message);}};
    return btn;
  }
  function draw(query) {
    list.replaceChildren();
    items.forEach((item,i)=>{
      const isFile=pane==='files';
      const row=node(isFile?'article':'button');
      row.setAttribute('role',isFile?'row':'option');
      row.className='archive-result';row.id='archive-option-'+i;
      const main=node('div'), meta=node('small',[isFile?item.botName:item.authorName,item.chatTitle,
        item.stamp?new Date(item.stamp).toLocaleString([], {month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'}):''].filter(Boolean).join(' · '));
      const title=highlight((isFile?item.name:item.snippet) || '',query);
      main.append(title,meta);row.append(main);
      if(isFile) {
        main.setAttribute('role','gridcell');row.dataset.path=item.path;
        if(item.topic) main.append(node('small',item.topic));
        const actions=node('div');actions.setAttribute('role','gridcell');actions.className='archive-actions';
        actions.append(fileAction('preview','预览',()=>previewFile(item.chat,item.path)),
          fileAction('reveal','打开所在文件夹',()=>call('revealFile',{chat:item.chat,path:item.path})),
          fileAction('open-chat','回原会话',()=>jump(item)));
        row.append(actions);
      } else {
        row.type='button';row.tabIndex=-1;row.dataset.seq=item.seq;
        row.onclick=()=>jump(item);
      }
      list.append(row);
    });
    caption.textContent=items.length ? '显示 '+items.length+' 项结果' : '没有匹配结果。';
    select(0,false);
  }
  function search(debounce=false) {
    invalidate();
    list.replaceChildren();list.scrollTop=0;
    const query=input.value.trim(), version=generation;
    if(pane==='messages' && [...query].length<2) {caption.textContent='输入至少两个字符搜索历史消息。';return;}
    caption.textContent='正在查找…';
    const run=async()=>{
      try {
        const results=pane==='messages' ? await call('searchMessages',{query,limit:30}) :
          await call('listDeliverables',{query,botId:filter.value || undefined,limit:50});
        if(version!==generation || !dialog.open)return;
        items=results;
        draw(query);
      } catch(e){if(version===generation) caption.textContent=e.message;}
    };
    if(debounce) timer=setTimeout(run,180);else void run();
  }
  filter.onchange=()=>search();
  function key(e) {
    if(!items.length)return;
    if(['ArrowUp','ArrowDown'].includes(e.key)) {
      e.preventDefault();select(Math.max(0,Math.min(items.length-1,cursor+(e.key==='ArrowUp'?-1:1))),true);
    } else if(e.key==='Enter') {
      e.preventDefault();
      if(pane==='messages') jump(items[cursor]);
      else list.children[cursor].querySelector('[data-action=preview]').click();
    }
  }
  return {search,key,activate,invalidate};
}
