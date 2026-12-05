import {avatarCatalog,createBotAvatar} from './bot-avatar/index.js';
import {avatarStateUsage} from './avatar-activity.js';
import {newAppearance,shapes,colors} from './bot-avatar/appearance.js';
import {SHAPES,GROUPS} from './bot-avatar/botui/themes/solids/geometry.js';
import {BIRTH_COLORS,COLORS} from './bot-avatar/botui/themes/solids/avatar.js';

export function portrait(id,look,size,state='idle',still=false){
  return createBotAvatar({identity:id,form:'solid',shape:look.avatarShape,color:look.avatarColor,
    size,state,static:still,playing:!still,followPointer:!still});
}
export function randomLook(bot,team){
  return newAppearance(crypto.randomUUID(),{},team.filter(b=>b.id!==bot.id));
}
export function avatarStudio(body,bot,look,team,change,back){
  const others=team.filter(b=>b.id!==bot.id);
  const commonStates={idle:'待机',thinking:'思考',working:'工作中'};
  let filter='',query='';
  body.innerHTML='<div class="studio-stage"><div class="stage-face"></div><div><strong></strong><small data-state-note aria-live="polite"></small><small data-team-look></small></div></div>'+
    '<div class="studio-tools"><div class="segments" aria-label="常用状态"></div><label class="studio-states">全部动效 <select aria-label="预览全部动效"></select></label><button type="button" data-random>🎲 避重随机</button></div>'+
    '<section class="config-card"><h3>配色</h3><div class="spectrum"></div></section>'+
    '<section class="config-card"><h3>造型</h3><input type="search" aria-label="搜索造型" placeholder="搜索中文或英文造型名"><div class="shape-filters segments"></div><div class="shape-grid"></div></section>'+
    '<button type="button" data-back>返回资料与外观</button>';
  const stage=portrait(bot.id,look,78);
  body.querySelector('.stage-face').append(stage);
  let grab;
  stage.addEventListener('pointerdown',e=>{if(e.isPrimary && e.button===0)grab={id:e.pointerId,x:e.clientX,y:e.clientY};});
  stage.addEventListener('pointermove',e=>{
    if(grab?.id!==e.pointerId || grab.moved || Math.hypot(e.clientX-grab.x,e.clientY-grab.y)<5)return;
    grab.moved=true;stage.setExpression('dragging',{duration:Infinity});
  });
  function release(e){if(grab?.id===e.pointerId){if(grab.moved)stage.clearExpression();grab=null;}}
  for(const event of ['pointerup','pointercancel','lostpointercapture'])stage.addEventListener(event,release);
  const states=body.querySelector('.studio-states select');
  for(const group of avatarCatalog.stateGroups){
    const options=document.createElement('optgroup');
    options.label=group.zh;
    for(const key of group.states) options.append(new Option(commonStates[key] ?? avatarCatalog.stateLabels[key],key));
    states.append(options);
  }
  states.onchange=()=>preview(states.value);
  const button=(parent,label,fn)=>{const b=document.createElement('button');b.type='button';b.textContent=label;b.onclick=fn;parent.append(b);return b;};
  for(const [key,label] of Object.entries(commonStates)){
    const b=button(body.querySelector('.studio-tools .segments'),label,()=>preview(key));b.dataset.pose=key;
  }
  button(body.querySelector('.studio-tools'),'转台看造型',()=>preview('turntable'));
  for(const row of [BIRTH_COLORS,Object.keys(colors).filter(c=>!BIRTH_COLORS.includes(c))]){
    const line=document.createElement('div');line.className='swatch-row';body.querySelector('.spectrum').append(line);
    for(const color of row){
      const b=button(line,'',()=>update({avatarColor:color}));b.dataset.color=color;b.title=colors[color];b.setAttribute('aria-label',colors[color]);
      const {base=.66,chroma=.15,hue}=COLORS[color];b.style.setProperty('--swatch','oklch('+base+' '+chroma+' '+hue+')');
    }
  }
  for(const [key,label] of [['','全部'],...Object.entries(GROUPS)]){
    const n=SHAPES.filter(s=>!key || s.group===key).length;
    const b=button(body.querySelector('.shape-filters'),label+' ('+n+')',()=>{filter=key;grid();});b.dataset.group=key;
  }
  function grid(){
    const el=body.querySelector('.shape-grid');el.replaceChildren();
    for(const {name,zh,group} of SHAPES){
      if(filter && group!==filter || !(zh+name).toLowerCase().includes(query)) continue;
      const b=button(el,zh,()=>update({avatarShape:name}));b.dataset.shape=name;b.setAttribute('aria-label',zh+' '+name);
      b.prepend(portrait(bot.id,{...look,avatarShape:name},36,'idle',true));
      const peers=others.filter(p=>p.avatarShape===name);
      b.title=[zh+' · '+name,...peers.map(p=>p.name+' 已使用')].join('\n');
      if(peers.length)b.dataset.used='true';
    }
    if(!el.children.length)el.textContent='没有匹配的造型';
    sync();
  }
  function preview(key){
    states.value=key;
    stage.update({state:key});
    body.querySelector('[data-state-note]').textContent=states.selectedOptions[0].text+' · '+
      avatarStateUsage(key);
    for(const b of body.querySelectorAll('[data-pose]')) b.setAttribute('aria-pressed',String(b.dataset.pose===key));
  }
  function sync(){
    stage.update({shape:look.avatarShape,color:look.avatarColor});
    body.querySelector('.studio-stage strong').textContent=shapes[look.avatarShape]+' · '+colors[look.avatarColor];
    const similar=others.filter(b=>b.avatarShape===look.avatarShape || b.avatarColor===look.avatarColor);
    body.querySelector('[data-team-look]').textContent=similar.length?'与 '+similar.map(b=>b.name).join('、')+' 使用了相同造型或配色':'';
    for(const el of body.querySelectorAll('button[data-color],button[data-shape],button[data-group]')){
      const d=el.dataset;el.setAttribute('aria-pressed',String(d.color===look.avatarColor || d.shape===look.avatarShape || d.group===filter));
      const thumb=d.shape && el.querySelector('kbot-avatar');
      if(thumb && thumb.dataset.avatarColor!==look.avatarColor)thumb.update({color:look.avatarColor});
    }
  }
  function update(patch){Object.assign(look,patch);change(patch);sync();}
  body.querySelector('[data-random]').onclick=()=>update(randomLook(bot,team));
  body.querySelector('[data-back]').onclick=back;
  body.querySelector('input').oninput=e=>{query=e.target.value.trim().toLowerCase();grid();};
  preview('idle');
  grid();
}
