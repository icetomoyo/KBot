import { action, call } from './view-elements.js';
import { opensWithSystemApp } from './file-types.js';
import { panelFiles } from './chat-files.mjs';

const element = (tag, cls, text) => {
  const el = document.createElement(tag);
  el.className = cls;
  if (text) el.textContent = text;
  return el;
};

function fileRow(file, chat, preview, panel) {
  const row = element('div',panel ? 'panel-file' : 'file file-card');
  const icon = element('span','file-glyph');
  icon.setAttribute('aria-hidden','true');
  const glyph = file.kind==='image' ? 'M3 4h18v16H3z M4 17l5-5 4 4 3-3 5 5 M15 8h2' :
    ['csv','tsv','xlsx'].includes(file.ext) ? 'M3 4h18v16H3z M3 9h18 M3 14h18 M10 9v11' :
    file.kind==='text' ? 'M8 7l-5 5 5 5 M16 7l5 5-5 5 M14 4l-4 16' :
    'M5 3h9l5 5v13H5z M14 3v6h5 M8 13h8 M8 17h5';
  icon.innerHTML = '<svg class="ico" viewBox="0 0 24 24"><path d="'+glyph+'"/></svg>';
  const info = element('span','file-info'), name = element('b','file-name',file.name);
  name.title = file.path;
  info.append(name);
  row.append(icon,info);
  if (panel) {
    const location = /(?:^|\/)workspace$/i.test(file.folder) ? '工作区' : file.folder;
    row.append(element('small','file-folder',[file.label,location].filter(Boolean).join(' · ')));
  }
  if (!panel) row.onclick=action(e=>{
    if(!e.target.closest('button')) return file.kind ? preview(chat,file.path) : call('openFile',{chat,path:file.path});
  });
  if (!panel) row.append(element('small','file-type',file.label));
  const button = (label,title,fn,disabled=false) => {
    const btn = element('button','file-action',label);
    btn.type='button'; btn.title=title; btn.disabled=disabled;
    btn.setAttribute('aria-label',label+' '+file.name);
    btn.onclick=action(fn);
    row.append(btn);
  };
  button('预览',file.kind?'在工作台预览':'此格式暂无预览',()=>preview(chat,file.path),!file.kind);
  if (panel) button('目录','在文件夹中定位',()=>call('revealFile',{chat,path:file.path}));
  button('打开',opensWithSystemApp(file.path)?'用系统默认应用打开':'在文件夹中显示',()=>call('openFile',{chat,path:file.path}));
  return row;
}

export function replyFileRows({visible,hidden},chat,preview,openFiles) {
  const group=element('div','reply-files');
  for (const file of visible) group.append(fileRow(file,chat,preview,false));
  if (hidden.length) {
    const supporting=hidden.every(f=>!f.primary);
    const names=hidden.slice(0,2).map(f=>f.name).join('、');
    const text=supporting ? '另有 '+hidden.length+' 个过程文件（'+names+(hidden.length>2?' 等':'')+'）' : '另有 '+hidden.length+' 个文件';
    const btn=element('button','more-files',text+' · 在右侧栏查看 ›');
    btn.title=btn.textContent; btn.onclick=()=>openFiles(hidden.map(f=>f.path));
    group.append(btn);
  }
  return group;
}

export function filePanel(container,conversation,preview,revealPaths=[]) {
  const chat=conversation.id;
  const toolbar=element('div','file-panel-toolbar');
  const order=element('small','','组内按修改时间从新到旧');
  order.hidden=true;
  toolbar.append(order);
  if(conversation.kind==='direct' && !conversation.archived) {
    const open=element('button','soft','打开工作目录');
    open.type='button'; open.title='在系统文件管理器中打开此 Bot 的工作目录';
    open.onclick=action(()=>call('openBotWorkspace',chat));
    toolbar.append(open);
  }
  const search=element('input','file-filter'); search.type='search'; search.placeholder='按文件名筛选';
  search.setAttribute('aria-label',search.placeholder);
  const groups=Object.entries({documents:'文档与成果',supporting:'过程与其他文件'}).map(([key,title])=>{
    const details=element('details','file-group'), summary=element('summary',''), rows=element('div','');
    summary.title='按最近修改时间排序';
    details.hidden=true; details.append(summary,rows);
    return {details,summary,rows,title,key,byPath:new Map()};
  });
  const empty=element('p','file-empty','正在读取文件…');
  search.hidden=true;
  container.append(toolbar,search,...groups.map(g=>g.details),empty);
  let all=[], signature;
  function paint() {
    const term=search.value.trim().toLowerCase();
    const matches=all.filter(f=>f.name.toLowerCase().includes(term));
    for (const g of groups) {
      const items=matches.filter(f=>f.group===g.key);
      g.details.hidden=!items.length;
      g.summary.textContent=g.title+' · '+items.length;
      const visible=new Set(items.map(file=>file.path));
      for (const [path,row] of g.byPath) {
        if (!visible.has(path)) {row.remove(); g.byPath.delete(path);}
      }
      items.forEach((file,i)=>{
        let row=g.byPath.get(file.path);
        if (!row) {
          row=fileRow(file,chat,preview,true);
          g.byPath.set(file.path,row);
        }
        const next=g.rows.children[i] ?? null;
        if (row!==next) {
          if (row.isConnected) g.rows.moveBefore(row,next);
          else g.rows.insertBefore(row,next);
        }
      });
    }
    empty.hidden=!!matches.length;
    empty.textContent=all.length?'没有匹配的文件':'暂无文件';
  }
  let beforeSearch;
  search.oninput=()=>{
    if(search.value && !beforeSearch) beforeSearch=groups.map(g=>g.details.open);
    if(search.value) groups.forEach(g=>g.details.open=true);
    else if(beforeSearch) {groups.forEach((g,i)=>g.details.open=beforeSearch[i]);beforeSearch=null;}
    paint();
  };
  function update(files) {
    const next=JSON.stringify(files.map(f=>[f.path,f.group]));
    if(signature===next) return;
    if (!all.length) {
      const first=groups.find(g=>files.some(f=>f.group===g.key));
      for (const g of groups) g.details.open=g===first || files.some(f=>f.group===g.key && revealPaths.includes(f.path));
    } else if (!all.some(f=>f.primary) && files.some(f=>f.primary)) groups[0].details.open=true;
    signature=next; all=files;
    order.hidden=files.length<2;
    search.hidden=files.length<=5 && !search.value;
    paint();
  }
  let stopped=false, timer;
  async function refresh() {
    try {
      if (!document.hidden) {
        const rows=await call('listChatFiles',chat);
        if (!stopped) update(panelFiles(rows));
      }
    } catch (error) {
      if (!stopped) {
        empty.hidden=false; empty.textContent=error.message;
        signature=undefined;
      }
    } finally {
      if (!stopped) timer=setTimeout(refresh,2000);
    }
  }
  refresh();
  return ()=>{stopped=true; clearTimeout(timer);};
}
