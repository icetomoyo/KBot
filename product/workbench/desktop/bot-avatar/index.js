// KBot lifecycle and identity adapter for BotUI's two official themes.
import {invalidateAvatarLayout} from './botui/core/core.js';
import {createAvatar as createMatrixAvatar,matrixShapes,matrixShapeForId} from './botui/themes/matrix/index.js';
import {createAvatar,identityFrom,resolveState,SHAPES,COLORS,STATES,STATE_GROUPS,ALIASES,GESTURES,EXPRESSIONS,EYE_STYLES}
  from './botui/themes/solids/index.js';

const forms=Object.freeze(['solid','matrix']);
const frozen=list=>Object.freeze([...list]);
const colors=frozen(Object.keys(COLORS));
export const avatarCatalog=Object.freeze({forms,
  states:frozen(Object.keys(STATES)),
  // Groups in BotUI's order, each with its Chinese label and states.
  stateGroups:Object.freeze(Object.entries(STATE_GROUPS).map(([key,zh])=>Object.freeze({key,zh,
    states:frozen(Object.keys(STATES).filter(name=>STATES[name].group===key))}))),
  stateLabels:Object.freeze(Object.fromEntries(Object.entries(STATES).map(([name,{zh}])=>[name,zh]))),
  aliases:Object.freeze({...ALIASES}),
  gestures:frozen(Object.keys(GESTURES)),
  gestureLabels:Object.freeze(Object.fromEntries(Object.entries(GESTURES).map(([name,{zh}])=>[name,zh]))),
  expressions:frozen(Object.keys(EXPRESSIONS)),
  eyes:frozen(Object.keys(EYE_STYLES)),
  shapes:Object.freeze({solid:frozen(SHAPES.map(shape=>shape.name)),matrix:matrixShapes}),
  colors:Object.freeze({solid:colors,matrix:colors}),
  // What a Bot ID can be born with; the four neutrals are only used when named.
  birthColors:frozen(colors.slice(0,12))});
let defaultForm='solid';
let defaultScheme='light';
const schemes=Object.freeze(['light','dark']);
const mounted=new Set();
// A synchronous renderer may replace a row while keeping the same portrait.
// Only offer a detached element for reuse until the current render finishes.
const detachedPortraits=new Map();
let appearances=new Map();

export function observeAvatarLayout(...containers){
  const observer=new window.MutationObserver(records=>{
    invalidateAvatarLayout();
    // The visibility change is known before IntersectionObserver delivers its next sample.
    for(const container of new Set(records.map(record=>record.target))){
      if(container.hidden)continue;
      for(const element of container.querySelectorAll('.botui-avatar'))element.botAvatar?.syncPointer();
    }
  });
  for(const container of containers)observer.observe(container,{attributes:true,attributeFilter:['hidden']});
  return observer;
}

// One identity is rendered in chat headers, rosters, messages and group portraits.
export function setBotAppearances(bots){
  const next=new Map(bots.filter(bot=>bot.avatar).map(bot=>[bot.id,bot.avatar]));
  const before=appearances;
  appearances=next;
  for(const refresh of mounted)refresh(before,next);
}

