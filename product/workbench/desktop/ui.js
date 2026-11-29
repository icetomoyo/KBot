import { createBotAvatar } from './bot-avatar/index.js';
const $ = (id) => document.getElementById(id);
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
const drafts = new Map();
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
const byId = (id) => state.bots.find((b) => b.id === id);
const current = () => state.chats.find((c) => c.id === selected);
function avatar(id, size = 32, status) {
  const busy = state.live.find((l) => l.bot === id);
  const a = createBotAvatar({
    identity: id,
    size,
    form: 'solid',
    state:
      status ||
      (state.pending.some((p) => p.bot === id)
        ? 'waiting'
        : busy?.text
          ? 'streaming'
          : busy
            ? 'thinking'
            : 'idle'),
  });
  a.dataset.bot = id;
  avatars.push(a);
  return a;
}
function chart(c, size) {
  const icon = document.createElement('span');
  icon.className = c.kind === 'group' ? 'group-icon' : 'avatar';
  for (const id of c.members.slice(0, c.kind === 'group' ? 4 : 1))
    icon.append(avatar(id, c.kind === 'group' ? 16 : size));
  return icon;
}
async function refresh() {
  const token = ++serial;
  const v = await call('snapshot', selected);
  if (token !== serial) return;
  state = v;
  render();
}
const schedule = () => {
  clearTimeout(timer);
  timer = setTimeout(() => refresh().catch((e) => notice(e.message)), 35);
};
function switchChat(id) {
  drafts.set(selected, $('input').value);
  selected = id;
  $('input').value = drafts.get(id) || '';
  refresh().catch((e) => notice(e.message));
}
function render() {
  const c = current();
  if (!c) return;
  for (const a of avatars) a.dispose();
  avatars = [];
  for (const id of ['people', 'groups', 'head']) $(id).replaceChildren();
  for (const g of state.chats) {
    const btn = document.createElement('button');
    btn.className = 'chat' + (g.id === selected ? ' current' : '');
    btn.append(chart(g, 30));
    const label = document.createElement('span');
    label.textContent = g.title + (state.waitingChats.includes(g.id) ? ' · 等你确认' : '');
    btn.append(label);
    btn.onclick = () => switchChat(g.id);
    $(g.kind === 'group' ? 'groups' : 'people').append(btn);
  }
  $('head').append(chart(c, 36));
  const heading = document.createElement('div');
  heading.innerHTML =
    '<div class="title">' +
    esc(c.title) +
    '</div><div class="sub">' +
    esc(
      c.kind === 'group'
        ? c.members.map((id) => byId(id)?.name).join(' · ')
        : byId(c.id)?.role || '具名同事'
    ) +
    '</div>';
  $('head').append(heading);
  const same = $('speaker').dataset.chat === selected,
    speaker = $('speaker').value;
  $('speaker').dataset.chat = selected;
  $('speaker').hidden = c.kind !== 'group';
  $('speaker').innerHTML =
    (c.kind === 'group' ? '<option value="">按讨论选择发言人</option>' : '') +
    c.members
      .map((id) => '<option value="' + esc(id) + '">' + esc(byId(id)?.name) + '</option>')
      .join('');
  if (same && c.members.includes(speaker)) $('speaker').value = speaker;
  const live = state.live.find((l) => l.chat === selected);
  const thread = $('thread'),
    bottom = thread.scrollHeight - thread.scrollTop - thread.clientHeight < 80;
  thread.innerHTML = state.messages
    .map(
      (m) =>
        '<div class="message ' +
        (m.author === 'user' ? 'mine' : m.author === 'system' ? 'system' : '') +
        '"><small>' +
        esc(m.author === 'user' ? '你' : byId(m.author)?.name || '工作台') +
        '</small><span>' +
        esc(m.body) +
        '</span></div>'
    )
    .join('');
  if (!state.messages.length && !live) {
    const box = document.createElement('div');
    box.className = 'intro';
    box.append(avatar(c.members[0], 80));
    const h = document.createElement('h2');
    h.textContent = c.title;
    box.append(h);
    const p = document.createElement('p');
    p.textContent = state.connections.length
      ? '从一句委托开始。'
      : '在「模型服务」中连接你的第一个模型。';
    box.append(p);
    thread.append(box);
  }
  if (live) {
    const block = document.createElement('div');
    block.id = 'delta';
    block.className = 'message stream';
    block.textContent = live.text;
    thread.append(block);
  }
  for (const f of state.files) {
    const btn = document.createElement('button');
    btn.className = 'file';
    btn.textContent = '↗ ' + f.path;
    btn.onclick = action(() => call('openFile', { chat: selected, path: f.path }));
    thread.append(btn);
  }
  if (bottom) thread.scrollTop = thread.scrollHeight;
  $('activity').textContent = live?.label || '';
  $('send').disabled = !!live;
  $('stop').hidden = !live;
  const d = $('decisions');
  d.replaceChildren();
  for (const p of state.pending) {
    const el = document.createElement('div');
    el.className = 'card';
    el.textContent = c.title + ' · ' + byId(p.bot).name + ' 请求执行 · ' + p.label;
    for (const allow of [false, true]) {
      const b = document.createElement('button');
      b.textContent = allow ? '允许一次' : '拒绝';
      b.onclick = action(() => call('decide', { id: p.id, chat: selected, allow }));
      el.append(b);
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
    d.append(el);
  }
  if (panelMode) drawPanel();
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
  if (e.chat !== selected) return;
  if (e.type === 'tool_preamble') {
    const block = $('delta');
    if (block) {
      block.removeAttribute('id');
      block.classList.remove('stream');
      block.textContent = e.text;
    }
    return;
  }
  if (e.type === 'activity') {
    $('activity').textContent = e.label;
    for (const a of avatars)
      if (a.dataset.bot === e.bot)
        a.update({
          state: e.label.includes('读取')
            ? 'reading'
            : e.label.includes('确认')
              ? 'waiting'
              : 'working',
        });
  }
  if (e.type === 'text_delta') {
    let el = $('delta');
    if (!el) {
      el = document.createElement('div');
      el.id = 'delta';
      el.className = 'message stream';
      $('thread').append(el);
    }
    el.append(document.createTextNode(e.text));
    $('thread').scrollTop = $('thread').scrollHeight;
  }
});
const send = action(async () => {
  const text = $('input').value.trim();
  if (!text) return;
  await call('submit', { chat: selected, actor: $('speaker').value || undefined, text });
  $('input').value = '';
  drafts.delete(selected);
  schedule();
});
$('send').onclick = send;
$('input').onkeydown = (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
    e.preventDefault();
    send();
  }
};
$('stop').onclick = action(() => call('stop', selected));
$('attach').onclick = action(async () => {
  const p = await call('pickFile');
  if (p) $('input').value += ($('input').value ? '\n' : '') + p;
  $('input').focus();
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
function modal(title, html, submit, label = '保存') {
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
      $('modal').close();
      await refresh();
    } catch (err) {
      $('formError').textContent = err.message;
    } finally {
      $('save').disabled = false;
    }
  };
}
$('closeDialog').onclick = () => $('modal').close();
function botEditor(b = {}) {
  modal(
    b.id ? '编辑同事' : '添加同事',
    field('姓名', 'name', b.name) +
      area('职责', 'role', b.role) +
      select(
        '模型',
        'connection',
        option('', '跟随默认（第一项连接）', b.connection) +
          state.connections
            .map((c) => option(c.id, c.name + ' · ' + c.model, b.connection))
            .join('')
      ) +
      select(
        '工具权限',
        'mode',
        ['ask-on-write', 'auto[llm]', 'full-access'].map((m) => option(m, m, b.mode)).join('')
      ),
    async (v) => {
      const id = await call('saveBot', { ...v, id: b.id });
      if (!b.id) switchChat(id);
    }
  );
}
function groupEditor() {
  modal(
    '新建群聊',
    field('群名', 'title') +
      '<fieldset><legend>成员</legend>' +
      state.bots
        .map(
          (b) =>
            '<label><input type="checkbox" name="member" value="' +
            esc(b.id) +
            '"> ' +
            esc(b.name) +
            '</label>'
        )
        .join('') +
      '</fieldset>',
    async (v) => {
      const members = new FormData($('form')).getAll('member');
      switchChat(await call('createGroup', { title: v.title, members }));
    }
  );
}
function serviceEditor(c = {}) {
  const providers = state.providers;
  modal(
    c.id ? '编辑连接' : '添加模型连接',
    select(
      '供应商',
      'provider',
      option('custom', '自定义兼容服务', c.provider) +
        providers.map((p) => option(p.id, p.name, c.provider)).join('')
    ) +
      field('连接名称', 'name', c.name) +
      select(
        '协议',
        'protocol',
        option('openai', 'OpenAI Compatible', c.protocol) +
          option('anthropic', 'Anthropic Compatible', c.protocol)
      ) +
      field('服务地址', 'baseUrl', c.baseUrl) +
      field('模型 ID', 'model', c.model) +
      '<datalist id="model-list"></datalist>' +
      field(
        'API Key ' + (c.maskedKey ? '（已保存 ' + c.maskedKey + '，留空沿用）' : ''),
        'apiKey',
        '',
        'password'
      ),
    (v) => call('saveConnection', { ...v, id: c.id })
  );
  const form = $('form').elements;
  form.model.setAttribute('list', 'model-list');
  const fillModels = (p) => {
    $('model-list').replaceChildren(...(p?.models || []).map((id) => new Option(id, id)));
  };
  fillModels(providers.find((p) => p.id === c.provider));
  form.provider.onchange = () => {
    const p = providers.find((x) => x.id === form.provider.value);
    fillModels(p);
    if (p) {
      form.namedItem('name').value = p.name;
      form.protocol.value = p.protocol;
      form.baseUrl.value = p.baseUrl;
      form.model.value = p.models?.[0] || '';
    }
  };
}
function dutyEditor() {
  const c = current();
  modal(
    '添加长期职责',
    area('要持续做什么', 'goal') +
      select('负责人', 'bot', c.members.map((id) => option(id, byId(id).name)).join('')) +
      select('触发', 'kind', option('timer', '按间隔') + option('watch', '文件变化')) +
      field('间隔秒数', 'seconds', 3600, 'number') +
      field('首次执行（本机时间，可留空）', 'firstAt', '', 'datetime-local') +
      field('观察文件的绝对路径', 'path') +
      select('错过时', 'missed', option('merge', '合并补查一次') + option('skip', '跳过')),
    (v) => call('createDuty', { ...v, seconds: Number(v.seconds), chat: selected })
  );
}
function panel(mode) {
  panelMode = mode;
  document.querySelector('aside').hidden = !mode;
  if (mode) drawPanel();
}
function drawPanel() {
  const p = $('panel');
  p.replaceChildren();
  const c = current();
  const button = (label, fn) => {
    const b = document.createElement('button');
    b.textContent = label;
    b.onclick = action(fn);
    p.append(b);
  };
  const line = (text) => {
    const el = document.createElement('p');
    el.textContent = text;
    p.append(el);
  };
  $('panelTitle').textContent = {
    add: '新建',
    services: '模型服务',
    profile: '同事资料',
    jobs: '长期职责',
  }[panelMode];
  if (panelMode === 'add') {
    button('＋ 添加具名同事', () => botEditor());
    button('＋ 创建群聊', groupEditor);
  }
  if (panelMode === 'profile')
    for (const id of c.members) {
      const b = byId(id);
      line(b.name + ' · ' + (b.role || '具名同事'));
      line(
        (state.connections.find((x) => x.id === b.connection)?.model ||
          state.connections[0]?.model ||
          '尚未配置模型') +
          ' · ' +
          b.mode
      );
      button('编辑 ' + b.name, () => botEditor(b));
    }
  if (panelMode === 'services') {
    for (const x of state.connections) {
      line(x.name + ' · ' + x.model + ' ' + x.maskedKey);
      button('编辑', () => serviceEditor(x));
      button('移除', () =>
        modal(
          '移除连接',
          '<p>' + esc(x.name) + '</p>',
          () => call('removeConnection', x.id),
          '移除'
        )
      );
    }
    button('＋ 添加连接', () => serviceEditor());
  }
  if (panelMode === 'jobs') {
    for (const d of state.duties) {
      line(d.goal + ' · ' + d.state);
      line(
        byId(d.bot)?.name + ' · ' + (d.kind === 'timer' ? new Date(d.due).toLocaleString() : d.path)
      );
      button(d.enabled ? '暂停' : '恢复', () =>
        call('toggleDuty', { id: d.id, enabled: !d.enabled })
      );
    }
    button('＋ 添加职责', dutyEditor);
  }
}
for (const id of ['add', 'services', 'jobs', 'profile']) $(id).onclick = () => panel(id);
$('dismiss').onclick = () => panel('');
$('background').onclick = action(() => call('hide'));
$('extensions').onclick = () =>
  modal(
    '工具与技能',
    area(
      'MCP 服务（名称与连接配置）',
      'servers',
      JSON.stringify(state.integrations.servers || {}, null, 2)
    ) +
      area(
        '技能（名称与本机说明文件路径）',
        'skills',
        JSON.stringify(state.integrations.skills || {}, null, 2)
      ),
    (v) =>
      call('saveIntegrations', { servers: JSON.parse(v.servers), skills: JSON.parse(v.skills) })
  );
refresh().catch((e) => notice(e.message));
