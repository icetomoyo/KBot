import {avatarCatalog, createBotAvatar} from './bot-avatar/index.js';
import {attentionReactions} from './avatar-activity.js';

export function requestedAct(text) {
  const request=text.trim();
  if (/^(?:请)?表演一下[！!。]?$/.test(request)) return 'showcase';
  if(request==='看看头像背面') return 'turntable';
  const name=/^\/表演\s+(\S+)$/.exec(request)?.[1];
  if(name==='待机')return 'idle';
  if(name==='工作中')return 'working';
  return avatarCatalog.states.find(key=>key===name || avatarCatalog.stateLabels[key]===name) ?? null;
}

function shuffledActs() {
  const acts = [...avatarCatalog.states];
  for (let i = acts.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [acts[i], acts[j]] = [acts[j], acts[i]];
  }
  return acts;
}

export function avatarTheatre(trigger, panel, idleFace, react) {
  const stage = panel.querySelector('.theatre-stage');
  const play = panel.querySelector('[data-play]');
  const next = panel.querySelector('[data-next]');
  const reels = new Map();
  let bot, reel, actor, timer, lastReaction = -Infinity, reaction = 0;

  function pause() {
    clearInterval(timer);
    timer = undefined;
    panel.querySelector('p').setAttribute('aria-live','polite');
    play.textContent = '连播';
    play.setAttribute('aria-pressed', 'false');
  }
  function show() {
    const key = reel.acts[reel.index];
    actor.update({state:key});
    panel.querySelector('[data-act]').textContent = avatarCatalog.stateLabels[key];
    panel.querySelector('[data-position]').textContent = (reel.index + 1) + ' / ' + reel.acts.length;
    const last = reel.index === reel.acts.length - 1;
    next.textContent = last ? '再来一轮' : '下一招';
    if (last) pause();
  }
  function advance() {
    if (reel.index + 1 === reel.acts.length) {
      reel.acts = shuffledActs();
      reel.index = 0;
    } else reel.index++;
    show();
  }
  next.onclick = advance;
  play.onclick = () => {
    if (timer) { pause(); return; }
    if (reel.index === reel.acts.length - 1) advance();
    timer = setInterval(advance, 3000);
    panel.querySelector('p').setAttribute('aria-live','off');
    play.textContent = '暂停';
    play.setAttribute('aria-pressed', 'true');
  };
  panel.addEventListener('beforetoggle', event => {
    if (event.newState === 'closed') {
      pause();
      actor?.dispose();
      actor = null;
      return;
    }
    if (!bot) { event.preventDefault(); return; }
    if (!reels.has(bot.id)) reels.set(bot.id, {acts:shuffledActs(), index:0});
    reel = reels.get(bot.id);
    actor = createBotAvatar({identity:bot.id, form:'solid', eyes:bot.id === 'kbot' ? 'round' : undefined,
      size:104, state:reel.acts[reel.index]});
    stage.append(actor);
    pause();
    show();
  });
  function close() {
    if (panel.matches(':popover-open')) panel.hidePopover();
  }
  document.addEventListener('visibilitychange', () => { if (document.hidden) close(); });
  function acknowledge() {
    const face = idleFace();
    if (!face || panel.matches(':popover-open') || performance.now() - lastReaction < 8000) return;
    lastReaction = performance.now();
    react(attentionReactions[reaction++ % attentionReactions.length]);
  }
  trigger.addEventListener('pointerenter', acknowledge);
  trigger.addEventListener('focus', acknowledge);
  return {
    close,
    perform(key){
      if(!bot)return;
      const acts=shuffledActs();
      const index=acts.indexOf(key);
      if(index<0)return;
      [acts[0],acts[index]]=[acts[index],acts[0]];
      reel={acts,index:0};reels.set(bot.id,reel);
      if(panel.matches(':popover-open')){pause();show();}else panel.showPopover();
    },
    setBot(value) {
      if (bot?.id !== value?.id) { close(); lastReaction = -Infinity; }
      bot = value;
      trigger.hidden = !bot;
      if (!bot) return;
      trigger.title = bot.name + '的头像小剧场';
      trigger.setAttribute('aria-label', '打开' + trigger.title);
      panel.querySelector('#theatreTitle').textContent = trigger.title;
    },
  };
}