// Bots that do not name a form follow this default; mounted ones switch at once.
export function setDefaultAvatarForm(form){
  if(!forms.includes(form))throw new TypeError('Unknown avatar form: '+form);
  defaultForm=form;for(const refresh of [...mounted])refresh();
}
export function setDefaultAvatarScheme(scheme){
  if(!schemes.includes(scheme))throw new TypeError('Unknown avatar scheme: '+scheme);
  if(defaultScheme===scheme)return;
  defaultScheme=scheme;for(const refresh of [...mounted])refresh(undefined,undefined,true);
}
// A Bot keeps its BotUI colour and eyes in both forms. Unknown names fall back to the Bot's own.
export function avatarIdentity({identity,form,shape,color,eyes}){
  if(typeof identity!=='string'||!identity.length)throw new TypeError('Avatar identity is required');
  const resolved=forms.includes(form)?form:defaultForm,born=identityFrom(identity);
  const appearance=appearances.get(identity);
  shape??=appearance?.shape;
  color??=appearance?.color;
  return {identity,form:resolved,
    shape:avatarCatalog.shapes[resolved].includes(shape)?shape:resolved==='solid'?born.shape:matrixShapeForId(identity),
    color:colors.includes(color)?color:born.color,
    eyes:EYE_STYLES[eyes]?eyes:born.eyes};
}
// Accepts BotUI's state names and its aliases (waiting, failed, done, ...).
function stateOf(name){
  const state=resolveState(name);
  if(!state)throw new TypeError('Unknown avatar state: '+name);
  return state;
}
function options(value){
  const resolved={...value,...avatarIdentity(value),state:stateOf(value.state??'idle'),size:value.size??36,maxFrameRate:value.maxFrameRate??30,
    progress:value.progress??null,emphasized:!!value.emphasized};
  if(!Number.isFinite(resolved.size)||resolved.size<1||resolved.size>512)throw new RangeError('Avatar size must be 1–512');
  if(!Number.isFinite(resolved.maxFrameRate)||resolved.maxFrameRate<1||resolved.maxFrameRate>60)throw new RangeError('Avatar frame rate must be 1–60');
  if(resolved.progress!==null&&!(resolved.progress>=0&&resolved.progress<=1))throw new RangeError('Avatar progress must be 0–1 or null');
  return resolved;
}
const themeOptions=c=>({shape:c.shape,color:c.color,eyes:c.eyes,size:c.size,static:!!c.static,playing:c.playing!==false,
  maxFrameRate:c.maxFrameRate,track:c.followPointer!==false,progress:c.progress,emphasized:c.emphasized});
