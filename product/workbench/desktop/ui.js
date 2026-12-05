import {renderDutyBanner} from './duty-recovery.js';
import {workReactions} from './work-reactions.js';
import {avatarPresence} from './avatar-presence.js';
import {avatarTheatre,requestedAct} from './avatar-theatre.js';
import {goalPanel} from './goal-panel.js';
import {privateConversation} from './private-conversation.js';
import {chatFiles} from './chat-files.mjs';
import { softwareSettings } from './software-settings.js';
import { composer } from './composer.js';
import { renderQueue } from './message-queue.js';
import { findTeam, resultLabel } from './team-search.mjs';
import { $, esc, call, state, selected, setSnapshot, selectChat, recentChats, drafts, narrow, motion, notice, action, byId, current, avatar, currentAvatarState, syncActivityAvatars, chart, botFace, option, field, select, botEngine, botConnection, controls, getTheme, setTheme, skillsOf } from "./view-elements.js";

import {teamForms} from './team-forms.js';
import {profilePanel} from './profile-panel.js';
import {conversationView} from './conversation.js';
import {contextControls} from './chat-context.js';
import {teamCenter} from './team-center.js';
let serial=0,timer,collapsed=false;
const sending = new Set();
let locate;
function idleChatFace() {
  if (selected !== $('speaker').dataset.chat || $('workspace').hidden || state?.busyChats.includes(selected)) return;
  return $('avatarInteract').querySelector('kbot-avatar[data-avatar-state="idle"]');
}
const reactions=workReactions();
reactions.switchTo(selected);
let renderedChat;
const lifecycle=new Map();
function showLifecycle(){
  for(const [id,e] of lifecycle){
    lifecycle.delete(id);
    const bot=byId(e.bot);
    if(!bot || document.hidden)continue;
    const [pose,label]={created:['spawning','已加入团队'],archived:['powering-down','已归档'],restored:['waking','已恢复']}[e.action];
    notice(bot.name+' · '+label);
    $('notice').prepend(botFace(bot.id,28,{state:pose,animated:true}));
    const row=document.getElementById('chat-'+bot.id)?.querySelector('kbot-avatar[data-avatar-state="idle"]');
    row?.setExpression(pose);
  }
}
function showWorkReaction(bot,pose,seq){
  if(document.hidden || $('workspace').hidden || motion.matches)return;
  if(pose==='notifying'){
    const requester=[...$('decisions').querySelectorAll('kbot-avatar')].find(el=>el.dataset.bot===bot);
    requester?.setExpression(pose);return;
  }
  const row=seq && $('thread').querySelector('[data-seq="'+seq+'"] small kbot-avatar');
  if(row?.dataset.bot===bot)row.setExpression(pose);
  const face=[...$('head').querySelectorAll('kbot-avatar')].find(el=>el.dataset.bot===bot);
  if(face && (['alerting','notifying'].includes(pose) || ['idle','asking'].includes(face.dataset.avatarState))) {
    if(face===idleChatFace())presence.react(pose);else face.setExpression(pose);
  }
}
const presence=avatarPresence();
function bindPresence(){
  const covered=document.hidden || document.querySelector('dialog[open], :popover-open') || motion.matches;
  presence.bind(covered ? null : idleChatFace());
}
document.addEventListener('visibilitychange',bindPresence);
document.addEventListener('toggle',bindPresence,true);
new MutationObserver(bindPresence).observe(document.body,{subtree:true,attributes:true,attributeFilter:['open','hidden']});
const theatre = avatarTheatre($('avatarInteract'), $('avatarTheatre'), idleChatFace, state=>{bindPresence();presence.attention(state);});
motion.addEventListener('change',bindPresence);
const forms=teamForms({refresh,switchChat,recommendCapabilities,hideComposer:()=>editor.hide(),
  openMessage:(chat,seq)=>{locate=seq?{chat,seq,until:0}:null;switchChat(chat);},
  previewFile:(chat,path)=>showDelivery(chat,path,()=>$('directory').open)});
const {botEditor,groupEditor,directoryBots,providerOptions,bindBotModelFields,openDirectory,confirmAction,drawIntegrations}=forms;
const goalUI=goalPanel({refresh});
const privateChat=privateConversation({refresh});
let currentFiles=[];
const drawer=profilePanel({forms,refresh,listFiles:()=>currentFiles,previewFile:(chat,path)=>showDelivery(chat,path),clearComposer:()=>editor.set(),openSettings:(page)=>settings.open(page),recommendCapabilities});
const {panel,drawPanel,drawerFocus}=drawer;
const center=teamCenter({switchChat,hideInspector:()=>{theatre.close();panel('');},refresh,editDuty:row=>forms.dutyEditor(row.bot,row),
  previewFile:(chat,path)=>showDelivery(chat,path,()=>center.visible())});
