import { action, call } from './view-elements.js';
import { opensWithSystemApp } from './file-types.js';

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
  if (panel && file.folder) info.append(element('small','file-folder',file.folder));
  row.append(icon,info);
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
    btn.title=btn.textContent; btn.onclick=()=>openFiles(supporting);
    group.append(btn);
  }
  return group;
}

export function filePanel(container,chat,preview,revealSupporting) {
  const search=element('input','file-filter'); search.type='search'; search.placeholder='按文件名筛选';
  search.setAttribute('aria-label',search.placeholder);
  const groups=['交付成果','过程与脚本'].map(title=>{
    const details=element('details','file-group'), summary=element('summary',''), rows=element('div','');
    details.append(summary,rows);
    return {details,summary,rows,title};
  });
  const empty=element('p','file-empty');
  container.append(search,...groups.map(g=>g.details),empty);
  let all=[], signature;
  function paint() {
    const term=search.value.trim().toLowerCase();
    const matches=all.filter(f=>f.name.toLowerCase().includes(term));
    for (const [i,g] of groups.entries()) {
      const items=matches.filter(f=>f.primary===(i===0));
      g.details.hidden=!items.length;
      g.summary.textContent=g.title+' · '+items.length;
      g.rows.replaceChildren(...items.map(f=>fileRow(f,chat,preview,true)));
    }
    empty.hidden=!!matches.length;
    empty.textContent=all.length?'没有匹配的文件':'当前会话还没有交付文件';
  }
  let beforeSearch;
  search.oninput=()=>{
    if(search.value && !beforeSearch) beforeSearch=groups.map(g=>g.details.open);
    if(search.value) groups.forEach(g=>g.details.open=true);
    else if(beforeSearch) {groups.forEach((g,i)=>g.details.open=beforeSearch[i]);beforeSearch=null;}
    paint();
  };
  return files=>{
    const next=JSON.stringify(files.map(f=>f.path));
    if(signature===next) return;
    if(signature===undefined) {groups[0].details.open=true; groups[1].details.open=revealSupporting || !files.some(f=>f.primary);}
    signature=next; all=files;
    search.hidden=files.length<=5;
    if(search.hidden) search.value='';
    paint();
  };
}
