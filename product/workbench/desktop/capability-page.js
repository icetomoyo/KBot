import {esc,call,action,notice,skillsOf} from './view-elements.js';
const sources={shared:'本机共享',workbench:'工作台安装',legacy:'工作台安装',project:'项目级',user:'本机共享'};
export function capabilityPage(body,bot,state,refresh,recommend,globalSettings,filters){
  const services=Object.entries(state.integrations.servers || {}).map(([name,config])=>({name,config}));
  const skills=skillsOf(bot.id);
  const lists={mcp:services,skill:skills};
  const enabled={mcp:new Set(state.enabledMcp[bot.id]),skill:new Set(state.enabledSkills[bot.id])};
  let {kind='all',source='',query=''}=filters;
  body.innerHTML='<div class="cap-command"><input type="search" aria-label="搜索能力" placeholder="搜索服务、技能或描述"><button data-recommend>✨ 按职责推荐</button></div>'+
    '<div class="config-tools"><div class="segments" data-filters></div><button data-global>管理全局资源 ↗</button></div><div data-list></div><p role="status" class="config-status"></p>';
  const add=(parent,label,fn)=>{const btn=document.createElement('button');btn.type='button';btn.textContent=label;btn.onclick=action(fn);parent.append(btn);return btn;};
  const status=message=>{body.querySelector('[role=status]').textContent=message;notice(message);};
  function render(){
    const container=body.querySelector('[data-list]');container.replaceChildren();
    for(const [key,title] of [['mcp','MCP 服务'],['skill','技能']]){
      if(kind!=='all' && kind!==key)continue;
      const items=lists[key],active=enabled[key],section=document.createElement('section');
      section.className='config-card';container.append(section);
      const header=document.createElement('header');section.append(header);
      const h=document.createElement('h3');h.textContent=title+' · 已启用 '+items.filter(i=>active.has(i.name)).length+'/'+items.length;header.append(h);
      async function set(names,one){
        if(one)await call(key==='mcp'?'setMcpEnabled':'setSkillEnabled',{botId:bot.id,name:one,enabled:names.includes(one)});
        else await call('setBotCapabilities',{botId:bot.id,kind:key,enabledNames:names});
        enabled[key]=new Set(names);render();
        if(one)body.querySelector('[role=switch][aria-label="'+CSS.escape(one)+'"]')?.focus({preventScroll:true});
        status('已更新 '+bot.name+' 的'+title);await refresh();
      }
      if(items.length){
        add(header,'全部启用',()=>set(items.map(x=>x.name))).disabled=items.every(i=>active.has(i.name));
        add(header,'全部停用',()=>set([])).disabled=!active.size;
      }
      if(!items.length){add(section,'前往软件设置添加'+title,globalSettings);continue;}
      if(key==='mcp' && !active.size){
        const note=document.createElement('p');note.textContent='已停用全部 MCP，对话时将省略 MCP 工具定义以节省 Token';section.append(note);
      }
      if(key==='skill'){
        const filters=document.createElement('div');filters.className='segments';section.append(filters);
        for(const label of ['','本机共享','工作台安装','项目级']){
          const b=add(filters,label||'全部',()=>{filters.source=source=label;render();});b.setAttribute('aria-pressed',String(source===label));
        }
      }
      const shown=items.filter(i=>(key!=='skill'||!source||sources[i.source]===source) &&
        [i.name,i.description,i.config?.command,i.config?.url].some(v=>v?.toLowerCase().includes(query)));
      for(const item of shown){
        const row=document.createElement('article');row.className='ability-row';
        const copy=document.createElement('div');row.append(copy);section.append(row);
        const badge=item.config ? ({http:'HTTP',sse:'SSE','streamable-http':'Streamable HTTP'}[item.config.type] || (item.config.url?'HTTP':'stdio')) : (sources[item.source] || item.source);
        copy.innerHTML='<strong>'+esc(item.name)+'</strong> <small class="source-badge" data-source="'+esc(item.source || 'mcp')+'">'+esc(badge)+'</small>';
        const desc=document.createElement('p');desc.textContent=item.description || item.config?.command || item.config?.url || '';desc.title=desc.textContent;copy.append(desc);
        if(item.config){
          const details=document.createElement('details');details.innerHTML='<summary>查看工具</summary>';copy.append(details);
          details.ontoggle=action(async()=>{if(!details.open||details.querySelector('p'))return;
            const p=document.createElement('p');p.textContent='读取中…';details.append(p);
            try{const {items}=await call('mcpTools',{server:item.name});
              p.textContent=items.flatMap(i=>i.error || i.tools?.map(t=>t.name+' · '+t.summary) || []).join('\n') || '尚无工具记录';
            }catch(e){p.textContent=e.message;}
          });
        }
        const on=active.has(item.name);
        const b=add(row,'',async()=>{b.disabled=true;try{await set(on?[...active].filter(n=>n!==item.name):[...active,item.name],item.name);}finally{b.disabled=false;}});
        b.className='config-switch';b.setAttribute('role','switch');b.setAttribute('aria-label',item.name);b.setAttribute('aria-checked',String(on));
      }
      if(!shown.length){const note=document.createElement('p');note.textContent='没有匹配的'+title;section.append(note);}
    }
  }
  for(const [key,label] of [['all','全部'],['mcp','MCP 服务'],['skill','技能']]){
    const b=add(body.querySelector('[data-filters]'),label,()=>{filters.kind=kind=key;for(const el of b.parentNode.children)el.setAttribute('aria-pressed',String(el===b));render();});
    b.setAttribute('aria-pressed',String(key===kind));
  }
  body.querySelector('[data-recommend]').onclick=action(()=>recommend(bot));
  body.querySelector('[data-global]').onclick=globalSettings;
  body.querySelector('input').value=filters.text||'';
  body.querySelector('input').oninput=e=>{filters.text=e.target.value;filters.query=query=filters.text.trim().toLowerCase();render();};
  render();
}
