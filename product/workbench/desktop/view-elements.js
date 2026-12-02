import { createBotAvatar, setDefaultAvatarScheme } from './bot-avatar/index.js';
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
const avatars=[], drafts=new Map();
function setSnapshot(value) {state=value;}
function selectChat(id) {
  selected=id;
  recentChats=[id,...recentChats.filter(old=>old!==id)].slice(0,64);
  localStorage.setItem(recentKey,JSON.stringify(recentChats));
}
function disposeFaces(inPanel) {
  for(let i=avatars.length-1;i>=0;i--) {
    if($('panel').contains(avatars[i])!==inPanel) continue;
    avatars[i].dispose();avatars.splice(i,1);
  }
}
const narrow = matchMedia('(max-width: 960px)');
const motion = matchMedia('(prefers-reduced-motion: reduce)');
const recentKey = 'kbot.recentChats';
let recentChats = [];
try { const saved = JSON.parse(localStorage.getItem(recentKey)); if (Array.isArray(saved)) recentChats = saved.filter((id) => typeof id === 'string'); } catch {}
function avatarState(phase, label = '') {
  if (phase === 'waiting') return 'asking';
  if (phase === 'streaming') return 'streaming';
  if (phase === 'thinking' || phase === 'connecting') return 'thinking';
  if (phase === 'delegating') return 'listening';
  if (label.startsWith('读取')) return 'reading';
  if (label.startsWith('搜索')) return 'searching';
  if (label.startsWith('运行')) return 'running';
  return 'working';
}
const modeLabels = {
  'ask-on-write': '写入时询问',
  'auto[llm]': '自动判断（LLM）',
  'full-access': '完全访问',
};
function notice(s) {
  $('notice').hidden = false;
  $('notice').textContent = s;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => ($('notice').hidden = true), 5500);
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
function botFace(id, size, status = 'idle', still = true) {
  const a = createBotAvatar({
    identity: id,
    size,
    form: 'solid',
    static: motion.matches || still,
    ...(id === 'kbot' ? { shape: 'cube', color: 'sky', eyes: 'round' } : {}),
    state: status,
  });
  a.dataset.bot = id;
  return a;
}
function avatar(id, size = 32, status, historical = false) {
  const busy = state.live.find((l) => l.bot === id);
  const a = botFace(id, size, status || (state.pending.some((p) => p.bot === id) ? 'waiting'
    : busy ? avatarState(busy.phase, busy.label) : 'idle'), historical);
  if (historical) a.dataset.historical = 'true';
  avatars.push(a);
  return a;
}
// Member centres and face sizes in the sidebar's 54 px portrait frame.
const portraitPoses = [
  [],
  [[27,27,45]],
  [[18,20,45],[35,34,45]],
  [[27,18,43],[16,34,42],[38,34,42]],
  [[16,18,38],[36,17,38],[17,35,39],[37,35,39]],
];
function chart(c, size) {
  const icon = document.createElement('span');
  if (c.kind !== 'group') {
    icon.className = 'avatar';
    icon.append(avatar(c.members[0], size));
    return icon;
  }
  icon.className = 'group-icon';
  icon.style.width = icon.style.height = size + 'px';
  icon.setAttribute('aria-hidden','true');
  const members = c.members.slice(0,4);
  if (!members.length) icon.textContent = '群';
  members.forEach((id,i) => {
    const [x,y,faceSize] = portraitPoses[members.length][i];
    const face = botFace(id, Math.round(size * faceSize / 54));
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
function botConnection(b) {
  const choices = state.connections.filter(c => c.engine === (b?.engine || 'kodax'));
  return choices.find(c => c.id === b?.connection) || choices[0];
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

export { $, esc, call, state, selected, setSnapshot, selectChat, recentChats, avatars, drafts, narrow, motion, modeLabels, avatarState, notice, action, byId, current, botFace, avatar, chart, disposeFaces, option, field, select, area, botEngine, botConnection, controls, getTheme, setTheme };
