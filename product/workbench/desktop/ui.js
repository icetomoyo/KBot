import { softwareSettings } from './software-settings.js';
import { createBotAvatar } from './bot-avatar/index.js';
import { createRichRenderer } from './markdown.mjs';
import { composer } from './composer.js';
import { directory, findTeam, resultLabel } from './team-search.mjs';
const $ = (id) => document.getElementById(id);
const renderMarkdown = createRichRenderer(window);
const esc = (x) =>
  String(x ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
  );
const call = (op, args) => window.kbot.call(op, args);
let state,
  selected = 'kbot',
  panelMode = '',
  serial = 0,
  timer,
  noticeTimer,
  avatars = [];
const drafts = new Map(),
  profileDrafts = new Map();
const narrow = matchMedia('(max-width: 960px)');
const motion = matchMedia('(prefers-reduced-motion: reduce)');
const expandedLogs = new Set();
const recentKey = 'kbot.recentChats';
let recentChats = [];
try { const saved = JSON.parse(localStorage.getItem(recentKey)); if (Array.isArray(saved)) recentChats = saved.filter((id) => typeof id === 'string'); } catch {}
let delivery, sendingChat;
function showActivity(label, phase = '', started, steps, helper, helperState = 'working') {
  const el = $('activity');
  if (!el) return;
  syncFace(el.firstChild, helper, 26, helperState, false);
  el.children[1].textContent = label;
  el.dataset.phase = phase;
  if (started) el.dataset.started = started;
  updateElapsed();
  if (steps) drawSteps(el.nextElementSibling, steps.slice(-3));
}
function updateElapsed() {
  const el = $('activity');
  if (el) el.lastChild.textContent = el.dataset.started && el.dataset.phase !== 'waiting'
    ? Math.max(0, Math.floor((Date.now() - Number(el.dataset.started)) / 1000)) + ' 秒' : '';
}
function showLiveActivity(live) {
  const approval = state.pending[0];
  const waiting = approval || live.phase === 'waiting';
  const actor = approval ? approval.bot : live.helper;
  const helper = actor !== live.bot ? actor : null;
  const label = waiting ? (helper ? (byId(helper)?.name || '同事') + ' 等你确认' : '等你确认') : live.label;
  showActivity(label, waiting ? 'waiting' : live.phase, live.started, live.steps, helper,
    waiting ? 'asking' : avatarState(live.helperPhase, live.helperLabel || ''));
}
setInterval(updateElapsed, 1000);
function syncFace(slot, id, size, status = 'idle', still = true) {
  const face = slot.firstElementChild;
  if (!id) { if (face) face.remove(); return; }
  if (face?.dataset.bot !== id) slot.replaceChildren(botFace(id, size, status, still));
  else if (face.dataset.avatarState !== status) face.update({ state: status });
}
function drawSteps(list, steps, faces = true) {
  steps.forEach((step, i) => {
    let item = list.children[i];
    if (!item) {
      item = document.createElement('li');
      item.append(document.createElement('span'), document.createElement('span'));
      list.append(item);
    }
    syncFace(item.firstChild, faces && step.actorId, 23);
    item.lastChild.textContent = step.actor + ' · ' + step.label + ' · ' + step.status + (step.approved ? '（已获允许）' : '');
  });
  while (list.children.length > steps.length) list.lastChild.remove();
}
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

