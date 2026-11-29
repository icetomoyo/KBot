import { createBotAvatar } from './bot-avatar/index.js';
import { renderMarkdown } from './markdown.mjs';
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
const byId = (id) => state.bots.find((b) => b.id === id) ?? state.archived.find((b) => b.id === id);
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
        '</small><div class="message-body">' +
        renderMarkdown(m.body) +
        '</div></div>'
    )
    .join('');
  if (!state.messages.length && !live) {
    const box = document.createElement('div');
    box.className = 'intro';
    if (c.members.length) box.append(avatar(c.members[0], 80));
    const h = document.createElement('h2');
    h.textContent = c.title;
    box.append(h);
    const p = document.createElement('p');
    p.textContent = !c.members.length
      ? '在右侧「资料」中添加群成员后即可发言。'
      : state.connections.length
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
  $('send').disabled = !!live || !c.members.length;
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
$('thread').addEventListener(
  'click',
  action(async (event) => {
    const button = event.target.closest('.copy-code');
    if (!button) return;
    await navigator.clipboard.writeText(button.parentElement.querySelector('code').textContent);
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
function insertPaths(paths) {
  if (!paths.length) return;
  const input = $('input'),
    start = input.selectionStart,
    end = input.selectionEnd;
  input.setRangeText(
    (start ? '\n' : '') + paths.join('\n') + (end < input.value.length ? '\n' : ''),
    start,
    end,
    'end'
  );
  $('input').focus();
}
$('attach').onclick = action(async () => insertPaths(await call('pickFiles')));
$('composer').addEventListener('dragover', (e) => {
  if (e.dataTransfer.types.includes('Files')) e.preventDefault();
});
$('composer').addEventListener('drop', (e) => {
  if (!e.dataTransfer.files.length) return;
  e.preventDefault();
  insertPaths(window.kbot.droppedPaths(Array.from(e.dataTransfer.files)));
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
$('modal').addEventListener('close', () => {
  if (!$('modal').open) $('fields').replaceChildren();
});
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
function groupEditor(group) {
  modal(
    group ? '编辑群聊' : '新建群聊',
    field('群名', 'title', group?.title) +
      '<fieldset><legend>成员</legend>' +
      state.bots
        .map(
          (b) =>
            '<label><input type="checkbox" name="member" value="' +
            esc(b.id) +
            '"' +
            (group?.members.includes(b.id) ? ' checked' : '') +
            '> ' +
            esc(b.name) +
            '</label>'
        )
        .join('') +
      '</fieldset>',
    async (v) => {
      const members = new FormData($('form')).getAll('member');
      switchChat(
        await call(group ? 'updateGroup' : 'createGroup', {
          id: group?.id,
          title: v.title,
          members,
        })
      );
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
      '<button type="button" id="pick-duty">选择文件</button>' +
      select('错过时', 'missed', option('merge', '合并补查一次') + option('skip', '跳过')),
    (v) => call('createDuty', { ...v, seconds: Number(v.seconds), chat: selected })
  );
  bindPicker('pick-duty', 'path');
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
    extensions: '工具与技能',
  }[panelMode];
  if (panelMode === 'add') {
    button('＋ 添加具名同事', () => botEditor());
    button('＋ 创建群聊', () => groupEditor());
    for (const b of state.archived) button('恢复 ' + b.name, () => call('restoreBot', b.id));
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
      if (c.kind === 'direct' && b.id !== 'kbot')
        button('归档同事', () =>
          confirmAction(
            '归档 ' + b.name,
            '保留私聊记录，移出群聊并暂停其职责。可在新建菜单恢复。',
            () => call('archiveBot', b.id)
          )
        );
    }
  if (panelMode === 'profile') {
    if (c.kind === 'group') {
      button('编辑群名与成员', () => groupEditor(c));
      button('删除群聊', () =>
        confirmAction(
          '删除 ' + c.title,
          '将删除群聊、聊天记录及群职责。磁盘上的交付文件会保留。',
          () => call('deleteGroup', c.id)
        )
      );
    }
    button('清空当前对话', () =>
      confirmAction(
        '清空 ' + c.title + ' 的对话记录',
        '将清除消息、历史工具摘要及文件卡片。磁盘文件、长期职责及其待办会保留。',
        async () => {
          await call('clearChat', c.id);
          drafts.delete(c.id);
        }
      )
    );
  }
  if (panelMode === 'services') {
    for (const x of state.connections) {
      line(x.name + ' · ' + x.model + ' ' + x.maskedKey);
      button('测试连接', async (event) => {
        const btn = event.currentTarget;
        btn.disabled = true;
        btn.textContent = '测试中…';
        try {
          notice(await call('testConnection', x.id));
        } finally {
          btn.disabled = false;
          btn.textContent = '测试连接';
        }
      });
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
    const judge = document.createElement('label');
    judge.textContent = 'auto[llm] 裁判连接';
    const picker = document.createElement('select');
    picker.innerHTML =
      option('', '跟随执行同事', state.judgeConnection || '') +
      state.connections
        .map((x) => option(x.id, x.name + ' · ' + x.model, state.judgeConnection))
        .join('');
    picker.onchange = action(() => call('setJudge', picker.value));
    judge.append(picker);
    p.append(judge);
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
      button('立即试跑一次', async () => {
        await call('runDuty', d.id);
        notice('本次试跑已完成');
      });
      button('删除职责', () => confirmAction('删除职责', d.goal, () => call('deleteDuty', d.id)));
    }
    button('＋ 添加职责', dutyEditor);
  }
  if (panelMode === 'extensions') drawIntegrations(button, line);
}
for (const id of ['add', 'services', 'jobs', 'profile']) $(id).onclick = () => panel(id);
$('dismiss').onclick = () => panel('');
$('background').onclick = action(() => call('hide'));
$('extensions').onclick = () => panel('extensions');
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
