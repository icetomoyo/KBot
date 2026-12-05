import {avatarStudio,portrait,randomLook} from './avatar-studio.js';
import {focusHeaderAction} from './header-actions.js';
import {capabilityPage} from './capability-page.js';
import {savedGrants} from './saved-grants.js';
import {size} from './usage-settings.js';
import {shapes,colors} from './bot-avatar/appearance.js';
import { filePanel } from './file-views.js';
import {recoveryActions,reviewDescription} from './duty-recovery.js';
import { dutyTrigger, nextDutyRun } from './duty-schedule.mjs';
import { $, esc, call, state, selected, narrow, motion, drafts, action, notice, byId, current, avatar, chart, controls, field, area, select, option, botConnection, skillsOf } from "./view-elements.js";
export function profilePanel({forms,refresh,switchChat,clearComposer,openSettings,previewFile,recommendCapabilities}) {
  let panelMode='', inspecting, drawerOpener, stopFiles, revealPaths;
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
  const dialog=$('profileDialog'), aside=document.querySelector('aside');
  let signature='',capFilters={};
  const isConfig=()=>!!panelMode && !['files','restore'].includes(panelMode);
  const descriptions={
    profile:'设置同事的身份、外观和职责。', model:'选择执行模型与工具使用权限。', capabilities:'为这位同事选择可以使用的工具与技能。',
    jobs:'管理触发时间、回报和执行状态。', memories:'查看或调整跨会话保留的工作偏好。',studio:'选择造型与配色，预览不同工作状态。'
  };
  function suspend(page){if(dialog.open)dialog.close();openSettings(page);}
  function panel(mode,id,reveal=[]){
    if(!panelMode && mode) drawerOpener=document.activeElement;
    $('configFeedback').hidden=true;
    if(mode!=='capabilities' || id!==inspecting)capFilters={};
    panelMode=mode;stopFiles?.();stopFiles=undefined;signature='';revealPaths=reveal;
    inspecting=(mode!=='files' && id) || (current()?.kind==='direct'?selected:undefined);
    $('chatFiles').setAttribute('aria-pressed',String(mode==='files'));
    const host=isConfig()?dialog:aside;
    if(!isConfig() && dialog.open)dialog.close();
    host.append($('panel'),$('profileActions'));
    aside.hidden=!mode || isConfig();
    $('profileActions').hidden=true;
    if(mode){
      drawPanel();
      if(isConfig() && !dialog.open)dialog.showModal();
      drawerFocus();
      if(isConfig()) dialog.querySelector('[aria-current=page]')?.focus();
      else $('dismiss').focus();
    }else{
      $('panel').replaceChildren();drawerFocus();
      if (drawerOpener?.isConnected && drawerOpener.getClientRects().length) drawerOpener.focus();
      else focusHeaderAction($('profile'));
    }
  }
  function resume(){
    aside.hidden=!panelMode || isConfig();
    if(isConfig() && !dialog.open)dialog.showModal();
  }
  dialog.oncancel=e=>{e.preventDefault();panel('');};
  function chatOperations(c) {
    const ops=[['清空当前对话',()=>confirmAction('清空 '+c.title+' 的对话记录','清除聊天记录并保留磁盘文件与长期职责。',async()=>{
      await call('clearChat',c.id);
      drafts.delete(c.id);
      if(selected===c.id)clearComposer();
    })]];
    const closeTarget=()=>{if(panelMode && selected===c.id)panel('');};
    if(c.kind==='group') ops.push(['删除群聊',()=>confirmAction('删除 '+c.title,'删除群聊记录及群职责，保留磁盘文件。',async()=>{
      await call('deleteGroup',c.id);closeTarget();
    })]);
    else if(c.id!=='kbot') ops.push(['归档同事',()=>confirmAction('归档 '+c.title,'保留私聊记录并暂停职责。',async()=>{
      await call('archiveBot',c.id);closeTarget();
    })]);
    return ops;
  }
  async function restore(id) {
    const receipt=await call('restoreBot',id);
    await refresh();
    if(!receipt)return;
    const groups=receipt.previousGroups.map(g=>g.title).join('、');
    modal('已恢复 '+receipt.name,'<p>'+receipt.pausedDutyCount+' 项长期职责仍处于暂停状态，可在资料页重新启用。</p>'+
      (groups?'<p>归档前曾加入 '+esc(groups)+'。如需返回，请重新加入这些群。</p>':''),
      ()=>{panel('');switchChat(id);},'打开私聊');
  }
  function archivedPeers(shell) {
    if(!state.archived.length){panel('');return;}
    const key=JSON.stringify(state.archived);
    if(signature===key)return;
    signature=key;
    shell.replaceChildren();
    for(const peer of state.archived) {
      const card=document.createElement('section');card.className='config-card';
      const title=document.createElement('header');
      title.append(portrait(peer.id,peer,38),document.createTextNode(peer.name));
      card.append(title);
      const row=controls(card);
      row.line(peer.role || '尚未设置职责');
      row.line((peer.archivedAt?'归档于 '+new Date(peer.archivedAt).toLocaleString():'归档时间未知')+' · '+peer.messageCount+' 条私聊消息');
      const usage=document.createElement('p');usage.textContent='正在估算工作区占用…';card.append(usage);
      call('archivedWorkspaceBytes',peer.id).then(bytes=>{usage.textContent='工作区约 '+size(bytes);},
        ()=>{usage.textContent='工作区占用暂不可用';});
      row.button('查看记录',()=>{panel('');switchChat(peer.id);});
      row.button('恢复 '+peer.name,()=>restore(peer.id));
      row.button('永久删除',()=>modal('永久删除 '+peer.name+'？',
        '<p>将永久清除该同事的资料、私聊记录、记忆、长期职责与能力配置。群聊历史发言和团队用量统计会保留。此操作无法撤销。</p>'+
        '<label><input type="checkbox" name="deleteWorkspace"> 同时删除本机工作区目录（bots/'+esc(peer.id)+'/）</label>',
        async values=>{
          const result=await call('deleteBot',{id:peer.id,deleteWorkspace:values.deleteWorkspace==='on'});
          drafts.delete(peer.id);
          notice(result.warning || '已永久删除 '+result.name);
        },'确认永久删除'));
      shell.append(card);
    }
  }
  dialog.onclick=e=>{if(e.target===dialog){const r=dialog.getBoundingClientRect();if(e.clientX<r.left || e.clientX>=r.right || e.clientY<r.top || e.clientY>=r.bottom)panel('');}};
  function drawPanel(){
    if(!panelMode)return;
    if(panelMode==='files' && stopFiles)return;
    const shell=$('panel'),c=current(),b=byId(inspecting);
    if(!c)return;
    if(panelMode==='files' || panelMode==='restore'){
      $('profileActions').hidden=true;
      $('panelTitle').textContent=panelMode==='files'?(c.kind==='direct'?'工作区与会话文件':'群聊文件'):'已归档同事';
      if(panelMode==='files'){shell.replaceChildren();stopFiles=filePanel(shell,c.id,previewFile,revealPaths);}
      else archivedPeers(shell);
      return;
    }
    const duties=state.profileDuties.filter(d=>b?d.bot===b.id:d.chat===c.id);
    const skills=b?skillsOf(b.id):[];
    const mcp=b?state.enabledMcp[b.id]||[]:[], enabled=b?state.enabledSkills[b.id]||[]:[];
    const count=b?state.memoryStats?.[b.id]?.count||0:0;
    const identityFields=b?[b.id,b.name,b.role,b.engine,b.connection,b.model,b.mode,b.effort,b.avatarShape,b.avatarColor]:[c.title,c.members,c.owner,c.charter];
    const connectionState=state.connections.map(x=>[x.id,x.name,x.model,x.ready,x.credentialSource,x.maskedKey]);
    const currentSignature=JSON.stringify([panelMode,identityFields,connectionState,duties,panelMode==='jobs' && duties.filter(d=>d.state==='待核对' && state.busyChats.includes(d.chat)).map(d=>d.id),mcp,enabled,skills,state.integrations.servers,state.memoryStats?.[b?.id]]);
    if(signature===currentSignature)return;
    signature=currentSignature;
    const look=b && {...b,...profileDrafts.get(b.id)};
    shell.replaceChildren();$('profileActions').hidden=true;
    const nav=document.createElement('div');nav.className='config-nav';
    const identity=document.createElement('div');identity.className='identity';
    if(b){
      const edit=controls(identity).button('',()=>panel('studio',b.id));edit.className='hero-edit';edit.setAttribute('aria-label','打开形象工作室');
      edit.append(portrait(b.id,look,56));
    }else identity.append(chart(c,56,'config-group'));
    const title=document.createElement('div');title.innerHTML='<strong>'+esc(b?b.name:c.title)+'</strong><small>'+esc(b?(b.id==='kbot'?'常驻主 Bot':'具名同事'):c.members.length+' 位成员')+'</small>';identity.append(title);nav.append(identity);
    if(b){
      const pills=document.createElement('div');pills.className='hero-stats';nav.append(pills);
      for(const label of [shapes[look.avatarShape]+' · '+colors[look.avatarColor],b.model||botConnection(b)?.model||'跟随默认模型','MCP '+mcp.length+'/'+Object.keys(state.integrations.servers||{}).length,'技能 '+enabled.length+'/'+skills.length]){
        const pill=document.createElement('span');pill.textContent=label;pill.title=label;pills.append(pill);
      }
    }
    const navigation=document.createElement('nav');navigation.setAttribute('aria-label','配置分区');nav.append(navigation);
    const tabs=b?[['profile','资料与外观'],['model','模型与权限'],['capabilities','能力（MCP & 技能）',mcp.length+enabled.length],['jobs','长期职责',duties.length],['memories','记忆',count]]:[['profile','群聊与成员',c.members.length],['jobs','长期职责',duties.length]];
    for(const [key,label,n] of tabs){const tab=controls(navigation).button(label,()=>panel(key,inspecting));
      if(key===panelMode || (panelMode==='studio' && key==='profile'))tab.setAttribute('aria-current','page');
      if(n!=null){const badge=document.createElement('small');badge.textContent=n;tab.append(badge);}}
    const main=document.createElement('div');main.className='config-main';
    const top=document.createElement('header');top.className='config-header';
    const heading=panelMode==='studio'?'形象工作室':tabs.find(t=>t[0]===panelMode)?.[1];
    top.innerHTML='<div><h2 id="configTitle">'+esc(heading||'资料')+'</h2><p>'+esc(!b && panelMode==='profile'?'查看成员，管理群名与会话。':descriptions[panelMode])+'</p></div>';
    const close=controls(top).button('×',()=>panel(''));close.id='configClose';close.setAttribute('aria-label','关闭设置');
    const p=document.createElement('div');p.className='config-content';main.append(top,p);shell.append(nav,main);
    const {button,line}=controls(p);
    if(panelMode==='studio'){
      avatarStudio(p,b,look,state.bots,patch=>{const draft={...profileDrafts.get(b.id),...patch};profileDrafts.set(b.id,draft);},()=>panel('profile',b.id));
      return;
    }
    if(panelMode==='capabilities'){
      capabilityPage(p,b,state,refresh,recommendCapabilities,()=>suspend('extensions'),capFilters);
      p.scrollTop=scroll;
      if(focusSwitch)p.querySelector('[role=switch][aria-label="'+CSS.escape(focusSwitch)+'"]')?.focus({preventScroll:true});
      else if(priorFocus?.type==='search')p.querySelector('input').focus({preventScroll:true});
      return;
    }
    if(panelMode==='profile' || panelMode==='model'){
      if(b){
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
        form.dataset.page=panelMode;
        form.innerHTML =
          '<section class="config-card role-card"><h3>角色与定位</h3>' +
          field('名字', 'name', values.name) +
          area('职责', 'role', values.role) +
          '<input type="hidden" name="avatarShape" value="'+esc(values.avatarShape)+'"><input type="hidden" name="avatarColor" value="'+esc(values.avatarColor)+'">' +
          '</section><section class="config-card model-card"><h3>模型配置</h3>' +
          '<p class="bot-model-note">此设置用于这位 Bot 的所有私聊、群聊和长期职责。</p>' +
          '<div class="config-model-grid">'+botModelFields(values)+'</div>' +
          '<button type="button" id="manageModels">管理模型连接　↗</button>' +
          '</section><section class="config-card mode-card"><h3>工具权限模式</h3><div role="radiogroup" aria-label="工具权限模式" class="mode-options">'+
          Object.entries({'ask-on-write':'写入需确认','auto[llm]':'自动判断','full-access':'完全访问'}).map(([key,label])=>'<label><input type="radio" role="radio" name="mode" value="'+esc(key)+'" '+(values.mode===key?'checked':'')+'><strong>'+esc(label)+'</strong><small>'+esc({'ask-on-write':'修改文件等操作需你确认。','auto[llm]':'由策略判断是否需要确认。','full-access':'按任务执行读写和命令。'}[key]||'由模型评估操作后决定。')+'</small></label>').join('')+'</div></section>';
        const summary=document.createElement('section');summary.className='appearance-summary config-card';
        summary.innerHTML='<span data-portrait-preview></span><strong></strong>';
        function summaryLook(){
          const look={avatarShape:form.elements.avatarShape.value,avatarColor:form.elements.avatarColor.value};
          summary.querySelector('[data-portrait-preview]').replaceChildren(portrait(b.id,look,46,'logo',true));
          summary.querySelector('strong').textContent=shapes[look.avatarShape]+' · '+colors[look.avatarColor];
        }
        summaryLook();form.prepend(summary);
        controls(summary).button('🎲 随机',()=>{for(const [k,v] of Object.entries(randomLook(b,state.bots)))form.elements[k].value=v;summaryLook();dirty();}).type='button';
        controls(summary).button('更换形象',()=>panel('studio',b.id)).type='button';
        bindBotModelFields(form,values.model);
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
          $('profileActions').hidden = !changed;
          $('saveProfile').disabled = !changed;
          $('discardProfile').hidden = !changed;
        }
        form.oninput = form.onchange = dirty;
        dirty();
        $('discardProfile').onclick = () => {
          profileDrafts.delete(b.id);
          signature='';drawPanel();
          $('configClose').focus();
        };
        $('manageModels').onclick = () => {
          dirty();
          suspend();
        };
        form.onsubmit = action(async (e) => {
          e.preventDefault();
          dirty();
          if (!profileDrafts.has(b.id)) return;
          $('saveProfile').disabled = true;
          try {
            await call('saveBot', {id:b.id,edits:profileDrafts.get(b.id)});
            profileDrafts.delete(b.id);
            await refresh();
            if (['model','profile'].includes(panelMode) && inspecting===b.id){signature='';drawPanel();}
            notice('已保存 ' + byId(b.id).name + ' 的设置');
          } catch (err) {
            dirty();
            throw err;
          }
        });
        if (panelMode==='model' && (!b.engine || b.engine==='kodax')) savedGrants(p,call,action,b.id);
      } else {
        const members=document.createElement('section');members.className='config-card';members.innerHTML='<h3>群成员</h3>';p.append(members);
        for(const id of c.members) {
          const member=controls(members).button(byId(id).name,()=>panel('profile',id));
          if(id===c.owner) {
            const badge=document.createElement('span');
            badge.className='group-owner-badge'; badge.textContent='群主'; member.append(badge);
          }
        }
        controls(members).button('编辑群名与成员',()=>groupEditor(c));
      }
      if(panelMode==='profile' && (!b || c.kind==='direct')){
        const ops=document.createElement('details');ops.className='config-card';ops.innerHTML='<summary>会话与归档操作</summary>';p.append(ops);
        const actions=controls(ops);
        for(const [label,run] of chatOperations(c))actions.button(label,run);
      }
    }
    if (panelMode === 'memories' && b) {
      const entries=document.createElement('section');
      const editMemory=(item={})=>{
        modal(item.topic?'编辑记忆':'添加记忆',field('主题','topic',item.topic)+area('内容','content',item.content),
          v=>call('saveMemory',{bot:b.id,...v}));
        if(item.topic) $('form').elements.topic.readOnly=true;
      };
      button('＋ 添加记忆',()=>editMemory());p.append(entries);
      action(async()=>{
        const items=await call('listMemories',b.id);
        if(!entries.isConnected) return;
        const row=controls(entries);
        if(!items.length) row.line('还没有记忆条目');
        for(const item of items){
          const card=document.createElement('article');card.className='config-card';entries.append(card);
          const row=controls(card),title=document.createElement('h3');title.textContent=item.topic;card.append(title);row.line(item.content);
          row.button('编辑 '+item.topic,()=>editMemory(item));
          row.button('删除 '+item.topic,()=>confirmAction('删除记忆',item.topic,()=>call('deleteMemory',{bot:b.id,topic:item.topic})));
        }
      })();
    }
    if (panelMode === 'jobs') {
      button('＋ 新增职责',()=>dutyEditor(inspecting));
      for(const d of duties){
        const card=document.createElement('article');card.className='config-card';p.append(card);
        const header=document.createElement('header');card.append(header);
        const title=document.createElement('h3');title.textContent=d.goal;header.append(title);
        const badge=document.createElement('small');badge.textContent=d.state;header.append(badge);
        if(d.state==='待核对'){
          badge.className='duty-review-badge';
          controls(card).line(reviewDescription(d));
          recoveryActions(card,d,state.busyChats.includes(d.chat),refresh);
        }else{
          const toggle=controls(header).button(d.enabled?'暂停':'恢复',async()=>{await call('toggleDuty',{id:d.id,enabled:!d.enabled});notice('职责状态已更新');await refresh();});
          toggle.setAttribute('role','switch');toggle.setAttribute('aria-checked',String(!!d.enabled));
        }
        const row=controls(card);
        row.line([dutyTrigger(d),nextDutyRun(d),'回报至 '+(state.chats.find(c=>c.id===d.chat)?.title||byId(d.bot)?.name)].filter(Boolean).join(' · '));
        row.button('编辑职责',()=>dutyEditor(d.bot,d));
        if(d.state!=='待核对')row.button('立即试跑一次',async()=>{await call('runDuty',d.id);notice('本次试跑已完成');});
        row.button('删除职责',()=>confirmAction('删除职责',d.goal,()=>call('deleteDuty',d.id)));
      }
    }
  }
  return { panel, drawPanel, drawerFocus,resume,restore,chatOperations, get mode(){return panelMode;} };
}
