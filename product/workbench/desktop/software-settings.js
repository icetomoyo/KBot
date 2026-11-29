/** The software page manages shared connections. Bot assignments stay in the inspector. */
export function softwareSettings({
  $,
  state,
  esc,
  option,
  select,
  field,
  call,
  refresh,
  action,
  notice,
  confirmAction,
  integrations,
  onClose,
}) {
  let section,
    connectionId,
    firstRun,
    opener,
    revision = 0;
  function close() {
    if (!section) return;
    section = null;
    revision++;
    $('settingsBody').replaceChildren();
    $('software').hidden = $('settingsNav').hidden = true;
    $('workspace').hidden = false;
    onClose();
    if (opener?.isConnected && opener.getClientRects().length) opener.focus();
    else $('input').focus();
  }
  function open(page = 'connections', first = false) {
    if (!section) opener = document.activeElement;
    firstRun = first;
    section = page;
    connectionId = first ? null : state().connections[0]?.id;
    $('sidebar').hidden = $('workspace').hidden = document.querySelector('aside').hidden = true;
    $('settingsNav').hidden = $('software').hidden = false;
    draw();
    $('returnChat').focus();
  }
  function draw() {
    if (!section) return;
    revision++;
    const data = state(),
      body = $('settingsBody');
    body.replaceChildren();
    const extensions = section === 'extensions';
    $('softwareTitle').textContent = extensions ? '工具与技能' : '模型连接';
    $('softwareDescription').textContent = extensions
      ? '管理工作台可用的 MCP 服务与本机技能。'
      : '在这里连接模型服务，再为每位 Bot 选择使用的模型。';
    $('serviceTabs').hidden = extensions;
    for (const [id, active] of [
      ['extensions', extensions],
      ['modelPage', !extensions],
      ['connectionsTab', section === 'connections'],
      ['judgeTab', section === 'judge'],
    ])
      $(id).setAttribute('aria-pressed', String(active));
    if (extensions) {
      integrations(body);
      return;
    }
    if (section === 'judge') {
      body.innerHTML =
        '<section class="settingrow"><div><h3>自动权限裁判</h3><small>用于自动判断工具请求。</small></div>' +
        select(
          '评估模型连接',
          'judge',
          option('', '跟随执行 Bot', data.judgeConnection || '') +
            data.connections
              .map((c) => option(c.id, c.name + ' · ' + c.model, data.judgeConnection))
              .join('')
        ) +
        '</section>';
      body.querySelector('select').onchange = action((e) => call('setJudge', e.target.value));
      return;
    }
    const c = data.connections.find((x) => x.id === connectionId) || {};
    body.innerHTML =
      '<section class="settingrow"><div><h3>已添加的连接</h3><small>所有 Bot 可共用</small></div><div id="connectionList"></div></section>' +
      '<section class="settingrow"><div><h3>' +
      (c.id ? '编辑连接' : '添加模型连接') +
      '</h3><small>凭据保存在本机</small></div><form id="connectionForm">' +
      field('连接名称', 'name', c.name) +
      '<div class="pair">' +
      select(
        '供应商',
        'provider',
        option('custom', '自定义兼容服务', c.provider) +
          data.providers.map((p) => option(p.id, p.name, c.provider)).join('')
      ) +
      select(
        '协议',
        'protocol',
        option('openai', 'OpenAI Compatible', c.protocol) +
          option('anthropic', 'Anthropic Compatible', c.protocol)
      ) +
      '</div>' +
      field('服务地址', 'baseUrl', c.baseUrl) +
      field('模型 ID', 'model', c.model) +
      '<datalist id="modelChoices"></datalist>' +
      field(
        'API Key' + (c.maskedKey ? '（已保存 ' + c.maskedKey + '，留空沿用）' : ''),
        'apiKey',
        '',
        'password'
      ) +
      '<p role="status" id="probeResult"></p><div class="actions">' +
      (c.id ? '<button type="button" id="removeConnection">移除连接</button>' : '') +
      '<button type="button" class="soft" id="probe">测试连接</button><button class="primary" id="saveConnection">保存连接</button></div></form></section>';
    const list = $('connectionList');
    data.connections.forEach((x, i) => {
      const button = document.createElement('button');
      button.className = 'connection' + (x.id === c.id ? ' current' : '');
      button.innerHTML =
        '<span><b>' +
        esc(x.name) +
        '</b><small>' +
        esc(x.model) +
        '</small></span>' +
        (i === 0 ? '<small class="pill">默认</small>' : '');
      button.onclick = () => {
        connectionId = x.id;
        draw();
      };
      list.append(button);
    });
    const add = document.createElement('button');
    add.textContent = '＋ 添加连接';
    add.onclick = () => {
      connectionId = null;
      draw();
      $('connectionForm').elements.namedItem('name').focus();
    };
    list.append(add);
    const form = $('connectionForm'),
      f = form.elements;
    f.model.setAttribute('list', 'modelChoices');
    function models(p) {
      $('modelChoices').replaceChildren(...(p?.models || []).map((m) => new Option(m, m)));
    }
    models(data.providers.find((p) => p.id === c.provider));
    f.provider.onchange = () => {
      const p = data.providers.find((x) => x.id === f.provider.value);
      models(p);
      if (p) {
        f.namedItem('name').value = p.name;
        f.protocol.value = p.protocol;
        f.baseUrl.value = p.baseUrl;
        f.model.value = p.models?.[0] || '';
      }
    };
    const values = () => ({ ...Object.fromEntries(new FormData(form)), id: c.id });
    let edit = 0;
    form.oninput = () => {
      edit++;
      $('probeResult').textContent = '';
    };
    $('probe').onclick = async (e) => {
      const probe = e.currentTarget,
        token = revision,
        before = edit;
      probe.disabled = true;
      $('probeResult').textContent = '正在测试连接…';
      try {
        const msg = await call('testConnection', values());
        if (token === revision && before === edit) $('probeResult').textContent = msg;
      } catch (err) {
        if (token === revision && before === edit) $('probeResult').textContent = err.message;
      } finally {
        probe.disabled = false;
      }
    };
    form.onsubmit = action(async (e) => {
      e.preventDefault();
      const submit = $('saveConnection'),
        token = revision;
      submit.disabled = true;
      try {
        const id = await call('saveConnection', values());
        await refresh();
        if (token !== revision) return;
        connectionId = id;
        if (firstRun) close();
        else draw();
        notice('模型连接已保存');
      } finally {
        submit.disabled = false;
      }
    });
    if (c.id)
      $('removeConnection').onclick = () =>
        confirmAction('移除连接', c.name, async () => {
          await call('removeConnection', c.id);
          await refresh();
          connectionId = state().connections[0]?.id;
          draw();
        });
  }
  $('returnChat').onclick = close;
  $('modelPage').onclick = $('connectionsTab').onclick = () => {
    section = 'connections';
    draw();
  };
  $('extensions').onclick = () => {
    section = 'extensions';
    draw();
  };
  $('judgeTab').onclick = () => {
    section = 'judge';
    draw();
  };
  return {
    open,
    close,
    isOpen: () => Boolean(section),
    refreshExtensions: () => {
      if (section === 'extensions') draw();
    },
  };
}