// This is the sole replaceable visual component. No product store or runtime imports.
function register(){
  if(customElements.get('kbot-avatar'))return;
  customElements.define('kbot-avatar',class extends HTMLElement{
    #input;#config;#bot;#media;#destroyed=false;
    #gaze=null;#look=null;#expression=null;#timer;#slot;#snapOnConnect=false;
    // Only an avatar that names no form follows the default.
    #refresh=(before,after,schemeChanged)=>{
      if(schemeChanged){this.#bot?.update({scheme:defaultScheme});return;}
      if(before){
        const a=before.get(this.#input.identity),b=after.get(this.#input.identity);
        if(a?.shape===b?.shape&&a?.color===b?.color)return;
      }else if(forms.includes(this.#input.form))return;
      this.update({});
    };
    initialize(config,slot){this.#slot=slot;this.#input={...config};this.#config=options(this.#input);this.classList.add('kbot-bot-mark');this.setAttribute('aria-hidden','true');this.#layout();}
    #layout(){
      const c=this.#config,size=c.size+'px';
      Object.assign(this.style,{display:'inline-block',width:size,height:size,lineHeight:'0',flexShrink:'0'});
      Object.assign(this.dataset,{avatarIdentity:c.identity,avatarForm:c.form,avatarShape:c.shape,avatarColor:c.color,avatarEyes:c.eyes,avatarState:c.state});
    }
    get #still(){return !!this.#config.static||!!this.#media?.matches;}
    #attach(){
      this.#detach();
      const c=this.#config;
      const create=c.form==='matrix'?createMatrixAvatar:createAvatar;
      this.#bot=create({identity:c.identity,state:this.#expression??c.state,scheme:defaultScheme,...themeOptions(c)});
      if(this.#look)this.#bot.look(this.#look);
      if(this.#gaze)this.#bot.gaze(this.#gaze);
      this.replaceChildren(this.#bot.el);
      if(this.isConnected)this.#bot.syncPointer();
      else this.#snapOnConnect=true;
    }
    #detach(){this.#bot?.dispose();this.#bot=undefined;}
    #show(state){this.#bot?.setState(state);}
    #live(){return this.#bot&&!this.#still;}
    connectedCallback(){
      if(this.#destroyed||!this.#config)return;
      if(detachedPortraits.get(this.#slot)===this)detachedPortraits.delete(this.#slot);
      if(this.#bot){
        if(this.#snapOnConnect)this.#bot.syncPointer();
        this.#snapOnConnect=false;
        return;
      }
      this.#media=matchMedia('(prefers-reduced-motion: reduce)');
      mounted.add(this.#refresh);this.#attach();
    }
    disconnectedCallback(){
      if(this.#slot && !this.#destroyed){
        detachedPortraits.set(this.#slot,this);
        queueMicrotask(()=>{
          if(detachedPortraits.get(this.#slot)===this)detachedPortraits.delete(this.#slot);
          if(!this.isConnected)this.#release();
        });
      }else this.#release();
    }
    #release(){
      this.#detach();mounted.delete(this.#refresh);clearTimeout(this.#timer);this.#expression=null;
      this.#media=undefined;
    }
    /** Change any of: form, shape, color, eyes, size, state, progress, emphasized, static, playing, maxFrameRate, followPointer. */
    update(patch){
      if(this.#destroyed)throw new Error('Avatar is disposed');
      if(patch.identity!==undefined&&patch.identity!==this.#config.identity)throw new Error('Avatar identity is immutable');
      const before=this.#config,input={...this.#input,...patch},next=options(input);
      this.#input=input;this.#config=next;this.#layout();
      if(!this.#bot)return this;
      if(before.state!==next.state){clearTimeout(this.#timer);this.#expression=null;}
      if(before.form!==next.form){this.#attach();return this;}
      const previous=themeOptions(before),changed={};
      for(const [key,value] of Object.entries(themeOptions(next))){
        if(previous[key]!==value)changed[key]=value;
      }
      if(Object.keys(changed).length){
        if(before.state!==next.state)changed.state=next.state;
        this.#bot.update(changed);
      }else if(before.state!==next.state)this.#show(next.state);
      // A synchronous list redraw can update the same portrait between removal and insertion.
      if(!this.isConnected&&before.static&&!next.static)this.#snapOnConnect=true;
      return this;
    }
    // With no action it picks a reaction itself. 'spin' takes {turns}; any gesture name plays that gesture.
    poke(action,parameters){
      if(!this.#live())return this;
      this.#bot.poke(action,parameters);
      return this;
    }
    /** One of avatarCatalog.gestures: nod, shake, wave, jump, dance, ... */
    play(gesture){
      if(!GESTURES[gesture])throw new TypeError('Unknown avatar gesture: '+gesture);
      if(this.#live())this.#bot.play(gesture);
      return this;
    }
    /** One of avatarCatalog.expressions on the eyes, over whatever the state shows. */
    express(expression,{duration=1500}={}){
      if(!EXPRESSIONS[expression])throw new TypeError('Unknown avatar expression: '+expression);
      if(this.#live())this.#bot.express(expression,duration);
      return this;
    }
    /** A small acknowledging bob, e.g. on each keystroke. */
    nudge(){if(this.#live())this.#bot.nudge();return this;}
    blink(){if(this.#live())this.#bot.blink();return this;}
    // A fixed direction, x and y in -1..1; pass nothing to follow the pointer again.
    look(direction){this.#look=direction?{x:Math.max(-1,Math.min(1,direction.x??0)),y:Math.max(-1,Math.min(1,direction.y??0))}:null;this.#bot?.look(this.#look);return this;}
    // A viewport point to watch instead of the pointer; pass nothing to release.
    gaze(point){this.#gaze=point?{x:point.x,y:point.y}:null;this.#bot?.gaze(this.#gaze);return this;}
    // Act out another state for a moment without changing the reported state.
    setExpression(state,parameters){
      const shown=stateOf(state);
      if(!this.#live())return this;
      clearTimeout(this.#timer);this.#expression=shown;this.#show(shown);
      const duration=parameters?.duration??1200;
      if(Number.isFinite(duration))this.#timer=setTimeout(()=>this.clearExpression(),duration);
      return this;
    }
    clearExpression(){clearTimeout(this.#timer);this.#expression=null;this.#show(this.#config.state);}
    restart(){if(this.isConnected&&this.#config)this.#attach();}
    dispose(){
      if(this.#destroyed)return;
      this.#destroyed=true;
      if(detachedPortraits.get(this.#slot)===this)detachedPortraits.delete(this.#slot);
      this.remove();
      if(this.#bot)this.#release();
    }
  });
}
export function createBotAvatar(config,slot){
  register();
  const previous=detachedPortraits.get(slot);
  if(previous && previous.dataset.avatarIdentity===config.identity){
    detachedPortraits.delete(slot);
    return previous.update(config);
  }
  const element=document.createElement('kbot-avatar');
  element.initialize(config,slot);
  return element;
}
