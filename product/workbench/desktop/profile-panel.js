import { filePanel } from './file-views.js';
import { dutyTrigger, nextDutyRun } from './duty-schedule.mjs';
import { $, esc, call, state, selected, narrow, motion, drafts, action, notice, byId, current, avatar, chart, controls, field, area, select, option, modeLabels } from "./view-elements.js";
export function profilePanel({forms,refresh,clearComposer,openSettings,previewFile,listFiles}) {
  let panelMode='', inspecting, drawerOpener, refreshFiles, revealSupporting;
  const profileDrafts=new Map();
  const {modal,confirmAction,botModelFields,bindBotModelFields,groupEditor,dutyEditor}=forms;
  function drawerFocus() {
    const overlay =
      narrow.matches && !document.querySelector('aside').hidden && !$('workspace').hidden;
    $('workspace').inert = overlay;
    $('sidebar').inert = overlay;
    if (
      overlay &&
      !document.querySelector('aside').contains(document.activeElement) &&
      !$('modal').open &&
      !$('delivery').open && !$('imageViewer').open
    )
      $('dismiss').focus();
  }
  narrow.addEventListener('change', drawerFocus);
  motion.addEventListener('change', () => {
    if (state) refresh().catch(e => notice(e.message));
  });
  function clearDrawer() {
    $('profileActions').hidden = true;
    $('panel').replaceChildren();
  }
  function panel(mode, id, reveal=false) {
    if (!panelMode && mode) drawerOpener = document.activeElement;
    panelMode = mode;
    refreshFiles=undefined;
    revealSupporting=reveal;
    $('chatFiles').setAttribute('aria-pressed',String(mode==='files'));
    inspecting = (mode!=='files' && id) || (current()?.kind === 'direct' ? selected : undefined);
    clearDrawer();
    document.querySelector('aside').hidden = !mode;
    drawerFocus();
    if (mode) {
      drawPanel();
      $('dismiss').focus();
    } else if (drawerOpener?.isConnected) drawerOpener.focus();
    else $('profile').focus();
  }
  function drawPanel() {
    if(panelMode==='files' && refreshFiles) { refreshFiles(listFiles()); return; }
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
    identity.append(b ? avatar(b.id, 56, 'profile') : chart(c, 44, 'profile-group'));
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
      ['files','文件'],
    ].filter(([mode])=>!c.archived || mode==='files')) {
      const tab = controls(tabs).button(label, () => panel(mode, inspecting));
      tab.setAttribute('aria-pressed', String(panelMode === mode));
    }
    if (panelMode === 'files') {
      refreshFiles=filePanel(p,c.id,previewFile,revealSupporting);
      refreshFiles(listFiles());
    }
    if (panelMode === 'profile') {
      if (b) {
        const form = document.createElement('form');
        form.id = 'botForm';
        const saved = {
          name: b.name,
          role: b.role || '',
          avatarShape:b.avatarShape, avatarColor:b.avatarColor,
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
          forms.appearanceFields({...values,id:b.id}) +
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
        forms.bindAppearance(form,b.id);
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
          openSettings();
        };
        form.onsubmit = action(async (e) => {
          e.preventDefault();
          dirty();
          if (!profileDrafts.has(b.id)) return;
          $('saveProfile').disabled = true;
          try {
            const updates=read(), edits=profileDrafts.get(b.id);
            if (!Object.hasOwn(edits,'avatarShape')) delete updates.avatarShape;
            if (!Object.hasOwn(edits,'avatarColor')) delete updates.avatarColor;
            await call('saveBot', { ...updates, id: b.id });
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
              clearComposer();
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
        line([byId(d.bot)?.name,dutyTrigger(d),nextDutyRun(d)].filter(Boolean).join(' · '));
        button('编辑职责', () => dutyEditor(d.bot,d));
        button(d.enabled ? '暂停' : '恢复', () =>
          call('toggleDuty', { id: d.id, enabled: !d.enabled })
        );
        button('立即试跑一次', async () => {
          await call('runDuty', d.id);
          notice('本次试跑已完成');
        });
        button('删除职责', () => confirmAction('删除职责', d.goal, () => call('deleteDuty', d.id)));
      }
      button('＋ 添加职责', () => dutyEditor(inspecting));
    }
  }
  return { panel, drawPanel, drawerFocus, get mode(){return panelMode;} };
}