let inspecting,
  collapsed = false,
  drawerOpener;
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
const current = () => state.chats.find((c) => c.id === selected);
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
function chart(c, size) {
  const icon = document.createElement('span');
  icon.className = c.kind === 'group' ? 'group-icon' : 'avatar';
  for (const id of c.members.slice(0, c.kind === 'group' ? 4 : 1))
    icon.append(avatar(id, c.kind === 'group' ? (c.members.length > 2 ? 20 : 24) : size));
  return icon;
}
async function refresh() {
  const token = ++serial;
  const v = await call('snapshot', selected);
  if (token !== serial) return;
  state = v;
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
  selected = id;
  recentChats = [id, ...recentChats.filter((old) => old !== id)].slice(0, 64);
  localStorage.setItem(recentKey, JSON.stringify(recentChats));
  editor.set(drafts.get(id));
  refresh().catch((e) => notice(e.message));
}
function render() {
  const c = current();
  if (!c) return;
  avatars = avatars.filter((a) => {
    if ($('panel').contains(a)) return true;
    a.dispose();
    return false;
  });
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
  const live = state.live.find((l) => l.chat === selected);
  const thread = $('thread'),
    bottom = thread.scrollHeight - thread.scrollTop - thread.clientHeight < 80;
  const d = $('decisions');
  if (thread.contains(d)) $('composer').before(d);
  const previousBodies = new Map();
  if (thread.dataset.chat === c.id) {
    for (const row of thread.querySelectorAll('.message[data-seq]'))
      previousBodies.set(row.dataset.seq, row.querySelector('.message-body'));
  }
  thread.dataset.chat = c.id;
  const layouts = new Map(state.messageParts.map((p) => [p.seq, p.layout]));
  thread.innerHTML = state.messages
    .map(
      (m) =>
        '<div class="message ' +
        (m.author === 'user' ? 'mine' : m.author === 'system' ? 'system' : '') +
        '"><small>' +
        esc(m.author === 'user' ? '你' : byId(m.author)?.name || '工作台') +
        '</small><div class="message-body"></div></div>'
    )
    .join('');
  thread.querySelectorAll('.message').forEach((el, i) => {
    const m = state.messages[i], id = m.author;
    el.dataset.seq = m.seq;
    const body = el.querySelector('.message-body'), previous = previousBodies.get(String(m.seq));
    if (previous?.messageSource === m.body && previous.messageStamp === m.stamp) body.replaceWith(previous);
    else {
      body.messageSource = m.body;
      body.messageStamp = m.stamp;
      const layout = layouts.get(m.seq);
      if (id === 'user' && layout?.some((p) => typeof p !== 'string')) {
        body.append(messageWithRefs(layout, (p, pos) => editor.chip(p, false, action(async (ref) => {
          if (ref.kind === 'image') openImage(ref.label, await call('messageImage', { chat: c.id, seq: m.seq, pos }));
          else notice(ref.value);
        }))));
      } else body.append(renderMarkdown(m.body));
    }
    if (byId(id)) el.querySelector('small').prepend(avatar(id, 30, 'idle', true));
    const stamp = new Date(state.messages[i].stamp),
      time = document.createElement('time');
    time.dateTime = stamp.toISOString();
    time.title = stamp.toLocaleString();
    time.textContent = stamp.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    el.querySelector('small').append(time);
    if (state.messages[i].author !== 'system') {
      const copy = document.createElement('button');
      copy.type = 'button';
      copy.className = 'copy-turn';
      copy.textContent = '复制';
      copy.setAttribute('aria-label', '复制这条消息');
      copy.onclick = action(async () => {
        await navigator.clipboard.writeText(state.messages[i].body);
        notice('已复制消息');
      });
      el.querySelector('small').append(copy);
    }
  });
  const receiver = byId($('speaker').value || c.members[0]);
  const service = botConnection(receiver);
  const usable = b => {
    if (botEngine(b)?.capabilities.providerManaged === false) return botEngine(b).status.available;
    const c = botConnection(b);
    return c && (c.maskedKey || (c.credentialSource === 'env' &&
      state.providers.find(p => p.id === c.builtin && p.engine === c.engine)?.environmentAvailable));
  };
  const ready = c.kind === 'group' && !$('speaker').value
    ? c.members.some(id => usable(byId(id))) : usable(receiver);
  if (!ready && c.members.length && !live) {
    const intro = document.createElement('div');
    intro.className = 'intro setup';
    intro.innerHTML =
      '<div><span class="smallmark" aria-hidden="true">⌘</span><h1>连接 ' +
      esc(byId('kbot').name) +
      ' 的第一个模型</h1><p>添加模型服务后，就可以与 Bot 对话、委托工作。</p><button class="primary">添加模型连接</button><small>软件设置　›　模型连接</small></div>';
    if (service) {
      intro.querySelector('h1').textContent = '配置 ' + service.name + ' 的密钥';
      intro.querySelector('p').textContent =
        (receiver?.name || c.title) + ' 已选择此供应商。添加或更新密钥后即可继续。';
      intro.querySelector('button').textContent = '配置供应商密钥';
    }
    if (botEngine(receiver)?.capabilities.providerManaged === false) {
      intro.querySelector('h1').textContent = botEngine(receiver).name + ' 未就绪';
      intro.querySelector('p').textContent = botEngine(receiver).status.detail;
      intro.querySelector('button').textContent = '查看 Bot 设置';
      intro.querySelector('button').onclick = () => panel('profile',receiver.id);
    } else intro.querySelector('button').onclick = () => settings.open('connections', true, service);
    thread.prepend(intro);
  } else if (!state.messages.length && !live) {
    const box = document.createElement('div');
    box.className = 'intro';
    if (c.kind === 'group') box.append(chart(c, 48));
    else if (c.members.length) box.append(avatar(c.members[0], 80));
    const h = document.createElement('h2');
    h.textContent = c.title;
    box.append(h);
    const p = document.createElement('p');
    p.textContent = !c.members.length
      ? '在右侧「资料」中添加群成员后即可发言。'
      : ready
        ? c.kind === 'group'
          ? '直接发起讨论，或 @ 一位同事接手。'
          : '当前使用 ' + (service ? service.name + ' / ' + (receiver.model || service.model) : botEngine(receiver).name)
        : '在「模型服务」中连接你的第一个模型。';
    box.append(p);
    if (c.kind === 'direct' && ready) {
      const link = document.createElement('button');
      link.className = 'text-link';
      link.textContent = '查看 Bot 资料';
      link.onclick = () => panel('profile', c.id);
      box.append(link);
    }
    thread.append(box);
  }
  if (live) {
    const block = document.createElement('div');
    block.id = 'delta';
    block.className = 'message stream';
    block.dataset.author = byId(live.bot)?.name || '';
    streamContents(block, live.bot, live.text, live.phase);
    thread.append(block);
  }
  const messages = new Map(
    [...thread.querySelectorAll('.message:not(.stream)')].map((el, i) => [
      state.messages[i]?.seq,
      el,
    ])
  );
  const helpers = new Map(state.delegations.map((d) => [d.id, d])),
    linkedFiles = new Set();
  const byReply = new Map();
  for (const link of state.replyLinks) {
    if (!byReply.has(link.seq)) byReply.set(link.seq, []);
    byReply.get(link.seq).push(link);
  }
  for (const [seq, links] of byReply) {
    const el = messages.get(seq);
    if (!el) continue;
    const work = links
      .filter((l) => l.kind === 'delegations')
      .map((l) => helpers.get(l.ref))
      .filter(Boolean);
    const recorded = links.find((l) => l.kind === 'activity');
    if (recorded || (c.kind === 'direct' && work.length)) {
      const details = document.createElement('details'),
        summary = document.createElement('summary');
      details.className = 'worklog';
      summary.textContent = '查看工作过程';
      if (c.kind === 'direct') for (const id of new Set(work.map((d) => d.helper))) {
        summary.append(' · ', botFace(id, 22), byId(id)?.name || '同事');
      }
      details.append(summary);
      const steps = recorded ? JSON.parse(recorded.ref) : [];
      const list = document.createElement('ol');
      list.className = 'reply-steps';
      if (steps.length) details.append(list);
      details.open = expandedLogs.has(seq);
      drawSteps(list, steps, details.open);
      details.ontoggle = () => {
        if (details.isConnected) {
          drawSteps(list, steps, details.open);
          if (details.open) expandedLogs.add(seq);
          else expandedLogs.delete(seq);
        }
      };
      for (const d of c.kind === 'direct' ? work : []) {
        const row = document.createElement('div');
        row.append(botFace(d.owner, 22), byId(d.owner)?.name || '同事', ' 请教 ',
          botFace(d.helper, 22), byId(d.helper)?.name || '同事', ' · ', d.summary || d.status);
        details.append(row);
      }
      el.append(details);
    }
    for (const link of links.filter((l) => l.kind === 'files')) {
      el.insertBefore(fileCard(link.ref, c.id), el.querySelector('.worklog'));
      linkedFiles.add(link.ref);
    }
  }
  const older = state.files.filter((f) => !linkedFiles.has(f.path));
  if (older.length) {
    const history = document.createElement('details');
    history.className = 'older-files';
    const title = document.createElement('summary');
    title.textContent = '会话中的其他文件 · ' + older.length;
    history.append(title, ...older.map((f) => fileCard(f.path, c.id)));
    thread.append(history);
  }
  const waiting = state.pending.length > 0;
  if (live) showLiveActivity(live);

  $('send').disabled = !!live || !c.members.length || !ready || !!editor.pending;
  checkImageInput();
  $('stop').hidden = !live;
  d.replaceChildren();
  if (live && waiting) $('delta').append(d);
  for (const p of state.pending) {
    const el = document.createElement('div');
    el.className = 'card';
    const buttons = document.createElement('div');
    buttons.className = 'decision-actions';
    const subject = document.createElement('strong');
    const created = p.detail?.newBot;
    if (created) {
      el.classList.add('creation-card');
      subject.textContent = '创建' + created.name;
      const proposer = document.createElement('small');
      proposer.append(botFace(p.bot, 23, 'asking'), byId(p.bot).name + ' 提议');
      const heading = document.createElement('div');
      heading.className = 'creation-heading';
      heading.append(subject, proposer);
      const fields = document.createElement('dl');
      for (const [label, value] of [
        ['职责', created.role || '未填写'],
        ['供应商', (created.provider || '未配置') + (created.defaultConnection ? '（跟随工作台默认）' : '')],
        ['模型', (created.model || '未配置') + (created.defaultModel ? '（跟随连接默认）' : '')],
        ['权限', modeLabels[created.mode]],
      ]) {
        const dt = document.createElement('dt'), dd = document.createElement('dd');
        dt.textContent = label;
        dd.textContent = value;
        fields.append(dt, dd);
      }
      el.append(heading, fields, buttons);
    } else {
      const name = p.detail?.target?.split(/[\\/]/).pop();
      subject.textContent =
        byId(p.bot).name + ' 申请' + (p.detail?.action || '执行操作') + (name ? ' · ' + name : '');
      subject.prepend(botFace(p.bot, 23, 'asking'));
      const info = document.createElement('details'), summary = document.createElement('summary');
      summary.textContent = p.detail?.preview ? '查看位置和拟写内容' : '查看操作详情';
      const path = document.createElement('p');
      path.textContent = p.detail?.target || p.label;
      info.append(summary, path);
      if (p.detail?.preview) {
        const preview = document.createElement('pre');
        preview.textContent = p.detail.preview + (p.detail.truncated ? '\n…（仅展示开头）' : '');
        info.append(preview);
      }
      el.append(subject, buttons, info);
    }
    for (const allow of [false, true]) {
      const b = document.createElement('button');
      b.textContent = allow ? (created ? '确认创建' : '允许一次') : '拒绝';
      b.onclick = action(() => call('decide', { id: p.id, chat: selected, allow }));
      buttons.append(b);
    }
    d.append(el);
  }
  for (const p of state.suggestions) {
    const el = document.createElement('div');
    el.className = 'card';
    el.textContent = p.body;
    for (const choice of ['接受', '忽略', '拒绝']) {
      const b = document.createElement('button');
      b.textContent = choice;
      b.disabled = choice === '接受' && !!live;
      b.onclick = action(() => call('suggestion', { ...p, choice }));
      el.append(b);
    }
    (live && waiting ? thread : d).append(el);
  }
  if (bottom) thread.scrollTop = thread.scrollHeight;
  if (panelMode && !settings.isOpen() && !$('botForm')) drawPanel();
  settings.refreshExtensions();
}
function messageWithRefs(layout, chip) {
  const prefix = 'KBotRef' + crypto.randomUUID().replaceAll('-', '') + '_';
  const fragment = renderMarkdown(layout.map((p, i) => typeof p === 'string' ? p : prefix + i + '_').join(''));
  const walker = document.createTreeWalker(fragment, NodeFilter.SHOW_TEXT);
  const nodes = [];
  while (walker.nextNode()) if (walker.currentNode.data.includes(prefix)) nodes.push(walker.currentNode);
  const resolved = new Set();
  for (const node of nodes) {
    const parts = node.data.split(new RegExp(prefix + '(\\d+)_', 'g'));
    node.replaceWith(...parts.map((s, i) => {
      if (!(i % 2)) return s;
      const pos = Number(s); resolved.add(pos); return chip(layout[pos], pos);
    }));
  }
  // Keep attachments available even when the surrounding markup had no visible text.
  layout.forEach((p, i) => { if (typeof p !== 'string' && !resolved.has(i)) fragment.append(chip(p, i)); });
  return fragment;
}
function fileCard(path, chat) {
  const btn = document.createElement('button');
  btn.className = 'file';
  btn.title = path;
  const name = document.createElement('b');
  name.textContent = path.split(/[\\/]/).pop();
  const hint = document.createElement('small');
  hint.textContent = '本机文件　↗ 打开';
  btn.append(name, hint);
  btn.onclick = action(async () => {
    if (!/\.(md|txt|html?)$/i.test(path)) {
      await call('openFile', { chat, path });
      return;
    }
    const data = await call('previewDelivery', { chat, path });
    delivery = { chat, path };
    $('deliveryName').textContent = name.textContent;
    const plainText = /\.txt$/i.test(path);
    $('deliveryBody').classList.toggle('plain-text', plainText);
    if (plainText) $('deliveryBody').textContent = data.text;
    else $('deliveryBody').replaceChildren(renderMarkdown(data.text, { html: /\.html?$/i.test(path) }));
    $('openOriginal').textContent = /\.html?$/i.test(path) ? '在文件夹中显示' : '用系统应用打开';
    if (data.more)
      $('deliveryBody').append(document.createTextNode('… 文件较长，可用系统应用查看全文。'));
    $('delivery').showModal();
  });
  return btn;
}
$('closeDelivery').onclick = () => $('delivery').close();
$('openOriginal').onclick = action(() => call('openFile', delivery));
$('delivery').onclose = () => {
  $('deliveryBody').replaceChildren();
  delivery = null;
};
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
  if (e.chat !== selected) return;
  const live = state?.live.find(l => l.chat === e.chat && l.bot === e.bot);
  if (e.type === 'tool_preamble') {
    if (live) live.text = '';
    if ($('delta')) setStreamText($('delta').querySelector('.stream-text'), '');
    return;
  }
  if (e.type === 'activity') {
    if (live) Object.assign(live, {
      phase: e.phase, label: e.label, helper: e.helper, helperPhase: e.helperPhase,
      helperLabel: e.helperLabel, started: e.started, steps: e.steps,
    });
    const block = $('delta');
    if (!block || block.dataset.actor !== e.bot) { schedule(); return; }
    showLiveActivity(e);
    for (const a of avatars)
      if (a.dataset.bot === e.bot && !a.dataset.historical)
        a.update({
          state: avatarState(e.phase, e.label),
        });
  }
  if (e.type === 'text_delta') {
    if (live) { live.text += e.text; live.phase = 'streaming'; }
    let el = $('delta');
    if (!el) {
      el = document.createElement('div');
      el.id = 'delta';
      el.className = 'message stream';
      $('thread').append(el);
    }
    const t = $('thread'),
      nearBottom = t.scrollHeight - t.scrollTop - t.clientHeight < 80;
    el.dataset.author = byId(e.bot)?.name || '';
    if (el.dataset.actor !== e.bot) streamContents(el, e.bot, '', 'streaming');
    if (!state.pending.length) showActivity('正在回复', 'streaming');
    const body = el.querySelector('.stream-text');
    body.streamSource += e.text;
    if (!body.paintTimer) body.paintTimer = setTimeout(() => {
      body.paintTimer = null;
      if (!body.isConnected) return;
      const follow = t.scrollHeight - t.scrollTop - t.clientHeight < 80;
      body.replaceChildren(renderMarkdown(body.streamSource));
      if (follow) t.scrollTop = t.scrollHeight;
    }, 80);
    const face = el.querySelector('[data-bot]');
    if (face && face.dataset.phase !== 'streaming') {
      face.update({ state: 'streaming' });
      face.dataset.phase = 'streaming';
    }
    if (nearBottom) t.scrollTop = t.scrollHeight;
  }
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
function setStreamText(body, text) {
  clearTimeout(body.paintTimer); body.paintTimer = null;
  body.streamSource = text || '';
  body.replaceChildren(renderMarkdown(body.streamSource));
}
function streamContents(el, id, text, phase) {
  el.dataset.actor = id;
  const name = document.createElement('small');
  if (id) name.append(avatar(id, 32, avatarState(phase, state.live.find((l) => l.bot === id)?.label)));
  name.append(byId(id)?.name || '群聊');
  const body = document.createElement('div');
  body.className = 'stream-text message-body';
  setStreamText(body, text);
  const status = document.createElement('div'), steps = document.createElement('ol');
  status.id = 'activity';
  status.setAttribute('role', 'status');
  const elapsed = document.createElement('time');
  elapsed.setAttribute('aria-hidden', 'true');
  status.append(document.createElement('span'), document.createElement('span'), elapsed);
  steps.className = 'reply-steps';
  // Preserve a mounted approval if streaming changes the responding member.
  const decisions = el.querySelector('#decisions');
  el.replaceChildren(name, status, steps, body);
  if (decisions) el.append(decisions);
}
function openImage(name, data) {
  $('imageName').textContent = name;
  $('fullImage').alt = name;
  $('fullImage').src = 'data:image/png;base64,' + data;
  $('imageViewer').showModal();
}
$('closeImage').onclick = () => $('imageViewer').close();
$('imageViewer').onclose = () => $('fullImage').removeAttribute('src');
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
let returnFromDialog;
function closeModal() {
  $('modal').close();
  const resume = returnFromDialog;
  returnFromDialog = null;
  resume?.();
}
function modal(title, html, submit, label = '保存') {
  returnFromDialog = null;
  $('fields').onchange = $('fields').oninput = null;
  $('dialogTitle').textContent = title;
  $('fields').innerHTML = html;
  $('formError').textContent = '';
  $('save').textContent = label;
  if (!$('modal').open) $('modal').showModal();
  $('form').onsubmit = async (e) => {
    e.preventDefault();
    $('save').disabled = true;
    try {
      await submit(Object.fromEntries(new FormData($('form'))));
      closeModal();
      await refresh();
    } catch (err) {
      $('formError').textContent = err.message;
    } finally {
      $('save').disabled = false;
    }
  };
}
$('closeDialog').onclick = closeModal;
$('modal').oncancel = (e) => { e.preventDefault(); closeModal(); };
$('modal').addEventListener('close', () => {
  if (!$('modal').open) $('fields').replaceChildren();
});
function botEngine(b) {
  return state.engines.find(e => e.id === (b?.engine || 'kodax'));
}
function botConnection(b) {
  const choices = state.connections.filter(c => c.engine === (b?.engine || 'kodax'));
  return choices.find(c => c.id === b?.connection) || choices[0];
}
function providerOptions(current, engine = 'kodax') {
  return option('', '跟随工作台默认', current) +
    state.connections.filter(c => c.engine === engine).map(c => option(c.id, c.name, current)).join('');
}
const effortLabels = { default: '跟随模型默认', off: '关闭', low: '低', medium: '中', high: '高' };
function botModelFields(b) {
  const e = botEngine(b);
  return (state.engines.length > 1 ? select('执行引擎', 'engine',
    state.engines.map(x => option(x.id, x.name, e.id)).join('')) : '') +
    select('模型供应商', 'connection', providerOptions(b.connection, e.id)) +
    select('模型', 'model', '') + field('CLI 模型覆盖（可留空）','cliModel',b.model || '') +
    '<small data-engine-status></small>' + select('思考强度', 'effort',
      ['default', ...(e.capabilities.reasoningEfforts || [])].map(v => option(v, effortLabels[v] || v, b.effort || 'default')).join(''));
}
function bindBotModelFields(form, chosen) {
  const { connection, model, engine, effort } = form.elements;
  function fill(value) {
    const b = { connection: connection.value, engine: engine?.value || 'kodax' };
    const c = botConnection(b);
    const adapter = botEngine(b), managed = adapter.capabilities.providerManaged;
    connection.disabled = !managed;
    for (const el of [connection,model,effort]) el.closest('label').hidden = !managed;
    form.elements.cliModel.disabled = managed;
    form.elements.cliModel.closest('label').hidden = managed;
    form.querySelector('[data-engine-status]').textContent = managed ? '' : adapter.status?.detail || '';
    const manage = form.querySelector('#manageModels');
    if (manage) manage.hidden = !managed;
    model.innerHTML = option('', '跟随默认' + (c ? ' · ' + c.model : ''), value) +
      (connection.value && c ? c.models.map(m => option(m, m, value)).join('') : '');
    model.disabled = !connection.value;
  }
  fill(chosen || '');
  connection.onchange = () => fill('');
  if (engine) engine.onchange = () => {
    connection.innerHTML = providerOptions('', engine.value);
    effort.innerHTML = ['default', ...(botEngine({engine: engine.value}).capabilities.reasoningEfforts || [])]
      .map(v => option(v, effortLabels[v] || v, 'default')).join('');
    form.elements.cliModel.value = '';
    fill('');
  };
}
function botEditor(b = {}) {
  modal(
    b.id ? '编辑同事' : '添加同事',
    field('姓名', 'name', b.name) +
      area('职责', 'role', b.role) +
      botModelFields(b) +
      select(
        '工具权限',
        'mode',
        Object.keys(modeLabels)
          .map((m) => option(m, modeLabels[m], b.mode))
          .join('')
      ),
    async (v) => {
      const id = await call('saveBot', { ...v, model: v.cliModel ?? v.model, id: b.id });
      if (!b.id) switchChat(id);
    }
  );
  bindBotModelFields($('form'), b.model);
}
function directoryBots() {
  const counts = new Map();
  const key = (b) => JSON.stringify([b.name,b.role]);
  for (const b of state.bots) counts.set(key(b), (counts.get(key(b)) || 0) + 1);
  return state.bots.map((b) => ({...b, kind:'direct', role: (b.role || '具名同事') + (counts.get(key(b)) > 1 ? ' · ' + b.id.slice(-6) : '')}));
}
const showDirectory = directory({
  entries: () => [...directoryBots(), ...state.chats.filter((g) => g.kind === 'group').map((g) => ({
    ...g, name:g.title, role:g.members.length + ' 位成员 · ' + g.members.slice(0,3).map((id) => byId(id)?.name).filter(Boolean).join('、')
  }))],
  recent: () => recentChats,
  icon: (o) => {
    if (o.kind !== 'group') return botFace(o.id,32);
    const pair = document.createElement('span'); pair.className = 'group-icon';
    for (const id of o.members.slice(0,2)) pair.append(botFace(id,22));
    return pair;
  },
  openChat: (id) => {
    if (!state.chats.some((c) => c.id === id)) { notice('这段对话已不可用'); return; }
    switchChat(id); $('input').focus();
  },
});
function openDirectory(kind) { editor.hide(); showDirectory(kind); }
$('findChat').onclick = () => openDirectory();
$('allPeople').onclick = () => openDirectory('direct');
$('allGroups').onclick = () => openDirectory('group');

