import {dutyTrigger} from './duty-schedule.mjs';

const pageSize=8;
const collator=new Intl.Collator('zh-CN',{numeric:true,sensitivity:'base'});
const compare=(a,b)=>collator.compare(a || '',b || '');
const ownerOrder=(a,b)=>compare(a.botName,b.botName) || compare(a.bot,b.bot);
const triggerLabels={schedule:'日历计划',timer:'固定间隔',once:'一次性',watch:'文件变化'};

function rank(duty){
  if(duty.category==='异常')return 2;
  if(duty.category==='暂停')return 3;
  if(duty.category==='已完成')return 4;
  return duty.due==null?1:0;
}
function byNext(a,b){
  return rank(a)-rank(b) || (rank(a)===0 && a.due-b.due) ||
    ownerOrder(a,b) || compare(a.goal,b.goal) || compare(a.id,b.id);
}

export function dutyDirectory({group,rows,hint},{element,botFace,renderRows},saved={}){
  const heading=group.querySelector('h2'), head=element('header'), toolbar=element('div');
  const total=element('span'), query=element('input'), filters=element('button','筛选');
  const fields=element('div'), reset=element('button','清除条件');
  const footer=element('footer'), range=element('span'), previous=element('button','上一页'), next=element('button','下一页');
  let duties=[],workingChats=new Set(),page=saved.page || 0;
  function select(name,choices){
    const control=element('select');
    control.setAttribute('aria-label',name);
    for(const [value,label] of choices)control.add(new Option(label,value));
    control.onchange=changed;
    return control;
  }
  const view=select('职责排序',[['owner','按 Bot 分组'],['time','按下次执行']]);
  const bot=select('负责 Bot',[['','全部 Bot']]);
  const category=select('职责状态',[['','全部状态'],['异常','待核对'],['启用','已启用'],['暂停','已暂停'],['已完成','已完成']]);
  const trigger=select('触发方式',[['','全部触发方式'],...Object.entries(triggerLabels)]);
  query.type='search';query.placeholder='搜索职责或 Bot';query.setAttribute('aria-label',query.placeholder);
  query.value=saved.query || '';view.value=saved.view || 'owner';
  category.value=saved.category || '';trigger.value=saved.trigger || '';
  query.oninput=changed;
  function changed(){page=0;draw();}
  reset.onclick=()=>{
    query.value=bot.value=category.value=trigger.value='';
    changed();query.focus();
  };
  function turnPage(delta){
    page+=delta;draw();
    rows.focus({preventScroll:true});group.scrollIntoView({block:'start'});
  }
  previous.onclick=()=>turnPage(-1);
  next.onclick=()=>turnPage(1);
  total.className='duty-total';
  head.append(heading,total,view);
  fields.id='team-duty-filters';fields.className='duty-filter-fields';fields.hidden=!saved.expanded;fields.append(bot,category,trigger);
  filters.setAttribute('aria-controls',fields.id);filters.setAttribute('aria-expanded',String(!fields.hidden));
  filters.onclick=()=>{fields.hidden=!fields.hidden;filters.setAttribute('aria-expanded',String(!fields.hidden));};
  toolbar.className='duty-toolbar';toolbar.append(query,filters,reset);
  group.prepend(head,toolbar,fields);
  range.setAttribute('role','status');
  footer.append(range,previous,next);group.append(footer);
  rows.className='duty-results';
  rows.tabIndex=-1;rows.setAttribute('role','group');rows.setAttribute('aria-label','职责列表');
  let lastOwners;
  function syncOwners(){
    const entries=[...new Map(duties.map(row=>[row.bot,row.botName])).entries()]
      .sort(([id,a],[other,b])=>compare(a,b) || compare(id,other));
    const signature=JSON.stringify(entries);
    if(signature===lastOwners)return;
    const selected=lastOwners===undefined?saved.bot:bot.value;
    lastOwners=signature;
    bot.replaceChildren(new Option('全部 Bot',''),...entries.map(([id,name])=>new Option(name || id,id)));
    if(entries.some(([id])=>id===selected)) bot.value=selected;
  }
  function draw(){
    const terms=query.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const filtered=duties.filter(d=>{
      if((bot.value && d.bot!==bot.value) || (category.value && d.category!==category.value))return false;
      if(trigger.value && !(d.triggers?.length?d.triggers:[d]).some(t=>t.kind===trigger.value))return false;
      if(!terms.length)return true;
      const text=[d.goal,d.botName,d.chatTitle,dutyTrigger(d)].join(' ').toLowerCase();
      return terms.every(term=>text.includes(term));
    });
    const grouped=view.value==='owner';
    rows.dataset.view=view.value;
    filtered.sort(grouped?(a,b)=>ownerOrder(a,b) || Number(b.category==='异常')-Number(a.category==='异常') || byNext(a,b):byNext);
    const pages=Math.ceil(filtered.length/pageSize);
    page=Math.max(0,Math.min(page,pages-1));
    const start=page*pageSize,visible=filtered.slice(start,start+pageSize);
    const groups=new Map();
    for(const d of visible){
      const key=grouped?d.bot:'';
      if(!groups.has(key))groups.set(key,[]);
      groups.get(key).push(d);
    }
    const existing=new Map([...rows.children].map(node=>[node.dataset.owner,node]));
    let index=0;
    for(const [key,items] of groups){
      let box=existing.get(key);
      existing.delete(key);
      if(!box){
        box=element('div');box.dataset.owner=key;
        if(grouped){
          const title=element('h3');
          title.append(botFace(key,24),element('span'));box.append(title);
        }
        box.append(element('div'));
      }
      if(grouped)box.firstChild.lastChild.textContent=items[0].botName || key;
      renderRows(box.lastChild,[['duty',items]],workingChats,grouped);
      if(rows.children[index]!==box)rows.insertBefore(box,rows.children[index] || null);
      index++;
    }
    for(const stale of existing.values())stale.remove();
    const filterCount=[bot.value,category.value,trigger.value].filter(Boolean).length;
    filters.textContent=filterCount?'筛选 · '+filterCount:'筛选';
    reset.hidden=!filterCount && !terms.length;
    total.textContent=reset.hidden?String(duties.length):filtered.length+' / '+duties.length;
    total.setAttribute('aria-label','匹配 '+filtered.length+' 项，共 '+duties.length+' 项职责');
    hint.hidden=filtered.length>0;
    hint.textContent='没有符合条件的职责。';
    group.hidden=!duties.length;
    footer.hidden=pages<=1;
    range.textContent=(start+1)+'–'+(start+visible.length)+' / '+filtered.length+' 项';
    previous.disabled=page===0;next.disabled=page+1>=pages;
  }
  return {selection:()=>({view:view.value,query:query.value,category:category.value,trigger:trigger.value,
    bot:bot.value,expanded:!fields.hidden,page}),update(items,working){
    duties=items;workingChats=working;
    syncOwners();draw();
  }};
}
