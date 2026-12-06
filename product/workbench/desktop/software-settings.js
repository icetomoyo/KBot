import {savedGrants} from './saved-grants.js';
import {compactionForm} from './compaction-form.js';
/** The software page manages shared connections. Bot assignments stay in the inspector. */
import { modeLabels, connectionReady } from './view-elements.js';
import { drawUsage, drawBackup } from './usage-settings.js';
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
  onOpen,
  onClose,
}) {
  let section,
    connectionId,
    providerId, engineId,
    query,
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
  function open(page = 'connections', first = false, service) {
    onOpen?.();
    if (!section) opener = document.activeElement;
    firstRun = first;
    section = page;
    connectionId = service?.id;
    engineId = service?.engine || 'kodax';
    providerId = service && (service.builtin || 'custom');
    query = '';
    $('sidebar').hidden = $('workspace').hidden = document.querySelector('aside').hidden = true;
    $('settingsNav').hidden = $('software').hidden = false;
    draw();
    if (service) $('connectionForm')?.elements.apiKey.focus();
    else $('returnChat').focus();
  }
  function draw() {
    if (!section) return;
    revision++;
    const data = state(),
      body = $('settingsBody');
    body.replaceChildren();
    const extensions = section === 'extensions';
    const dataPage = ['usage','backup','compaction'].includes(section);
    $('softwareTitle').textContent = dataPage ? '用量与数据' : extensions ? '工具与技能' : '模型连接';
    $('softwareDescription').textContent = dataPage ? '' : extensions
      ? '管理工作台可用的 MCP 服务与本机技能。'
      : '在这里连接模型服务，再为每位 Bot 选择使用的模型。';
    $('softwareDescription').hidden = dataPage;
    $('serviceTabs').hidden = extensions || dataPage;
    $('dataTabs').hidden = !dataPage;
    for (const [id, active] of [
      ['extensions', extensions],
      ['modelPage', !extensions && !dataPage],
      ['usagePage', dataPage],
      ['usageTab', section === 'usage'],
      ['compactionTab', section === 'compaction'],
      ['backupTab', section === 'backup'],
      ['connectionsTab', section === 'connections'],
      ['judgeTab', section === 'judge'],
    ])
      $(id).setAttribute('aria-pressed', String(active));
    if (section === 'usage') return drawUsage(body);
    if (section === 'compaction') {
      body.innerHTML='<section class="compaction-default"><h3>私聊自动压缩</h3><p>适用于跟随全局设置的 KodaX 私聊。默认在上下文用到 75% 时压缩，可在对话的「上下文」中单独调整。</p></section>';
      body.firstElementChild.append(compactionForm(data.settings.compaction,refresh));
      return;
    }
    if (section === 'backup') return drawBackup(body,confirmAction);
    if (extensions) {
      integrations(body);
      return;
    }
    if (section === 'judge') {
      const currentJudge = data.judgeConnection || '';
      const readyConnections = data.connections.filter(connectionReady);
      const missingJudge = currentJudge && data.connections.find((c) => c.id === currentJudge && !connectionReady(c));
      body.innerHTML =
        '<section class="settingrow"><div><h3>自动权限裁判</h3><small>用于自动判断工具请求。</small></div>' +
        select(
          '评估模型连接',
          'judge',
          option('', '跟随执行 Bot', currentJudge) +
            (missingJudge
              ? '<option value="' + esc(missingJudge.id) + '" selected disabled>' +
                esc(missingJudge.name + ' · ' + missingJudge.model + '（无密钥，不可用）') + '</option>'
              : '') +
            readyConnections
              .map((c) => option(c.id, c.name + ' · ' + c.model, currentJudge))
              .join('')
        ) +
        '</section><section class="settingrow"><div><h3>新建同事</h3><small>新同事默认使用此权限，可在同事资料中单独调整。</small></div>' +
        select('默认工具权限','defaultNewBotMode',Object.entries(modeLabels)
          .map(([mode,label])=>option(mode,label,data.settings.defaultNewBotMode)).join('')) + '</section>';
      savedGrants(body,call,action);
      body.querySelector('[name=judge]').onchange = action((e) => call('setJudge', e.target.value));
      body.querySelector('[name=defaultNewBotMode]').onchange = action(async e => {
        await call('setDefaultNewBotMode', e.target.value);
        await refresh();
      });
      return;
    }
    const c = data.connections.find((x) => x.id === connectionId) || {};
    const preset = data.providers.find((p) => p.id === providerId && p.engine === engineId);
    const ready = (x, p) =>
      typeof x?.ready === 'boolean'
        ? x.ready
        : !!x?.maskedKey || (x?.credentialSource === 'env' && p?.environmentAvailable);
    const readyConnections = data.connections.filter((x) =>
      ready(
        x,
        data.providers.find((p) => p.id === x.builtin && p.engine === x.engine)
      )
    );
    const configured = readyConnections.length;
    const custom = data.connections.filter((x) => !x.builtin);
    body.innerHTML =
      '<div class="provider-stats">' +
      [
        ['已配置', configured + ' 个连接'],
        ['默认供应商', readyConnections[0]?.name || '未设置'],
        ['自定义供应商', custom.length + ' 个'],
        ['凭据存储', '本机 auth.json'],
      ]
        .map(([k, v]) => '<div><small>' + k + '</small><b>' + esc(v) + '</b></div>')
        .join('') +
      '</div><div class="provider-toolbar"><input type="search" id="providerSearch" placeholder="搜索供应商或模型" aria-label="搜索供应商或模型"><button id="addCustom" class="soft">＋ 添加自定义供应商</button></div>' +
      '<div id="newProvider"></div><div id="connectionList"></div><p id="noProviders" hidden>没有匹配的供应商或模型</p>';
    const list = $('connectionList');
    let inline;
    function group(label, rows) {
      if (!rows.length) return;
      const section = document.createElement('section');
      section.className = 'provider-section';
      const heading = document.createElement('h3');
      heading.textContent = label + '　' + rows.length;
      const grid = document.createElement('div');
      grid.className = 'provider-grid';
      section.append(heading, grid);
      list.append(section);
      for (const { p, x } of rows) {
        const card = document.createElement('article');
        const valid = ready(x, p),
          isDefault = valid && x && x.id === readyConnections.find(c => c.engine === x.engine)?.id;
        const model = x?.model || p.defaultModel || p.models[0];
        card.className =
          'provider-card' + (valid ? ' configured' : '') + (isDefault ? ' default-provider' : '');
        card.dataset.provider = p?.id || 'custom';
        card.dataset.search = [p?.id, p?.name, x?.name, model, ...(p?.models || [])]
          .join(' ')
          .toLowerCase();
        const title = x?.name || p.name;
        const source = x?.maskedKey
          ? 'KBot 本机凭据'
          : x?.credentialSource === 'env'
            ? p?.environmentAvailable
              ? '环境变量'
              : '环境变量当前不可用'
            : '未配置';
        const details = [
          ['环境变量', p?.apiKeyEnv || '—'],
          ['密钥来源', source],
          ['默认模型', model],
          ['服务地址', x?.baseUrl || p.baseUrl],
        ];
        card.innerHTML =
          '<div class="provider-head"><span class="provider-symbol" aria-hidden="true">' +
          (valid ? '✓' : '☁') +
          '</span><div><strong>' +
          esc(title) +
          '</strong>' +
          (isDefault ? ' <small class="provider-badge">默认</small>' : '') +
          '<small>' +
          esc(p?.id || '自定义') +
          '　·　' +
          esc(x?.protocol || p.protocol) +
          '</small></div>' +
          '<span class="provider-state">' +
          (valid ? '已配置' : '无密钥') +
          '</span></div><dl>' +
          details.map(([k, v]) => '<dt>' + k + '</dt><dd>' + esc(v) + '</dd>').join('') +
          '</dl>';
        const actions = document.createElement('div');
        actions.className = 'provider-actions';
        const result = document.createElement('small');
        result.setAttribute('role', 'status');
        card.append(actions, result);
        const add = (label, fn) => {
          const el = document.createElement('button');
          el.type = 'button';
          el.textContent = label;
          el.onclick = action(fn);
          actions.append(el);
          return el;
        };
        const edit = () => {
          connectionId = x?.id;
          engineId = p?.engine || x.engine;
          providerId = p?.id || 'custom';
          draw();
          $('connectionForm').elements.apiKey.focus({ preventScroll: true });
          $('connectionForm').closest('article')?.scrollIntoView({ block: 'nearest' });
        };
        const keyButton = add(valid ? '更新密钥' : '添加密钥', edit);
        keyButton.className = 'key-action';
        if (x && !p) add('编辑连接', edit);
        if (valid)
          add('测试连接', async (e) => {
            const button = e.currentTarget;
            button.disabled = true;
            const start = performance.now();
            result.textContent = '正在测试…';
            try {
              result.textContent =
                (await call('testConnection', x.id)) +
                ' · ' +
                Math.round(performance.now() - start) +
                ' ms';
            } catch (err) {
              result.textContent = err.message;
            } finally {
              button.disabled = false;
            }
          });
        if (x && valid && !isDefault)
          add('设为默认', async () => {
            await call('setDefaultConnection', x.id);
            await refresh();
            draw();
          });
        if (p?.environmentAvailable && x?.credentialSource !== 'env')
          add('使用环境变量', async () => {
            const apply = async () => {
              await call('saveConnection', {
                builtin: p.id, engine: p.engine,
                id: x?.id,
                model,
                useEnvironment: true,
              });
              await refresh();
              if (firstRun) close();
              else draw();
            };
            if (x?.maskedKey)
              confirmAction('改用环境变量', '保存的密钥将由 ' + p.apiKeyEnv + ' 替代。', apply);
            else await apply();
          });
        if (x?.maskedKey || x?.credentialSource === 'env')
          add('移除密钥', () =>
            confirmAction(
              '移除 ' + title + ' 的密钥',
              '此连接和 Bot 的模型选择会保留，重新配置凭据后即可使用。',
              async () => {
                await call('removeKey', x.id);
                await refresh();
                providerId = connectionId = null;
                draw();
              }
            )
          );
        if (x && !p)
          add('删除供应商', () =>
            confirmAction('删除 ' + title, '将删除此自定义连接及其凭据。', async () => {
              await call('removeConnection', x.id);
              await refresh();
              providerId = connectionId = null;
              draw();
            })
          );
        if (providerId && (x ? x.id === connectionId : p.id === providerId && p.engine === engineId && !connectionId)) {
          actions.hidden = true;
          inline = document.createElement('div');
          inline.className = 'inline-provider-editor';
          card.append(inline);
        }
        grid.append(card);
      }
    }
    group(
      '内置供应商',
      data.providers.flatMap((p) => {
        const saved = data.connections.filter((x) => x.builtin === p.id && x.engine === p.engine);
        return (saved.length ? saved : [null]).map((x) => ({ p, x }));
      })
    );
    group(
      '自定义供应商',
      custom.map((x) => ({ x }))
    );
    function filter() {
      let found = false;
      for (const section of list.children) {
        let matches = false;
        for (const card of section.querySelectorAll('article')) {
          card.hidden = !card.dataset.search.includes(query.trim().toLowerCase());
          if (!card.hidden) matches = true;
        }
        section.hidden = !matches;
        if (matches) found = true;
      }
      $('noProviders').hidden = found;
    }
    $('providerSearch').value = query;
    $('providerSearch').oninput = (e) => {
      query = e.target.value;
      filter();
    };
    filter();
    $('addCustom').onclick = () => {
      providerId = 'custom'; engineId = 'kodax';
      connectionId = null;
      draw();
      $('connectionForm').elements.namedItem('name').focus();
    };
    if (!providerId) return;
    const editor = inline || $('newProvider');
    editor.innerHTML =
      '<div class="provider-heading"><h3>' +
      esc(preset?.name || (c.id ? '编辑自定义供应商' : '添加自定义供应商')) +
      '</h3><button id="closeEditor" aria-label="收起配置">×</button></div><form id="connectionForm">' +
      (!preset && !c.id && data.engines.filter(e => e.capabilities.providerManaged).length > 1
        ? select('执行引擎', 'engine', data.engines.filter(e => e.capabilities.providerManaged)
            .map(e => option(e.id, e.name, engineId)).join('')) : '') +
      (preset
        ? select(
            '默认模型',
            'model',
            [...new Set([c.model || preset.defaultModel, ...preset.models])]
              .filter(Boolean)
              .map((m) => option(m, m, c.model || preset.defaultModel))
              .join('')
          )
        : field('连接名称', 'name', c.name) +
          select(
            '协议',
            'protocol',
            option('openai', 'OpenAI Compatible', c.protocol) +
              option('anthropic', 'Anthropic Compatible', c.protocol)
          ) +
          field('服务地址', 'baseUrl', c.baseUrl) +
          field('模型 ID', 'model', c.model) +
          '<label><input type="checkbox" name="imageInput" ' +
          (c.imageInput ? 'checked' : '') +
          '>此模型支持图片输入</label><label><input type="checkbox" name="reasoning" ' +
          (c.reasoning ? 'checked' : '') + '>此端点支持推理强度（medium）</label>') +
      field('API Key' + (c.maskedKey ? '（已保存，留空沿用）' : ''), 'apiKey', '', 'password') +
      '<button type="button" id="revealKey" aria-pressed="false">显示输入的密钥</button><p role="status" id="probeResult"></p><div class="actions">' +
      (c.id ? '<button type="button" id="removeConnection">移除配置</button>' : '') +
      '<button type="button" class="soft" id="probe">测试连接</button><button class="primary" id="saveConnection">' +
      (preset ? '保存密钥' : '保存连接') +
      '</button></div></form>';
    $('closeEditor').onclick = () => {
      providerId = connectionId = null;
      draw();
      $('providerSearch').focus();
    };
    const form = $('connectionForm');
    form.elements.apiKey.placeholder = '粘贴 API Key';
    $('revealKey').onclick = (e) => {
      const input = form.elements.apiKey;
      input.type = input.type === 'password' ? 'text' : 'password';
      e.currentTarget.setAttribute('aria-pressed', String(input.type === 'text'));
      e.currentTarget.textContent = input.type === 'text' ? '隐藏输入的密钥' : '显示输入的密钥';
    };
    form.onkeydown = (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        e.preventDefault();
        $('closeEditor').click();
      }
    };
    const values = () => ({
      ...Object.fromEntries(new FormData(form)),
      id: c.id,
      builtin: preset?.id, engine: form.elements.engine?.value || preset?.engine || c.engine || engineId,
      imageInput: form.elements.imageInput?.checked === true,
      reasoning: form.elements.reasoning?.checked === true,
      provider: 'custom',
    });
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
        else {
          providerId = connectionId = null;
          draw();
        }
        notice('模型连接已保存');
      } catch (err) {
        if (token === revision) $('probeResult').textContent = err.message;
      } finally {
        submit.disabled = false;
      }
    });
    if (c.id)
      $('removeConnection').onclick = () =>
        confirmAction('移除连接', c.name, async () => {
          await call('removeConnection', c.id);
          await refresh();
          connectionId = providerId = null;
          draw();
        });
  }
  $('returnChat').onclick = close;
  $('usagePage').onclick = $('usageTab').onclick = () => { section='usage'; draw(); };
  $('backupTab').onclick = () => { section='backup'; draw(); };
  $('compactionTab').onclick = () => { section='compaction'; draw(); };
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
