import { softwareSettings } from './software-settings.js';
import { composer } from './composer.js';
import { findTeam, resultLabel } from './team-search.mjs';
import { $, esc, call, state, selected, setSnapshot, selectChat, recentChats, drafts, narrow, notice, action, byId, current, avatar, chart, botFace, disposeFaces, option, field, select, botEngine, botConnection, controls } from "./view-elements.js";

import {teamForms} from './team-forms.js';
import {profilePanel} from './profile-panel.js';
import {conversationView} from './conversation.js';
let serial=0,timer,sendingChat,collapsed=false;
const forms=teamForms({refresh,switchChat,hideComposer:()=>editor.hide()});
const {botEditor,groupEditor,directoryBots,providerOptions,bindBotModelFields,openDirectory,confirmAction,drawIntegrations}=forms;
const drawer=profilePanel({forms,refresh,clearComposer:()=>editor.set(),openSettings:()=>settings.open()});
const {panel,drawPanel,drawerFocus}=drawer;
async function refresh() {
  const token = ++serial;
  const v = await call('snapshot', selected);
  if (token !== serial) return;
  setSnapshot(v);
  if (!current() && selected !== 'kbot') {
    switchChat('kbot');
    return;
  }
  render();
}
const schedule = () => {
  clearTimeout(timer);
  timer = setTimeout(() => refresh().catch((e) => notice(e.message)), 35);
};
function switchChat(id) {
  if (settings.isOpen()) settings.close();
  if (id !== selected) panel('');
  drafts.set(selected, editor.parts());
  selectChat(id);
  editor.set(drafts.get(id));
  refresh().catch((e) => notice(e.message));
}
function render() {
  const c = current();
  if (!c) return;
  disposeFaces(false);
  const primary = $('primaryBot');
  primary.replaceChildren(avatar('kbot', 126));
  const mainName = document.createElement('strong');
  mainName.textContent = byId('kbot').name;
  const desc = document.createElement('small');
  desc.textContent = '常驻主 Bot' + (state.waitingChats.includes('kbot') ? ' · 等你确认' : '');
  primary.append(mainName, desc);
  primary.classList.toggle('current', selected === 'kbot');
  $('restore').hidden = !state.archived.length;
  $('profile').textContent = c.kind === 'group' ? '群聊资料与设置' : 'Bot 资料与设置';
  for (const id of ['people', 'groups', 'head']) $(id).replaceChildren();
  const sidebar = new Set();
  for (const [kind, all] of [['direct', 'allPeople'], ['group', 'allGroups']]) {
    const chats = state.chats.filter((g) => g.kind === kind && g.id !== 'kbot');
    $(all).textContent = '全部 ' + (kind === 'direct' ? chats.length + 1 : chats.length);
    const ranks = new Map(recentChats.map((id,i) => [id,i]));
    chats.sort((a,b) => (ranks.get(a.id) ?? Infinity) - (ranks.get(b.id) ?? Infinity));
    for (const g of chats.slice(0, 5)) sidebar.add(g);
    for (const g of chats) if (g.id === selected || state.waitingChats.includes(g.id) || state.busyChats.includes(g.id)) sidebar.add(g);
  }
  for (const g of sidebar) {
    const btn = document.createElement('button');
    btn.className = 'chat' + (g.id === selected ? ' current' : '');
    btn.append(chart(g, 30));
    const label = document.createElement('span');
    label.textContent = g.title + (state.waitingChats.includes(g.id) ? ' · 等你确认' : '');
    if (g.kind === 'direct' && state.bots.some((b) => b.id !== g.id && b.name === g.title)) {
      label.replaceChildren(resultLabel(label.textContent, byId(g.id).role || '同事 · ' + g.id.slice(-6)));
    }
    btn.append(label);
    if (state.busyChats.includes(g.id) && !state.waitingChats.includes(g.id))
      btn.classList.add('chat-busy');
    btn.onclick = () => switchChat(g.id);
    $(g.kind === 'group' ? 'groups' : 'people').append(btn);
  }
  $('head').append(chart(c, 36));
  const heading = document.createElement('div');
  heading.innerHTML =
    '<div class="title">' +
    esc(c.title) +
    '</div><span class="context">' +
    (c.kind === 'group' ? '群聊' : '私聊') +
    '</span>';
  $('head').append(heading);
  if (c.kind === 'group')
    for (const id of c.members) {
      const member = document.createElement('button');
      member.className = 'member';
      member.title = byId(id).name + ' · Bot 资料与设置';
      member.setAttribute('aria-label', member.title);
      member.append(avatar(id, 28));
      member.onclick = () => panel('profile', id);
      $('head').append(member);
    }
  const same = $('speaker').dataset.chat === selected,
    speaker = $('speaker').value;
  $('speaker').dataset.chat = selected;
  $('speaker').hidden = c.kind !== 'group';
  $('speaker').innerHTML =
    (c.kind === 'group' ? '<option value="">自动选择发言人</option>' : '') +
    c.members
      .map((id) => '<option value="' + esc(id) + '">' + esc(byId(id)?.name) + '</option>')
      .join('');
  if (same && c.members.includes(speaker)) $('speaker').value = speaker;
  updateModelChip();
  $('input').dataset.placeholder =
    (c.kind === 'group' ? '发到' + c.title : '给' + c.title + '发消息') + '，@ 同事 · $ 文件、目录或 MCP · / 技能';
  $('modelChip').hidden = c.kind === 'group' && !$('speaker').value;
  renderChat(c);
  if (drawer.mode && !settings.isOpen() && !$('botForm')) drawPanel();
  settings.refreshExtensions();
}
window.kbot.on((e) => {
  if (e.type === 'open_chat') {
    switchChat(e.chat);
    return;
  }
  if (e.type === 'changed') {
    schedule();
    return;
  }
  if (e.type === 'host_error') {
    notice(e.label);
    return;
  }
  liveEvent(e);
});
const send = action(async () => {
  const parts = editor.parts();
  if (!parts.some((p) => typeof p !== 'string' || p.trim()) || $('send').disabled || editor.pending)
    return;
  const chat = selected;
  if (sendingChat === chat) return;
  sendingChat = chat;
  $('send').disabled = true;
  if (!$('delta')) {
    const owner = current().kind === 'direct' ? current().members[0] : $('speaker').value || parts.find((p) => p.kind === 'bot')?.value;
    const block = document.createElement('div');
    block.id = 'delta';
    block.className = 'message stream';
    streamContents(block, owner, '', 'connecting');
    $('thread').append(block);
    showActivity('正在发送', 'connecting', Date.now());
    block.scrollIntoView({ block: 'nearest' });
  }
  try {
    const payload = parts.every((p) => typeof p === 'string')
      ? { text: parts.join('').trim() }
      : { parts };
    await call('submit', { chat, actor: $('speaker').value || undefined, ...payload });
    if (selected === chat && JSON.stringify(editor.parts()) === JSON.stringify(parts)) editor.set();
    if (selected === chat || JSON.stringify(drafts.get(chat)) === JSON.stringify(parts))
      drafts.delete(chat);
  } finally {
    sendingChat = null;
    schedule();
  }
});
$('send').onclick = send;
for (const surface of [$('thread'), $('deliveryBody')]) surface.addEventListener(
  'click',
  action(async (event) => {
    const link = event.target.closest('.message-body a[href]');
    if (link) {
      event.preventDefault();
      if (event.isTrusted) await call('openWebLink', link.href);
      return;
    }
    const button = event.target.closest('.copy-code');
    if (!button) return;
    await navigator.clipboard.writeText(button.nextElementSibling.textContent);
    notice('代码已复制');
  })
);
$('input').onkeydown = (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
    e.preventDefault();
    send();
  }
};
$('stop').onclick = action(() => call('stop', selected));
let preparing = false,
  hintTimer,
  hintVersion = 0;
