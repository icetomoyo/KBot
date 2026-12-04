import {createBotAvatar} from './bot-avatar/index.js';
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
  let filter='',query='',pose='idle';
  body.innerHTML='<div class="studio-stage"><div class="stage-face"></div><div><strong></strong><small aria-live="polite"></small></div></div>'+
    '<div class="studio-tools"><div class="segments" aria-label="预览状态"></div><button type="button" data-random>🎲 避重随机</button></div>'+
    '<section class="config-card"><h3>配色</h3><div class="spectrum"></div></section>'+
    '<section class="config-card"><h3>造型</h3><input type="search" aria-label="搜索造型" placeholder="搜索中文或英文造型名"><div class="shape-filters segments"></div><div class="shape-grid"></div></section>'+
    '<button type="button" data-back>返回资料与外观</button>';
  const stage=portrait(bot.id,look,78);
  body.querySelector('.stage-face').append(stage);
  const button=(parent,label,fn)=>{const b=document.createElement('button');b.type='button';b.textContent=label;b.onclick=fn;parent.append(b);return b;};
  for(const [key,label] of [['idle','待机'],['thinking','思考'],['working','工作中']]){
    const b=button(body.querySelector('.studio-tools .segments'),label,()=>{pose=key;sync();});b.dataset.pose=key;
  }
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
  function sync(){
    stage.update({shape:look.avatarShape,color:look.avatarColor,state:pose});
    body.querySelector('.studio-stage strong').textContent=shapes[look.avatarShape]+' · '+colors[look.avatarColor];
    const similar=others.filter(b=>b.avatarShape===look.avatarShape || b.avatarColor===look.avatarColor);
    body.querySelector('.studio-stage small').textContent=similar.length?'与 '+similar.map(b=>b.name).join('、')+' 使用了相同造型或配色':'';
    for(const el of body.querySelectorAll('button[data-pose],button[data-color],button[data-shape],button[data-group]')){
      const d=el.dataset;el.setAttribute('aria-pressed',String(d.pose===pose || d.color===look.avatarColor || d.shape===look.avatarShape || d.group===filter));
      const thumb=d.shape && el.querySelector('kbot-avatar');
      if(thumb && thumb.dataset.avatarColor!==look.avatarColor)thumb.update({color:look.avatarColor});
    }
  }
  function update(patch){Object.assign(look,patch);change(patch);sync();}
  body.querySelector('[data-random]').onclick=()=>update(randomLook(bot,team));
  body.querySelector('[data-back]').onclick=back;
  body.querySelector('input').oninput=e=>{query=e.target.value.trim().toLowerCase();grid();};
  grid();
}
