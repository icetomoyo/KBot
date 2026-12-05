import {savedGrants} from './saved-grants.js';
import {dutyInterval} from './duty-schedule.mjs';
import {shapes,colors} from './bot-avatar/appearance.js';
import {createBotAvatar} from './bot-avatar/index.js';
import { directory, findTeam, resultLabel } from './team-search.mjs';
import { $, esc, call, state, selected, recentChats, current, byId, action, notice, botFace, chart, botConnection, botEngine, connectionReady, field, option, select, area, controls, modeLabels } from "./view-elements.js";
export function teamForms({refresh,switchChat,recommendCapabilities,hideComposer,openMessage,previewFile}) {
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
        if($('profileDialog').open)notice(title+'已完成');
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
  function providerOptions(current, engine = 'kodax') {
    const forEngine = state.connections.filter(c => c.engine === engine);
    const ready = forEngine.filter(connectionReady);
    const missing = current && forEngine.find(c => c.id === current && !connectionReady(c));
    return option('', '跟随工作台默认', current) +
      (missing ? '<option value="' + esc(missing.id) + '" selected disabled>' + esc(missing.name + '（无密钥，不可用）') + '</option>' : '') +
      ready.map(c => option(c.id, c.name, current)).join('');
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
      form.querySelector('[data-engine-status]').textContent = !managed
        ? adapter.status?.detail || ''
        : c && !connectionReady(c)
          ? (connection.value
            ? '此供应商未配置密钥，发送消息前请先补充密钥或改选其他供应商。'
            : '当前工作台还没有可用密钥的模型供应商，请先在模型设置中配置。')
          : '';
      const manage = form.querySelector('#manageModels');
      if (manage) manage.hidden = !managed;
      model.innerHTML = option('', '跟随默认' + (c ? ' · ' + c.model : ''), value) +
        (connection.value && c ? c.models.map(m => option(m, m, value)).join('') : '');
      model.disabled = !connection.value;
      const updateEfforts=()=>{const selected=effort.value;
        effort.innerHTML=['default',...(c?.efforts?.[model.value || c.model] ?? adapter.capabilities.reasoningEfforts ?? [])]
          .map(v=>option(v,effortLabels[v] || v,selected)).join('');};
      model.onchange=updateEfforts;updateEfforts();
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
  function appearanceFields(b) {
    const options = (items,value) => (b.id ? '' : option('', '团队自动分配', value)) +
      Object.entries(items).map(([key,label])=>option(key,label,value)).join('');
    return '<div class="appearance-fields"><span data-portrait-preview></span><div>' +
      select('头像形状','avatarShape',options(shapes,b.avatarShape)) +
      select('头像颜色','avatarColor',options(colors,b.avatarColor)) + '</div></div>';
  }
  function bindAppearance(form,id) {
    const slot=form.querySelector('[data-portrait-preview]');
    const {avatarShape,avatarColor}=form.elements;
    function preview() {
      if (!avatarShape.value || !avatarColor.value) { slot.replaceChildren(); return; }
      const appearance={shape:avatarShape.value,color:avatarColor.value};
      if (slot.firstElementChild) slot.firstElementChild.update(appearance);
      else slot.append(createBotAvatar({
        identity:id || 'preview',...appearance,...(id==='kbot' && {eyes:'round'}),size:48
      }));
    }
    avatarShape.onchange=avatarColor.onchange=preview;
    preview();
  }
  function botEditor(b = {}) {
    modal(
      b.id ? '编辑同事' : '添加同事',
      field('姓名', 'name', b.name) +
        area('职责', 'role', b.role) +
        appearanceFields(b) +
        botModelFields(b) +
        select(
          '工具权限',
          'mode',
          Object.keys(modeLabels)
            .map((m) => option(m, modeLabels[m], b.mode || state.settings.defaultNewBotMode))
            .join('')
        ),
      async (v) => {
        const id = await call('saveBot', { ...v, avatarShape:v.avatarShape || undefined,avatarColor:v.avatarColor || undefined, model: v.cliModel ?? v.model, id: b.id });
        if (!b.id) switchChat(id);
      }
    );
    bindBotModelFields($('form'), b.model);
    bindAppearance($('form'),b.id);
    if(b.id && (!b.engine || b.engine==='kodax'))savedGrants($('fields'),call,action,b.id);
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
    peers:()=>[...state.bots,...state.archived],
    call,openMessage,previewFile,notice,
    icon: (o) => o.kind === 'group' ? chart(o,36) : botFace(o.id,32),
    openChat: (id) => {
      if (!state.chats.some((c) => c.id === id)) { notice('这段对话已不可用'); return; }
      switchChat(id); $('input').focus();
    },
  });
  function openDirectory(kind) { hideComposer(); showDirectory(kind); }
  $('findChat').onclick = () => openDirectory();

  function groupEditor(group, query = '', resume) {
    const chosen = new Set(group?.members || []);
    let selectedOwner;
    const people = directoryBots();
    let limit = 24, cursor = 0;
    function collect() {
      for (const box of $('memberList').querySelectorAll('input')) {
        if (box.checked) chosen.add(box.value); else chosen.delete(box.value);
      }
    }
    function chips() {
      const owner=$('form').elements.owner;
      if(!chosen.has(selectedOwner)) selectedOwner=undefined;
      const auto=group && !chosen.has(group.owner);
      const fallback=chosen.has(group?.owner) ? group.owner : chosen.has('kbot') ? 'kbot' : [...chosen][0];
      owner.replaceChildren();
      if(auto) owner.add(new Option('自动继任',''));
      for(const id of chosen) owner.add(new Option(byId(id).name,id));
      owner.value=selectedOwner ?? (auto ? '' : fallback ?? '');
      owner.disabled=!chosen.size;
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
        '<fieldset><legend>成员</legend><input id="memberQuery" aria-label="搜索群成员" placeholder="搜名称、拼音或职责" autocomplete="off"><div id="memberChips"></div><div id="memberList"></div><button type="button" id="moreMembers">更多同事…</button></fieldset>' +
        select('群主','owner','') + area('群目标 / 群公告','charter',group?.charter),
      async (v) => {
        collect();
        const id = await call(group ? 'updateGroup' : 'createGroup', {
          id: group?.id, expected: group && {title:group.title,members:group.members,owner:group.owner,charter:group.charter},
          title:v.title,members:[...chosen],charter:v.charter,
          ...(chosen.has(selectedOwner) && {owner:selectedOwner}),
        });
        if (id !== selected) switchChat(id);
        else await refresh();
      }
    );
    $('form').elements.owner.onchange=e=>{selectedOwner=e.target.value || undefined;};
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
  function dutyEditor(inspecting,duty) {
    const c = current();
    modal(
      duty ? '编辑长期职责' : '添加长期职责',
      area('要持续做什么', 'goal',duty?.goal || '') +
        select(
          '负责人',
          'bot',
          (duty?[duty.bot]:c.members).map(id=>option(id,byId(id)?.name || '已归档同事',duty?.bot||inspecting)).join('')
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
        field(duty?'重新指定下次执行时间（可选）':'首次执行（可选）', 'firstAt', '', 'datetime-local') +
        '</div><div id="calendarFields">' +
        select('重复','frequency',option('daily','每日')+option('weekdays','工作日')+option('weekly','每周')) +
        select('星期','weekday',Array.from('日一二三四五六',(day,i)=>option(String(i),'星期'+day)).join('')) +
        field('本机时间','time','09:00','time') + '</div>' +
        select('错过时', 'missed', option('merge', '合并补查一次') + option('skip', '跳过')) +
        '<div id="watchFields">' +
        field('观察文件或目录（目录内最多 4 层、2048 项）', 'path') +
        '<button type="button" id="pick-duty">选择文件</button><button type="button" id="pick-duty-folder">选择目录</button></div>' +
        '<p id="dutySummary" role="status"></p>',
      (v) => {
        const input=duty?{id:duty.id}:{chat:selected,bot:v.bot};
        input.kind=v.kind;
        input.missed=v.missed;
        // The overview masks sensitive text. Preserve stored values when the user only edits the schedule.
        if(!duty || v.goal!==duty.goal) input.goal=v.goal;
        if(v.kind==='watch') {
          if(!duty || v.path!==duty.path) input.path=v.path;
        } else if(v.kind==='timer') {
          input.seconds=Number(v.interval)*Number(v.unit);
          input.firstAt=v.firstAt;
        } else {
          input.frequency=v.frequency;
          input.time=v.time;
          if(v.frequency==='weekly') input.weekday=Number(v.weekday);
        }
        return call(duty?'updateDuty':'createDuty',input);
      }
    );
    const f = $('form').elements;
    f.interval.step='any';
    if (duty) {
      f.bot.value=duty.bot; f.bot.disabled=true;
      f.kind.value=duty.kind; f.missed.value=duty.missed; f.path.value=duty.path;
      const interval=dutyInterval(duty.period);
      f.unit.value=String(interval.unit); f.interval.value=interval.value;
      const rule=JSON.parse(duty.calendar || '{}');
      if(rule.time) {f.frequency.value=rule.frequency; f.time.value=rule.time; f.weekday.value=rule.weekday??0;}
    }
    function summarize() {
      const timer = f.kind.value === 'timer';
      $('timerFields').hidden = !timer;
      const calendar = f.kind.value === 'schedule';
      $('watchFields').hidden = f.kind.value !== 'watch';
      $('calendarFields').hidden = !calendar;
      f.weekday.closest('label').hidden=f.frequency.value!=='weekly';
      $('dutySummary').textContent =
        f.bot.selectedOptions[0].textContent +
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
  function confirmAction(title, explain, fn) {
    modal(title, '<p>' + esc(explain) + '</p>', fn, '确认');
  }
  let lastInstall='';
  function drawIntegrations(container) {
    const bar=document.createElement('div');bar.className='config-tools';container.append(bar);
    if(lastInstall){const note=document.createElement('span');note.setAttribute('role','status');note.textContent=lastInstall;bar.append(note);}
    controls(bar).button('✨ 让主 Bot 为团队分配',()=>{lastInstall='';return recommendCapabilities();});
    for (const [section, title] of [
      ['servers', 'MCP 服务'],
      ['skills', '工作台已安装'],
    ]) {
      const block = document.createElement('section');
      block.className = 'integration-section';
      const header=document.createElement('header'), heading=document.createElement('h3');
      heading.textContent=title;
      const actions=document.createElement('div');
      actions.className='integration-actions';
      header.append(heading,actions);
      block.append(header);
      container.append(block);
      const {button}=controls(actions);
      const entries=section==='skills' ? (state.globalSkills || []).filter(s=>['workbench','legacy'].includes(s.source)).map(s=>[s.name,s]) :
        Object.entries(state.integrations.servers ?? {});
      if (!entries.length) controls(block).line(section==='skills' ? '可安装含 SKILL.md 的文件夹或 ZIP 压缩包。' : '可填写服务参数，或粘贴服务提供方的 MCP JSON 配置。');
      for (const [name, config] of entries) {
        const row=document.createElement('div'), info=document.createElement('div');
        row.className='integration-item';
        const label=document.createElement('strong'), detail=document.createElement('small');
        label.textContent=name;
        detail.textContent=section==='skills' ? config.description+' · '+config.entryPath : config.url || config.command;
        info.append(label,detail);
        row.append(info);
        const buttons=document.createElement('div');
        buttons.className='integration-actions';
        const actions=controls(buttons);
        if (section === 'servers') {
          actions.button('编辑 ' + name, () => editIntegration(section, name, config));
          const tools=document.createElement('small');
          info.append(tools);
          const list=async refresh=>{const {items}=await call('mcpTools',{server:name,refresh});
            tools.textContent=items.flatMap(s=>s.error || (s.tools||[]).map(t=>t.name)).join('、') || '暂无工具';};
          actions.button('查看工具',()=>list(false));actions.button('刷新工具',()=>list(true));
        }
        actions.button('移除 ' + name, () =>
          confirmAction('移除 ' + name, section === 'skills' ? '从工作台移除此技能。你选择的源文件夹或压缩包会保留。' : '将从本档案移除此配置。', () =>
            call('changeIntegration', { section, name, remove: true })
          )
        );
        row.append(buttons);
        block.append(row);
      }
      if (section === 'skills') {
        const install = zip => {
          modal(zip ? '从 ZIP 安装技能' : '从文件夹安装技能',
            field(zip ? 'ZIP 文件' : '包含 SKILL.md 的文件夹','source') +
            '<button type="button" id="pick-skill">浏览…</button><small>技能说明和配套文件会一起复制到本机工作台。</small>',
            async v=>{await call('installSkill',v.source.trim());lastInstall='已安装技能，可按职责分配。';notice(lastInstall);}, '安装');
          $('pick-skill').onclick = action(async () => {
            const path = zip ? await call('pickSkillZip') : (await call('pickFolder'))[0];
            if (path) $('form').elements.source.value=path;
          });
        };
        button('从文件夹安装技能',()=>install(false));
        button('从 ZIP 安装技能',()=>install(true));
        for(const [source,title] of [['shared','本机共享技能'],['project','项目技能']]) {
          const skills=(state.globalSkills || []).filter(s=>s.source===source);
          if(source==='project' && !skills.length) continue;
          const group=document.createElement('section'), titleEl=document.createElement('h3');
          group.className='integration-section'; titleEl.textContent=title; group.append(titleEl); container.append(group);
          if(source==='shared') {
            controls(group).line(state.sharedSkillsExist ? state.sharedSkillsDir : '尚未创建本机共享技能目录 ~/.agents/skills');
            controls(group).button('刷新',()=>call('refreshSkills'));
            if(state.sharedSkillsExist) controls(group).button('打开目录',()=>call('openSharedSkillsDir'));
          }
          for(const skill of skills) {
            const row=document.createElement('div'),name=document.createElement('strong'),detail=document.createElement('small');
            row.className='skill-setting';name.textContent=skill.name;detail.textContent=skill.description+' · '+skill.path;
            row.append(name,detail);group.append(row);
          }
        }
      } else {
        button('＋ 添加' + title, () => editIntegration(section));
        button('导入 MCP JSON',()=>modal('导入 MCP 服务',
          area('粘贴包含 mcpServers 的 JSON 配置','config') +
          '<small>可一次添加多个服务。请求头和环境变量存入本机凭据文件。</small>',
          v=>{
            let config;
            try { config=JSON.parse(v.config); } catch { throw Error('JSON 格式有误，请检查引号、逗号和括号。'); }
            return call('importMcp',config).then(()=>{lastInstall='已导入 MCP，团队成员可按需启用。';notice(lastInstall);});
          },'导入'));
      }
    }
  }
  function editIntegration(section, name = '', config) {
    const displayName = field('名称', 'name', name);
    const c = config || {},
      transport = c.type || (c.url ? 'http' : 'stdio');
    modal(
      name ? '编辑 MCP 服务' : '添加 MCP 服务',
      displayName +
        select(
          '连接方式',
          'transport',
          ['stdio','http', 'streamable-http', 'sse']
            .map((id) => option(id, ({stdio:'本机命令（stdio）',http:'远端 HTTP（自动协商）','streamable-http':'远端 Streamable HTTP',sse:'远端 SSE'})[id], transport))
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
        if(!name){lastInstall='已添加 MCP，可按职责分配。';notice(lastInstall);}
      }
    );
    const inputs = $('form').elements;
    inputs.namedItem('name').readOnly = Boolean(name);
    function addRow(key = '', value = '', saved = false) {
      const row = document.createElement('div');
      row.className = 'secret-row';
      row.innerHTML =
        '<input class="secret-name" aria-label="凭据名称" placeholder="名称"><input class="secret-value" type="password" autocomplete="new-password" aria-label="凭据值"><button type="button">移除</button>';
      row.querySelector('.secret-name').value = key;
      row.querySelector('.secret-value').value = value;
      row.querySelector('.secret-value').placeholder = saved ? '已保存 · 留空沿用' : '凭据值';
      row.querySelector('button').onclick = () => row.remove();
      $('secret-rows').append(row);
    }
    const drafts = new Map();
    let lastKind;
    function showFields() {
      const local = inputs.transport.value === 'stdio';
      $('remote-fields').hidden = local;
      $('stdio-fields').hidden = !local;
      $('secret-label').textContent = local ? '环境变量' : '请求头';
      const kind = local ? 'env' : 'headers';
      if (lastKind === kind) return;
      if (lastKind) drafts.set(lastKind,[...$('secret-rows').children].map(row => [
        row.querySelector('.secret-name').value,row.querySelector('.secret-value').value,
        row.querySelector('.secret-value').placeholder.startsWith('已保存')
      ]));
      lastKind=kind;
      $('secret-rows').replaceChildren();
      for(const args of drafts.get(kind) ?? Object.keys(c[kind] || {}).map(key=>[key,'',true])) addRow(...args);
    }
    inputs.transport.onchange = showFields;
    $('add-secret').onclick = () => addRow();
    showFields();
  }
  return { modal, confirmAction, botEditor, botModelFields, bindBotModelFields, appearanceFields, bindAppearance, providerOptions, directoryBots, groupEditor, openDirectory, dutyEditor, drawIntegrations };
}