function groupEditor(group, query = '', resume) {
  const chosen = new Set(group?.members || []);
  const people = directoryBots();
  let limit = 24, cursor = 0;
  function collect() {
    for (const box of $('memberList').querySelectorAll('input')) {
      if (box.checked) chosen.add(box.value); else chosen.delete(box.value);
    }
  }
  function chips() {
    const strip = $('memberChips'); strip.replaceChildren();
    for (const b of people.filter((b) => chosen.has(b.id))) {
      const btn = document.createElement('button'); btn.type = 'button'; btn.title = b.role;
      btn.textContent = b.name + ' ×'; btn.setAttribute('aria-label','移除 ' + b.name + ' · ' + b.role);
      btn.onclick = () => { collect(); chosen.delete(b.id); paint(); };
      strip.append(btn);
    }
  }
  function paint() {
    const list = $('memberList'), items = findTeam(people, $('memberQuery').value, recentChats);
    list.replaceChildren(); chips();
    for (const [i,b] of items.slice(0,limit).entries()) {
      const label = document.createElement('label'), box = document.createElement('input');
      label.className = 'member-option'; label.classList.toggle('active', i === cursor);
      box.type = 'checkbox'; box.name = 'member'; box.value = b.id; box.checked = chosen.has(b.id);
      box.onchange = () => { collect(); chips(); }; label.append(box, botFace(b.id,26),resultLabel(b.name,b.role)); list.append(label);
    }
    if (!items.length) list.textContent = '没有匹配的同事';
    $('moreMembers').hidden = items.length <= limit;
  }
  modal(
    group ? '编辑群聊' : '新建群聊',
    field('群名', 'title', group?.title) +
      '<fieldset><legend>成员</legend><input id="memberQuery" aria-label="搜索群成员" placeholder="搜名称、拼音或职责" autocomplete="off"><div id="memberChips"></div><div id="memberList"></div><button type="button" id="moreMembers">更多同事…</button></fieldset>',
    async (v) => {
      collect();
      const id = await call(group ? 'updateGroup' : 'createGroup', {
        id: group?.id, expected: group && { title: group.title, members: group.members }, title: v.title, members: [...chosen],
      });
      if (id !== selected) switchChat(id);
      else await refresh();
    }
  );
  const input = $('memberQuery'); input.value = query;
  input.oninput = () => { collect(); limit=24; cursor=0; paint(); $('memberList').scrollTop=0; };
  $('moreMembers').onclick = () => { collect(); cursor=limit; limit+=24; paint(); $('memberList').children[cursor]?.scrollIntoView({block:'nearest'}); input.focus(); };
  input.onkeydown = (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    const list = $('memberList');
    if (e.key === 'Enter') { e.preventDefault(); list.children[cursor]?.querySelector('input').click(); }
    if (['ArrowUp','ArrowDown'].includes(e.key)) {
      e.preventDefault();
      if (e.key === 'ArrowDown' && cursor === limit-1 && !$('moreMembers').hidden) { $('moreMembers').click(); return; }
      list.children[cursor]?.classList.remove('active');
      cursor = Math.max(0, Math.min(list.children.length-1, cursor+(e.key==='ArrowUp'?-1:1)));
      list.children[cursor]?.classList.add('active'); list.children[cursor]?.scrollIntoView({block:'nearest'});
    }
  };
  paint();
  if (resume) { input.focus(); returnFromDialog = resume; }
}
function calendarLabel(rule) {
  return ({daily:'每日',weekdays:'工作日',weekly:'每周'+('日一二三四五六'[rule.weekday] || '')})[rule.frequency]+' '+rule.time;
}
function dutyEditor() {
  const c = current();
  modal(
    '添加长期职责',
    area('要持续做什么', 'goal') +
      select(
        '负责人',
        'bot',
        c.members.map((id) => option(id, byId(id).name, inspecting)).join('')
      ) +
      select('触发方式', 'kind', option('timer', '定时执行') + option('schedule','日历定时') + option('watch', '文件或目录变化时')) +
      '<div id="timerFields"><div class="pair">' +
      field('每隔', 'interval', 1, 'number') +
      select(
        '单位',
        'unit',
        option('60', '分钟') +
          option('3600', '小时', '3600') +
          option('86400', '天') +
          option('1', '秒')
      ) +
      '</div>' +
      field('首次执行（可选）', 'firstAt', '', 'datetime-local') +
      '</div><div id="calendarFields">' +
      select('重复','frequency',option('daily','每日')+option('weekdays','工作日')+option('weekly','每周')) +
      select('星期','weekday',Array.from('日一二三四五六',(day,i)=>option(String(i),'星期'+day)).join('')) +
      field('本机时间','time','09:00','time') + '</div>' +
      select('错过时', 'missed', option('merge', '合并补查一次') + option('skip', '跳过')) +
      '<div id="watchFields">' +
      field('观察文件或目录（目录内最多 4 层、2048 项）', 'path') +
      '<button type="button" id="pick-duty">选择文件</button><button type="button" id="pick-duty-folder">选择目录</button></div>' +
      '<p id="dutySummary" role="status"></p>',
    (v) =>
      call('createDuty', {
        ...v,
        chat: selected,
        seconds: v.kind === 'timer' ? Number(v.interval) * Number(v.unit) : 3600,
        path: v.kind === 'watch' ? v.path : '',
        firstAt: v.kind === 'timer' ? v.firstAt : '',
        missed:v.missed, weekday:Number(v.weekday),
      })
  );
  const f = $('form').elements;
  function summarize() {
    const timer = f.kind.value === 'timer';
    $('timerFields').hidden = !timer;
    const calendar = f.kind.value === 'schedule';
    $('watchFields').hidden = f.kind.value !== 'watch';
    $('calendarFields').hidden = !calendar;
    f.weekday.closest('label').hidden=f.frequency.value!=='weekly';
    $('dutySummary').textContent =
      byId(f.bot.value).name +
      ' 将' +
      (timer
        ? '每 ' +
          f.interval.value +
          ' ' +
          f.unit.selectedOptions[0].textContent +
          ' 执行一次，错过时' +
          f.missed.selectedOptions[0].textContent
        : calendar ? f.frequency.selectedOptions[0].textContent + (f.frequency.value==='weekly'?f.weekday.selectedOptions[0].textContent:'') + ' ' + f.time.value + ' 执行' : '在 ' + (f.path.value || '所选文件或目录') + ' 发生变化时检查') +
      '。';
  }
  $('fields').oninput = summarize;
  $('fields').onchange = summarize;
  $('pick-duty-folder').onclick = action(async () => {
    const [path] = await call('pickFolder');
    if(path) { f.path.value=path; summarize(); }
  });
  $('pick-duty').onclick = action(async () => {
    const path = await call('pickFile');
    if (path) {
      f.path.value = path;
      summarize();
    }
  });
  summarize();
}
function bindPicker(id, name) {
  $(id).onclick = action(async () => {
    const path = await call('pickFile');
    if (path) $('form').elements.namedItem(name).value = path;
  });
}
function confirmAction(title, explain, fn) {
  modal(title, '<p>' + esc(explain) + '</p>', fn, '确认');
}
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
function drawerFocus() {
  const overlay =
    narrow.matches && !document.querySelector('aside').hidden && !$('workspace').hidden;
  $('workspace').inert = overlay;
  $('sidebar').inert = overlay;
  if (
    overlay &&
    !document.querySelector('aside').contains(document.activeElement) &&
    !$('modal').open &&
    !$('delivery').open
  )
    $('dismiss').focus();
}
narrow.addEventListener('change', drawerFocus);
motion.addEventListener('change', () => {
  if (state) refresh().catch(e => notice(e.message));
});
function clearDrawer() {
  avatars = avatars.filter((a) => {
    if (!$('panel').contains(a)) return true;
    a.dispose();
    return false;
  });
  $('profileActions').hidden = true;
  $('panel').replaceChildren();
}
function panel(mode, id) {
  if (!panelMode && mode) drawerOpener = document.activeElement;
  panelMode = mode;
  inspecting = id || (current()?.kind === 'direct' ? selected : undefined);
  clearDrawer();
  document.querySelector('aside').hidden = !mode;
  drawerFocus();
  if (mode) {
    drawPanel();
    $('dismiss').focus();
  } else if (drawerOpener?.isConnected) drawerOpener.focus();
  else $('profile').focus();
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
function drawPanel() {
  clearDrawer();
  const p = $('panel'),
    c = current(),
    { button, line } = controls(p);
  if (panelMode === 'restore') {
    $('panelTitle').textContent = '已归档同事';
    for (const b of state.archived) button('恢复 ' + b.name, () => call('restoreBot', b.id));
    return;
  }
  const b = byId(inspecting);
  $('panelTitle').textContent = b ? 'Bot 资料与设置' : '群聊资料与设置';
  const identity = document.createElement('div');
  identity.className = 'identity';
  identity.append(b ? avatar(b.id, 56) : chart(c, 44));
  const title = document.createElement('div');
  title.innerHTML =
    '<strong>' +
    esc(b ? b.name : c.title) +
    '</strong><small>' +
    esc(b ? (b.id === 'kbot' ? '常驻主 Bot' : '具名同事') : c.members.length + ' 位成员') +
    '</small>';
  identity.append(title);
  p.append(identity);
  const tabs = document.createElement('div');
  tabs.className = 'tabs';
  p.append(tabs);
  for (const [mode, label] of [
    ['profile', b ? '资料与模型' : '群聊与成员'],
    ...(b ? [['memories','记忆']] : []),
    ['jobs', '长期职责'],
  ]) {
    const tab = controls(tabs).button(label, () => panel(mode, inspecting));
    tab.setAttribute('aria-pressed', String(panelMode === mode));
  }
  if (panelMode === 'profile') {
    if (b) {
      const form = document.createElement('form');
      form.id = 'botForm';
      const saved = {
        name: b.name,
        role: b.role || '',
        connection: b.connection || '',
        model: b.model || '',
        mode: b.mode, effort: b.effort || 'default', engine: b.engine || 'kodax',
      };
      const values = { ...saved, ...profileDrafts.get(b.id) };
      p.append(form);
      form.innerHTML =
        '<section><h3>Bot 资料</h3>' +
        field('名字', 'name', values.name) +
        area('职责', 'role', values.role) +
        '</section><section><h3>模型与权限</h3>' +
        '<p class="bot-model-note">此设置用于这位 Bot 的所有私聊、群聊和长期职责。</p>' +
        botModelFields(values) +
        '<button type="button" id="manageModels">管理模型连接　↗</button>' +
        select(
          '工具权限',
          'mode',
          Object.entries(modeLabels)
            .map(([id, label]) => option(id, label, values.mode))
            .join('')
        ) +
        '</section>';
      bindBotModelFields(form, values.model);
      $('profileActions').hidden = false;
      const read = () => ({
        ...Object.fromEntries(new FormData(form)),
        engine: form.elements.engine?.value || b.engine || 'kodax',
        connection: form.elements.connection.value,
        model: !form.elements.cliModel.disabled ? form.elements.cliModel.value : form.elements.model.disabled ? '' : form.elements.model.value,
      });
      function dirty() {
        const actual = read(),
          diff = Object.fromEntries(
            Object.keys(saved)
              .filter((k) => saved[k] !== actual[k])
              .map((k) => [k, actual[k]])
          );
        const changed = Object.keys(diff).length > 0;
        if (changed) profileDrafts.set(b.id, diff);
        else profileDrafts.delete(b.id);
        $('saveProfile').disabled = !changed;
        $('discardProfile').hidden = !changed;
      }
      form.oninput = form.onchange = dirty;
      dirty();
      $('discardProfile').onclick = () => {
        profileDrafts.delete(b.id);
        drawPanel();
        $('dismiss').focus();
      };
      $('manageModels').onclick = () => {
        dirty();
        settings.open();
      };
      form.onsubmit = action(async (e) => {
        e.preventDefault();
        dirty();
        if (!profileDrafts.has(b.id)) return;
        $('saveProfile').disabled = true;
        try {
          await call('saveBot', { ...read(), id: b.id });
          profileDrafts.delete(b.id);
          await refresh();
          if (panelMode === 'profile' && inspecting === b.id) drawPanel();
          notice('已保存 ' + byId(b.id).name + ' 的设置');
        } catch (err) {
          dirty();
          throw err;
        }
      });
      if (c.kind === 'direct' && b.id !== 'kbot')
        button('归档同事', () =>
          confirmAction(
            '归档 ' + b.name,
            '保留私聊记录，移出群聊并暂停其职责。可在侧栏恢复。',
            () => call('archiveBot', b.id)
          )
        );
    } else {
      for (const id of c.members) button(byId(id).name + '　›', () => panel('profile', id));
      button('编辑群名与成员', () => groupEditor(c));
      button('删除群聊', () =>
        confirmAction(
          '删除 ' + c.title,
          '将删除群聊、聊天记录及群职责。磁盘上的交付文件会保留。',
          () => call('deleteGroup', c.id)
        )
      );
    }
    if (!b || c.kind === 'direct')
      button('清空当前对话', () =>
        confirmAction(
          '清空 ' + c.title + ' 的对话记录',
          '将清除消息、工具摘要及文件卡片。磁盘文件与长期职责保留。',
          async () => {
            await call('clearChat', c.id);
            drafts.delete(c.id);
            editor.set();
          }
        )
      );
  }
  if (panelMode === 'memories' && b) {
    const entries=document.createElement('section');p.append(entries);
    const editMemory=(item={})=>{
      modal(item.topic?'编辑记忆':'添加记忆',field('主题','topic',item.topic)+area('内容','content',item.content),
        v=>call('saveMemory',{bot:b.id,...v}));
      if(item.topic) $('form').elements.topic.readOnly=true;
    };
    button('添加记忆',()=>editMemory());
    action(async()=>{
      const items=await call('listMemories',b.id);
      if(!entries.isConnected) return;
      const row=controls(entries);
      if(!items.length) row.line('还没有记忆条目');
      for(const item of items){
        row.line(item.topic);row.line(item.content);
        row.button('编辑 '+item.topic,()=>editMemory(item));
        row.button('删除 '+item.topic,()=>confirmAction('删除记忆',item.topic,()=>call('deleteMemory',{bot:b.id,topic:item.topic})));
      }
    })();
  }
  if (panelMode === 'jobs') {
    for (const d of state.duties.filter((d) => !inspecting || d.bot === inspecting)) {
      line(d.goal + ' · ' + d.state);
      line(
        byId(d.bot)?.name + ' · ' + (d.kind === 'watch' ? d.path : (d.calendar ? calendarLabel(JSON.parse(d.calendar))+' · 下次 ' : '')+ new Date(d.due).toLocaleString())
      );
      button(d.enabled ? '暂停' : '恢复', () =>
        call('toggleDuty', { id: d.id, enabled: !d.enabled })
      );
      button('立即试跑一次', async () => {
        await call('runDuty', d.id);
        notice('本次试跑已完成');
      });
      button('删除职责', () => confirmAction('删除职责', d.goal, () => call('deleteDuty', d.id)));
    }
    button('＋ 添加职责', dutyEditor);
  }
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
    document.querySelector('aside').hidden = !panelMode;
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
  else if (panelMode) panel('');
});
$('background').onclick = action(() => call('hide'));
function drawIntegrations(button, line) {
  for (const [section, title] of [
    ['servers', 'MCP 服务'],
    ['skills', '技能'],
  ]) {
    line(title);
    for (const [name, config] of Object.entries(state.integrations[section] ?? {})) {
      line(name + ' · ' + (section === 'skills' ? config : config.url || config.command));
      button('编辑 ' + name, () => editIntegration(section, name, config));
      button('移除 ' + name, () =>
        confirmAction('移除 ' + name, '将从本档案移除此配置。', () =>
          call('changeIntegration', { section, name, remove: true })
        )
      );
    }
    button('＋ 添加' + title, () => editIntegration(section));
  }
}
function editIntegration(section, name = '', config) {
  const displayName = field('名称', 'name', name);
  if (section === 'skills') {
    modal(
      name ? '编辑技能' : '添加技能',
      displayName +
        field('技能说明文件', 'path', config || '') +
        '<button type="button" id="pick-skill">选择文件</button>',
      (v) => call('changeIntegration', { section, name: v.name, original: name, value: v.path })
    );
    bindPicker('pick-skill', 'path');
    $('form').elements.namedItem('name').readOnly = Boolean(name);
    return;
  }
  const c = config || {},
    transport = c.type || (c.url ? 'http' : 'stdio');
  modal(
    name ? '编辑 MCP 服务' : '添加 MCP 服务',
    displayName +
      select(
        '连接方式',
        'transport',
        ['http', 'streamable-http', 'sse', 'stdio']
          .map((id) => option(id, id === 'stdio' ? '本机命令（stdio）' : id, transport))
          .join('')
      ) +
      '<div id="remote-fields">' +
      field('服务 URL', 'url', c.url) +
      '</div><div id="stdio-fields">' +
      field('启动命令', 'command', c.command) +
      area('命令参数（每行一个）', 'args', (c.args || []).join('\n')) +
      field('工作目录（可选）', 'cwd', c.cwd) +
      '</div>' +
      '<fieldset><legend id="secret-label"></legend><div id="secret-rows"></div><button type="button" id="add-secret">＋ 添加一项</button></fieldset>',
    async (v) => {
      const local = v.transport === 'stdio',
        pairs = Object.create(null);
      for (const row of $('secret-rows').children) {
        const key = row.querySelector('.secret-name').value.trim(),
          value = row.querySelector('.secret-value').value;
        if (!key || Object.hasOwn(pairs, key)) throw Error('请填写唯一的凭据名称');
        pairs[key] = value;
      }
      const next = local
        ? {
            type: 'stdio',
            command: v.command.trim(),
            args: v.args.split(/\r?\n/).filter(Boolean),
            ...(v.cwd.trim() ? { cwd: v.cwd.trim() } : {}),
          }
        : { type: v.transport, url: v.url.trim() };
      if (Object.keys(pairs).length) next[local ? 'env' : 'headers'] = pairs;
      await call('changeIntegration', { section, name: v.name, original: name, value: next });
    }
  );
  const inputs = $('form').elements;
  inputs.namedItem('name').readOnly = Boolean(name);
  function addRow(key = '') {
    const row = document.createElement('div');
    row.className = 'secret-row';
    row.innerHTML =
      '<input class="secret-name" aria-label="凭据名称" placeholder="名称"><input class="secret-value" type="password" autocomplete="new-password" aria-label="凭据值"><button type="button">移除</button>';
    row.querySelector('.secret-name').value = key;
    row.querySelector('.secret-value').placeholder = key ? '已保存 · 留空沿用' : '凭据值';
    row.querySelector('button').onclick = () => row.remove();
    $('secret-rows').append(row);
  }
  function showFields() {
    const local = inputs.transport.value === 'stdio';
    $('remote-fields').hidden = local;
    $('stdio-fields').hidden = !local;
    $('secret-label').textContent = local ? '环境变量' : '请求头';
    $('secret-rows').replaceChildren();
    Object.keys((local ? c.env : c.headers) || {}).forEach(addRow);
  }
  inputs.transport.onchange = showFields;
  $('add-secret').onclick = () => addRow();
  showFields();
}
refresh().catch((e) => notice(e.message));