function checkImageInput() {
  clearTimeout(hintTimer);
  const version = ++hintVersion,
    hint = $('imageHint');
  if (!$('input').querySelector('.ref-image')) {
    hint.hidden = true;
    return;
  }
  hintTimer = setTimeout(async () => {
    const parts = editor.parts();
    const address = parts
      .filter((p) => typeof p === 'string')
      .join(' ');
    let issue;
    try {
      const mentions = parts.filter((p) => p.kind === 'bot').map((p) => p.value);
      issue = await call('imageInputIssue', { chat: selected, actor: $('speaker').value, address, mentions });
    } catch (e) {
      issue = e.message;
    }
    if (version === hintVersion) {
      hint.textContent = issue;
      hint.hidden = !issue;
    }
  }, 80);
}
const editor = composer({
  input: $('input'),
  menu: $('attachMenu'),
  call,
  chat: () => selected,
  keepDraft: (id, items) => {
    if (state.chats.some((c) => c.id === id)) drafts.set(id, [...(drafts.get(id) || []), ...items]);
  },
  skills: () => Object.keys(state.integrations.skills || {}),
  servers: () => Object.keys(state.integrations.servers || {}),
  colleagues: (q) => findTeam(directoryBots().filter((b) => current()?.kind === 'group' ? current().members.includes(b.id) : b.id !== current()?.members[0]), q, recentChats),
  memberRow: (b) => [botFace(b.id, 29), resultLabel('@' + b.name, b.role)],
  group: () => current()?.kind === 'group',
  manageMembers: (q, resume) => groupEditor(current(), q, resume),
  recentFiles: () => [...new Set([
    ...state.messageParts.slice().reverse().flatMap((m) => m.layout.filter((p) => ['file', 'folder'].includes(p.kind)).map((p) => p.value)),
    ...state.files.slice().reverse(),
  ])],
  actor: () => {
    if ($('speaker').value) return $('speaker').value;
    const mentioned = editor.parts().filter((p) => p.kind === 'bot');
    return mentioned.length === 1 && current()?.kind === 'group' ? mentioned[0].value : undefined;
  },
  manage: () => settings.open('extensions'),
  notice,
  inspect: (ref) => openImage(ref.label, ref.data),
  changed: () => {
    checkImageInput();
    const busy = !!editor.pending;
    if (busy !== preparing) {
      preparing = busy;
      if (busy) $('send').disabled = true;
      schedule();
    }
  },
});