async function refresh() {
  const token = ++serial;
  const v = await call('snapshot', {chat:selected,actor:$('speaker').dataset.chat===selected ? $('speaker').value : undefined});
  if (token !== serial) return;
  const previous=renderedChat===selected ? state : null;
  setSnapshot(v);
  if (!current() && selected !== 'kbot') {
    switchChat('kbot');
    return;
  }
  render();
  renderedChat=selected;
  reactions.render(v,previous,showWorkReaction);
  showLifecycle();
}
const schedule = () => {
  clearTimeout(timer);
  timer = setTimeout(() => refresh().catch((e) => notice(e.message)), 35);
};
function switchChat(id) {
  if (id !== selected) {presence.bind(null);theatre.close();renderedChat=null;reactions.switchTo(id);}
  if(locate && locate.chat!==id) locate=null;
  center.close();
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
  const primary = $('primaryBot');
  const face = primary.querySelector('kbot-avatar');
  const status = currentAvatarState('kbot');
  if (!face) primary.prepend(avatar('kbot', 136, 'primary', status));
  else syncActivityAvatars(primary);
  const mainBot = byId('kbot');
  primary.querySelector('strong').textContent = mainBot.name;
  primary.querySelector('small').textContent = mainBot.currentActivity
    ? '常驻主 Bot · ' + mainBot.currentActivity : '常驻主 Bot';
  primary.classList.toggle('current', selected === 'kbot');
  $('restore').hidden = !state.archived.length;
  currentFiles=chatFiles(state.files,state.replyLinks);
  $('chatFiles').hidden=!currentFiles.length;
  $('chatFiles').textContent='文件 · '+currentFiles.length;
  $('profile').textContent = c.kind === 'group' ? '群聊资料与设置' : 'Bot 资料与设置';
  $('archivedChatHint').hidden=!c.archived;
  $('composer').hidden=$('profile').hidden=$('contextGauge').hidden=document.querySelector('.keyhint').hidden=!!c.archived;
  const sidebarFocus = document.activeElement?.closest('.chat-row button')?.id;
  for (const id of ['pinnedChats', 'recentList']) $(id).replaceChildren();
  for (const g of state.chats) {
    if (g.id === 'kbot') continue;
    const row = document.createElement('div');
    row.className = 'chat-row';
    const btn = document.createElement('button');
    btn.id = 'chat-' + g.id;
    btn.setAttribute('aria-current', String(g.id === selected));
    btn.className = 'chat' + (g.id === selected ? ' current' : '');
    btn.append(chart(g, 54, 'sidebar/'+g.id));
    const label = document.createElement('span');
    const colleague=g.kind==='direct' && byId(g.id);
    const waiting=state.waitingChats.includes(g.id) || colleague?.waitingForApproval;
    label.textContent = g.title + (waiting ? ' · 等你确认' : colleague?.busy ? ' · 工作中' : '');
    if(colleague?.lastActiveAt) btn.title='最近活跃 '+new Date(colleague.lastActiveAt).toLocaleString();
    if (g.kind === 'direct' && state.bots.some((b) => b.id !== g.id && b.name === g.title)) {
      label.replaceChildren(resultLabel(label.textContent, byId(g.id).role || '同事 · ' + g.id.slice(-6)));
    }
    btn.append(label);
    if ((state.busyChats.includes(g.id) || colleague?.busy) && !waiting)
      btn.classList.add('chat-busy');
    btn.onclick = () => switchChat(g.id);
    const pin = document.createElement('button');
    pin.id = 'pin-' + g.id;
    pin.className = 'pin-chat icon-btn-sm';
    pin.title = (g.pinned ? '取消置顶' : '置顶') + '「' + g.title + '」';
    pin.setAttribute('aria-label', pin.title);
    pin.setAttribute('aria-pressed', String(g.pinned));
    pin.innerHTML = '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="m15 3 6 6-3 1-4 4-1 4-7-7 4-1 4-4zM9 15l-6 6"/></svg>';
    pin.onclick = action(async () => {
      await call('setChatPinned', {id:g.id, pinned:!g.pinned});
      await refresh();
    });
    row.append(btn,pin);
    $(g.pinned ? 'pinnedChats' : 'recentList').append(row);
  }
  $('pinnedSection').hidden = !$('pinnedChats').childElementCount;
  $('recentHeading').hidden = $('pinnedSection').hidden || !$('recentList').childElementCount;
  if (sidebarFocus) $(sidebarFocus)?.focus({preventScroll:true});
  center.badges(state.overviewBadge);
  if (center.visible()) { center.schedule({files:true}); return; }
  const trigger = $('avatarInteract');
  theatre.setBot(c.kind === 'direct' && !c.archived ? byId(c.members[0]) : null);
  while ($('head').lastElementChild !== trigger) $('head').lastElementChild.remove();
  trigger.replaceChildren();
  (trigger.hidden ? $('head') : trigger).append(chart(c, 42, 'heading'));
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
      member.append(avatar(id, 28, 'heading-member/'+id));
      member.onclick = () => panel('profile', id);
      $('head').append(member);
    }
  const same = $('speaker').dataset.chat === selected,
    speaker = $('speaker').value;
  if (!same && $('speaker').dataset.chat && c.kind === 'direct' && !c.archived) {
    trigger.querySelector('kbot-avatar[data-avatar-state="idle"]')?.setExpression('greeting');
  }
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
  renderContext();
  renderChat(c);
  privateChat.render(c);goalUI.render(c);
  if (locate?.chat===c.id) {
    const hit=locate, seq=Number(hit.seq);
    const row=$('thread').querySelector('[data-seq="'+seq+'"],[data-note-seq="'+seq+'"]');
    if(row && (!hit.until || Date.now()<hit.until)) {
      for(let ancestor=row.parentElement;ancestor && ancestor!==$('thread');ancestor=ancestor.parentElement)
        if(ancestor.tagName==='DETAILS') ancestor.open=true;
      row.classList.add('search-target');
      if(!hit.until) {
        hit.until=Date.now()+2200;
        row.tabIndex=-1;row.focus({preventScroll:true});row.scrollIntoView({block:'center'});
        setTimeout(()=>{
          if(locate===hit) {locate=null;$('thread').querySelector('.search-target')?.classList.remove('search-target');}
        },2200);
      }
    } else {if(!row && !hit.until) notice('这条消息已不在原会话中。');locate=null;}
  }
  renderDutyBanner($('dutyReviewBanner'),state.duties,state.busyChats,refresh);
  updateSendActions();
  renderQueue($('messageQueue'),state.queue || [],state.busyChats.includes(c.id),call,action,c.id);
  if (drawer.mode && !settings.isOpen() && !$('botForm')) drawPanel();
  else if ($('botForm')) syncActivityAvatars($('panel'));
  settings.refreshExtensions();
  bindPresence();
}
window.kbot.on((e) => {
  if(e.type==='bot_lifecycle'){lifecycle.set(e.id,e);return;}
  if(e.type==='work_outcome'){
    reactions.record(e);
    if(e.chat===selected){++serial;schedule();} // Ignore snapshots requested before this commit.
    return;
  }
  if(e.type?.startsWith('side_')) {privateChat.event(e);return;}
  if (e.type === 'open_team') {
    action(center.open)();
    return;
  }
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
  if (center.visible()) {
    if (e.type==='activity' || e.type==='plan_update') center.schedule();
    return;
  }
  liveEvent(e);
  bindPresence();
});
const send = action(async () => {
  if ($('workspace').hidden || current()?.archived) return;
  const parts = editor.parts();
  if (!parts.some((p) => typeof p !== 'string' || p.trim()) || $('send').disabled || editor.pending)
    return;
  const chat = selected;
  if (sending.has(chat) || $('speaker').dataset.chat !== chat) return;
  const act=current().kind==='direct' && parts.every(p=>typeof p==='string') && requestedAct(parts.join(''));
  if(act){theatre.perform(act);editor.set();drafts.delete(chat);return;}
  sending.add(chat);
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
    await call('submit', { chat, afterTurn: state.live.find(l => l.chat === chat)?.turnId, actor: $('speaker').value || undefined, ...payload });
    if (selected === chat && JSON.stringify(editor.parts()) === JSON.stringify(parts)) editor.set();
    if (selected === chat || JSON.stringify(drafts.get(chat)) === JSON.stringify(parts))
      drafts.delete(chat);
  } finally {
    sending.delete(chat);
    schedule();
  }
});
$('send').onclick = send;
for (const surface of [$('thread'), $('deliveryBody')]) surface.addEventListener(
  'click',
  action(async (event) => {
    const link = event.target.closest('.message-body a[href], .research-sources a[href]');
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
  if (e.target.closest('button')) return;
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
    e.preventDefault();
    send();
  }
};
$('stop').onclick = action(async () => {
  const chat = selected;
  const turnId = $('stop').dataset.turn;
  if (!turnId) return;
  $('stop').disabled = true;
  try {
    await call('stop',{chat,turnId});
    if (selected === chat && [document.body,$('stop')].includes(document.activeElement)) $('input').focus();
  } finally { schedule(); }
});
function updateSendActions() {
  if (!state) return;
  const live = state.live.find(l=>l.chat === selected);
  const queued = !!live && !live.stopping;
  const hasInput = !!$('input').textContent.trim() || !!$('input').querySelector('[contenteditable="false"]');
  const send = $('send'), stop = $('stop');
  send.hidden = !!live?.stopping || (queued && !hasInput);
  if (queued) send.textContent = '排队发送';
  else if (!send.querySelector('svg')) send.innerHTML = '<svg class="ico ico-send" viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12 7-7 7 7"/><path d="M12 19V5"/></svg>';
  send.dataset.queued = String(queued);
  send.title = queued ? '将这条消息加入本对话的待发送队列' : '发送';
  send.setAttribute('aria-label',queued ? '排队发送' : '发送');
  if (sending.has(selected) || editor.pending || live?.stopping) send.disabled = true;
  stop.hidden = !live; stop.dataset.turn = live?.turnId || '';
  stop.disabled = !!live?.stopping;
  stop.textContent = live?.stopping ? '正在停止…' : '■ 停止本轮';
  const hint = document.querySelector('.keyhint');
  hint.dataset.sendHint = (live?.stopping ? '正在停止，草稿会保留' : queued && state.queue?.[0]?.paused
    ? 'Enter 加入已暂停队列' : queued ? 'Enter 排队发送' : 'Enter 发送') + ' · Shift + Enter 换行';
  if ($('attachMenu').hidden) hint.textContent = hint.dataset.sendHint;
}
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
async function recommendCapabilities(bot){
  settings.close();panel('');switchChat('kbot');await refresh();
  const audience=bot?'同事「'+bot.name+'」（ID '+bot.id+'）':'整个团队';
  const text='请调用 team_roster(includeCapabilities: true)，结合'+audience+'的职责和现有能力，推荐适合启用或停用的 MCP 服务和技能。列出每位同事的变更，再用 manage_bot 提交方案供我确认。';
  const parts=editor.parts();
  editor.set([...parts,...(parts.length?['\n\n']:[]),text]);$('input').focus();
}
function composerOwner() {
  return current()?.kind==='direct' ? selected : $('speaker').value || editor.parts().find(p=>p.kind==='bot')?.value;
}
const editor = composer({
  input: $('input'),
  onTyping: composing => {bindPresence();presence.input(composing);},
  onDrag: inside => {bindPresence();presence.drag(inside);},
  onAttachment: () => {bindPresence();presence.received();},
  menu: $('attachMenu'),
  call,
  chat: () => selected,
  keepDraft: (id, items) => {
    if (state.chats.some((c) => c.id === id)) drafts.set(id, [...(drafts.get(id) || []), ...items]);
  },
  skills: () => {
    const owner=composerOwner();
    const catalog=skillsOf(owner);
    return catalog.filter(s=>!s.disableModelInvocation && state.enabledSkills[owner]?.includes(s.name));
  },
  servers: () => state.enabledMcp?.[composerOwner()] || [],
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
    updateSendActions();
    checkImageInput();
    const busy = !!editor.pending;
    if (busy !== preparing) {
      preparing = busy;
      if (busy) $('send').disabled = true;
      schedule();
    }
  },
});

