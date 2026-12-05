import { createBotAvatar, setBotAppearances, setDefaultAvatarScheme } from './bot-avatar/index.js';
import { avatarState, planFraction } from './avatar-activity.js';
const $ = (id) => document.getElementById(id);
const esc = (x) =>
  String(x ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
  );
const call = (op, args) => window.kbot.call(op, args);

const themeKey = 'kbot.theme';
const themeChoices = ['porcelain', 'paper', 'obsidian', 'system'];
const darkQuery = matchMedia('(prefers-color-scheme: dark)');
let themePreference = 'porcelain';
try {
  const savedTheme = localStorage.getItem(themeKey);
  if (themeChoices.includes(savedTheme)) themePreference = savedTheme;
} catch {}
function applyTheme() {
  const resolved = themePreference === 'system'
    ? (darkQuery.matches ? 'obsidian' : 'porcelain')
    : themePreference;
  document.documentElement.dataset.theme = resolved;
  setDefaultAvatarScheme(resolved === 'obsidian' ? 'dark' : 'light');
}
function getTheme() { return themePreference; }
function setTheme(value) {
  themePreference = themeChoices.includes(value) ? value : 'porcelain';
  try { localStorage.setItem(themeKey, themePreference); } catch {}
  applyTheme();
}
darkQuery.addEventListener('change', () => { if (themePreference === 'system') applyTheme(); });
applyTheme();

let state, selected='kbot', noticeTimer;
const drafts=new Map();
function setSnapshot(value) {
  state=value;
  setBotAppearances([...value.bots,...value.archived].map(b=>({
    id:b.id, avatar:{shape:b.avatarShape,color:b.avatarColor}
  })));
}
function selectChat(id) {
  selected=id;
  recentChats=[id,...recentChats.filter(old=>old!==id)].slice(0,64);
  localStorage.setItem(recentKey,JSON.stringify(recentChats));
}
const narrow = matchMedia('(max-width: 960px)');
const motion = matchMedia('(prefers-reduced-motion: reduce)');
const recentKey = 'kbot.recentChats';
let recentChats = [];
try { const saved = JSON.parse(localStorage.getItem(recentKey)); if (Array.isArray(saved)) recentChats = saved.filter((id) => typeof id === 'string'); } catch {}
const modeLabels = {
  'ask-on-write': '写入时询问',
  'auto[llm]': '自动判断（LLM）',
  'full-access': '完全访问',
};
export function skillsOf(id) {
  const shared=state.globalSkills.filter(skill=>skill.source!=='project');
  return [...new Map([...shared,...(state.projectSkills[id]||[])].map(skill=>[skill.name,skill])).values()];
}
function notice(s) {
  const feedback=$('configFeedback');
  if($('profileDialog').open){feedback.textContent=s;feedback.hidden=false;}
  $('notice').hidden = false;
  $('notice').textContent = s;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => { $('notice').hidden=true;feedback.hidden=true; }, 5500);
}
function action(fn) {
  return async (...args) => {
    try {
      await fn(...args);
    } catch (e) {
      notice(e.message);
    }
  };
}
const byId = (id) => state.bots.find((b) => b.id === id) ?? state.archived.find((b) => b.id === id);
const current = () => state.chats.find((c) => c.id === selected) || (state.archivedChat?.id === selected ? state.archivedChat : undefined);
function botFace(id, size, {state: status = 'idle', animated = false, slot, progress} = {}) {
  const a = createBotAvatar({
    identity: id,
    size,
    form: 'solid',
    static: !animated,
    ...(id === 'kbot' ? { eyes: 'round' } : {}),
    state: status, progress,
  }, slot);
  a.dataset.bot = id;
  return a;
}
function currentAvatarState(id) {
  const bot = byId(id);
  if (bot?.waitingForApproval || state.pending.some((p) => p.bot === id)) return 'asking';
  const live = state.live.find((l) => l.bot === id);
  if (live) return avatarState(live.phase, live.label, live.steps, id, live.progress?.plan);
  const assisted = state.live.find((l) => l.helper === id);
  if (assisted) return avatarState(assisted.helperPhase, assisted.helperLabel, assisted.steps, id);
  if (state.waitingInput?.includes(id)) return 'asking';
  if (id===selected && state.longGoal?.status==='blocked') return 'blocked';
  if (id===selected && state.longGoal?.status==='waiting_team') return 'orbit';
  return bot?.busy ? 'working' : 'idle';
}
function activityAppearance(id, status=currentAvatarState(id)) {
  return {state:status,progress:status==='progress' ? planFraction(state.live.find(l=>l.bot===id)?.progress?.plan) : null};
}
function avatar(id, size, slot, status) {
  const a = botFace(id, size, {...activityAppearance(id,status), animated: true, slot});
  a.dataset.activityAvatar = '';
  return a;
}
function syncActivityAvatars(root = document) {
  for (const face of root.querySelectorAll('kbot-avatar[data-activity-avatar]')) {
    const appearance=activityAppearance(face.dataset.bot);
    if(appearance.state==='progress' || face.dataset.avatarState!==appearance.state)face.update(appearance);
  }
}
// Member centres and face sizes in the sidebar's 54 px portrait frame.
const portraitPoses = [
  [],
  [[27,27,45]],
  [[18,20,45],[35,34,45]],
  [[27,18,43],[16,34,42],[38,34,42]],
  [[16,18,38],[36,17,38],[17,35,39],[37,35,39]],
];
function chart(c, size, slot) {
  const icon = document.createElement('span');
  if (c.kind !== 'group') {
    icon.className = 'avatar';
    icon.append(avatar(c.members[0], size, slot));
    return icon;
  }
  icon.className = 'group-icon';
  icon.style.width = icon.style.height = size + 'px';
  icon.setAttribute('aria-hidden','true');
  const members = c.members.slice(0,4);
  if (!members.length) icon.textContent = '群';
  members.forEach((id,i) => {
    const [x,y,faceSize] = portraitPoses[members.length][i];
    const memberSize = Math.round(size * faceSize / 54);
    const face = slot ? avatar(id, memberSize, slot+'/'+id) : botFace(id, memberSize);
    face.style.left = (x / 54 * 100) + '%';
    face.style.top = (y / 54 * 100) + '%';
    icon.append(face);
  });
  return icon;
}
const option = (id, title, selected) =>
  '<option value="' +
  esc(id) +
  '"' +
  (selected === id ? ' selected' : '') +
  '>' +
  esc(title) +
  '</option>';