const {renderChat, liveEvent, showActivity, streamContents, openImage}=conversationView({
  editor,panel,openSettings:(...args)=>settings.open(...args),schedule,checkImageInput
});
function updateModelChip() {
  const c = current(),
    id = c.kind === 'group' ? $('speaker').value : c.id;
  const model = botConnection(byId(id));
  const modelName = byId(id)?.model || model?.model || (botEngine(byId(id))?.capabilities.providerManaged === false && botEngine(byId(id)).name);
  $('modelChip').textContent = !id
    ? '按成员模型'
    : modelName
      ? 'Bot 模型 · ' + modelName
      : '设置 Bot 模型';
  $('modelChip').title = !id
    ? '查看群成员与各自的模型'
    : '打开「' + byId(id).name + '」的资料，设置这位 Bot 使用的模型';
}
const settings = softwareSettings({
  $,
  state: () => state,
  esc,
  option,
  select,
  field,
  call,
  refresh,
  action,
  notice,
  confirmAction,
  integrations: (p) => {
    const { button, line } = controls(p);
    drawIntegrations(button, line);
  },
  onClose: () => {
    $('sidebar').hidden = collapsed;
    document.querySelector('aside').hidden = !drawer.mode;
    drawerFocus();
    const picker = $('botForm')?.elements.connection;
    if (picker) {
      const before = picker.value;
      const selectedModel = $('botForm').elements.model.value;
      picker.innerHTML = providerOptions(before, $('botForm').elements.engine?.value || 'kodax');
      bindBotModelFields($('botForm'), selectedModel);
    }
  },
});
$('primaryBot').onclick = () => switchChat('kbot');
$('settings').onclick = $('services').onclick = () => settings.open();
$('add').onclick = () => botEditor();
$('addGroup').onclick = () => groupEditor();
$('restore').onclick = () => panel('restore');
$('profile').onclick = () => panel('profile');
$('dismiss').onclick = () => panel('');
$('speaker').onchange = render;
$('modelChip').onclick = () => {
  const id = current().kind === 'group' ? $('speaker').value : current().id;
  panel('profile', id);
  $('botForm')?.elements.connection.focus();
};
$('collapse').onclick = $('expand').onclick = () => {
  collapsed = !collapsed;
  $('sidebar').hidden = collapsed;
  $('expand').hidden = !collapsed;
  $(collapsed ? 'expand' : 'collapse').focus();
};
document.addEventListener('keydown', (e) => {
  if ($('directory').open) return;
  if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'k' && state && !document.querySelector('dialog[open]')) {
    e.preventDefault(); openDirectory(); return;
  }
  const aside = document.querySelector('aside');
  if (
    e.key === 'Tab' &&
    narrow.matches &&
    !aside.hidden &&
    !$('modal').open &&
    !$('delivery').open
  ) {
    const stops = [...aside.querySelectorAll('button,input,select,textarea,summary')].filter(
      (x) => !x.disabled && x.getClientRects().length
    );
    if (e.shiftKey && document.activeElement === stops[0]) {
      e.preventDefault();
      stops.at(-1)?.focus();
    } else if (!e.shiftKey && document.activeElement === stops.at(-1)) {
      e.preventDefault();
      stops[0]?.focus();
    }
  }
  if (e.key !== 'Escape' || $('modal').open || $('delivery').open) return;
  if (settings.isOpen()) settings.close();
  else if (drawer.mode) panel('');
});
$('background').onclick = action(() => call('hide'));
$('quitApp').onclick = action(() => call('quit'));
refresh().catch((e) => notice(e.message));