const renderContext=contextControls({editor,refresh});
const {renderChat, liveEvent, showActivity, streamContents, openImage,showDelivery}=conversationView({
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
  integrations: drawIntegrations,
  onOpen: () => center.close(),
  onClose: () => {
    $('sidebar').hidden = collapsed;
    drawer.resume();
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
$('teamDeliverables').onclick=()=>openDirectory('files');
$('restoreCurrentBot').onclick=action(async()=>{await call('restoreBot',selected);await refresh();});
const themeSelect = $('themeSelect');
if (themeSelect) {
  themeSelect.value = getTheme();
  themeSelect.onchange = () => setTheme(themeSelect.value);
}
$('settings').onclick = $('services').onclick = () => settings.open();
$('add').onclick = () => botEditor();
$('addGroup').onclick = () => groupEditor();
$('restore').onclick = () => {center.close();panel('restore');};
$('chatFiles').onclick=()=>panel(drawer.mode==='files'?'':'files');
$('profile').onclick = () => panel('profile');
$('dismiss').onclick = () => panel('');
$('speaker').onchange = () => {render(); refresh().catch(e=>notice(e.message));};
$('modelChip').onclick = () => {
  const id = current().kind === 'group' ? $('speaker').value : current().id;
  panel('model', id);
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
  if (e.key !== 'Escape' || $('modal').open || $('delivery').open || $('imageViewer').open) return;
  if (settings.isOpen()) settings.close();
  else if (drawer.mode) {e.preventDefault();panel('');}
});
$('background').onclick = action(() => call('hide'));
$('quitApp').onclick = action(() => call('quit'));
refresh().catch((e) => notice(e.message));