const field = (label, name, value = '', type = 'text') =>
  '<label>' +
  esc(label) +
  '<input name="' +
  name +
  '" type="' +
  type +
  '" value="' +
  esc(value) +
  '" autocomplete="off"></label>';
const select = (title, name, options) =>
  '<label>' + title + '<select name="' + name + '">' + options + '</select></label>';
const area = (title, name, value = '') =>
  '<label>' +
  title +
  '<textarea rows="4" name="' +
  name +
  '">' +
  esc(value) +
  '</textarea></label>';
function botEngine(b) {
  return state.engines.find(e => e.id === (b?.engine || 'kodax'));
}
function connectionReady(c) {
  if (!c) return false;
  if (typeof c.ready === 'boolean') return c.ready;
  return !!(c.maskedKey || (c.credentialSource === 'env' &&
    state.providers.find(p => p.id === c.builtin && p.engine === c.engine)?.environmentAvailable));
}
function botConnection(b) {
  const choices = state.connections.filter(c => c.engine === (b?.engine || 'kodax'));
  return choices.find(c => c.id === b?.connection) || choices.find(connectionReady) || choices[0];
}
function controls(p) {
  return {
    button(label, fn) {
      const b = document.createElement('button');
      b.textContent = label;
      b.onclick = action(fn);
      p.append(b);
      return b;
    },
    line(text) {
      const el = document.createElement('p');
      el.textContent = text;
      p.append(el);
    },
  };
}

export { $, esc, call, state, selected, setSnapshot, selectChat, recentChats, drafts, narrow, motion, modeLabels, avatarState, currentAvatarState, syncActivityAvatars, notice, action, byId, current, botFace, avatar, chart, option, field, select, area, botEngine, botConnection, connectionReady, controls, getTheme, setTheme };
