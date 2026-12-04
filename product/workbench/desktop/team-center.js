import { grantChoices } from './grant-choices.mjs';
import { $, action, call, notice, state, modeLabels } from './view-elements.js';
import {showPlan} from './work-plan.js';
import {visibleSteps} from './work-progress.js';

const labels={pending:'待确认',suggestion:'建议',running:'运行中'};
const time=value=>value ? new Date(value).toLocaleString([], {month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'}) : '';
const elapsed=ms=>ms<60000?Math.max(0,Math.floor(ms/1000))+' 秒':Math.floor(ms/60000)+' 分钟';
const element=(tag,text)=>{const e=document.createElement(tag);if(text!=null)e.textContent=text;return e;};

export function teamCenter({switchChat,hideInspector,refresh}) {
  const center=$('teamCenter'), content=$('teamCenterContent'), launcher=$('openTeamCenter');
  let revision=0, timer, ticker;
  const busy=new Set(), sections=[], choices=new Map();
  function badges(counts={}) {
    for(const [key,id] of [['pending','teamPendingCount'],['running','teamRunningCount'],['suggestion','teamSuggestionCount']]) {
      const count=counts[key+'Count'] || 0, badge=$(id);
      badge.hidden=!count;
      badge.textContent=count;
      badge.title=labels[key]+' '+count;
      badge.setAttribute('aria-label',badge.title);
    }
  }
  function close() {
    if(center.hidden) return;
    revision++;
    clearTimeout(timer); timer=null;
    clearInterval(ticker);
    choices.clear();
    center.hidden=true;
    launcher.setAttribute('aria-pressed','false');
    $('workspace').hidden=false;
  }
  function updateClock() {
    for(const item of content.querySelectorAll('[data-started]')) item.textContent='已用 '+elapsed(Date.now()-Number(item.dataset.started));
  }
  function section(id,title,empty) {
    const group=element('section'), rows=element('div'), hint=element('p',empty);
    group.dataset.section=id;
    hint.className='team-empty';
    group.append(element('h2',title), rows, hint);
    content.append(group);
    return {rows,hint};
  }
  function renderRow(kind,row,id,workingChats) {
    if(kind==='category') return element('h3',row.id);
    const el=element('article'), body=element('div'), buttons=element('div');
    el.dataset.kind=kind;el.dataset.id=id;buttons.className='team-actions';
    const button=(name,title,fn,disabled=false)=>{
      const btn=element('button',title), key=kind+'|'+id+'|'+name;
      btn.dataset.action=name;btn.disabled=disabled || busy.has(key);
      btn.onclick=action(async()=>{
        if(busy.has(key))return;
        busy.add(key);btn.disabled=true;
        try {await fn();} finally {
          busy.delete(key);
          if(btn.isConnected) btn.disabled=disabled;
          if(!center.hidden) await load();
        }
      });
      buttons.append(btn);
    };
    const cmd=(name,title,op,args,disabled)=>button(name,title,()=>call(op,args),disabled);
    let title,meta=[],extra;
    let chat=row.chat;
    if(kind==='pending') {
      title=row.label;
      const d=row.detail || {}, created=d.newBot;
      const details=[d.target,d.preview && (d.preview+(d.truncated?'\n…（仅展示开头）':'')),d.policyReason,
        created && [created.name,created.role,created.provider,created.model,modeLabels[created.mode]].filter(Boolean).join(' · ')].filter(Boolean);
      if(details.length) {
        extra=element('details');
        extra.append(element('summary','查看操作详情'),element('pre',details.join('\n')));
      }
      meta.push(time(row.createdAt));
      for (const {text,suggestionId} of grantChoices(row))
        cmd('grant',text,'decide',{chat,id:row.id,allow:true,suggestionId});
      cmd('allow','允许一次','decide',{chat,id:row.id,allow:true});
      cmd('deny','拒绝','decide',{chat,id:row.id,allow:false});
    } else if(kind==='suggestion') {
      title=row.topic;extra=element('p',row.body);meta.push(row.dutyGoal);
      for(const [name,choice] of [['accept','接受'],['ignore','忽略'],['reject','拒绝']])
        cmd(name,choice,'suggestion',{duty:row.duty,topic:row.topic,choice},choice==='接受' && workingChats.has(chat));
    } else if(kind==='running') {
      title=row.label || '正在工作';
      const helpers=row.participants.filter(id=>id!==row.bot).map(id=>state.bots.find(b=>b.id===id)?.name).filter(Boolean);
      if(helpers.length) meta.push('参与：'+helpers.join('、'));
      if(row.started) {extra=element('small');extra.dataset.started=row.started;}
      cmd('stop','停止','stop',{chat,turnId:row.turnId},row.phase==='stopping');
    } else if(kind==='queued') {
      title=row.preview || row.goal || '待办派单';
      meta.push(row.paused?'已暂停':row.state);
      if(row.queueId!=null) cmd('withdraw','撤回排队','removeQueued',{chat,id:row.queueId});
      else if(row.state==='待补件') chat=row.originChat || chat;
    } else if(kind==='duty') {
      title=row.goal;
      meta.push(row.category,row.state!==row.category && row.state,row.enabled && row.due && '下次 '+time(row.due));
      cmd('run','立即试跑','runDuty',row.id,workingChats.has(chat) || !['就绪','已暂停','待补查'].includes(row.state));
      cmd('toggle',row.enabled?'暂停':'启用','toggleDuty',{id:row.id,enabled:!row.enabled});
    } else {
      title=row.topic || row.summary || '后台任务';
      if(/失败|未完成|异常|中断/.test(row.state)) el.dataset.failed='true';
      if(row.summary && title!==row.summary) extra=element('p',row.summary);
      meta.push(row.state,time(row.ended),row.durationMs!=null && '耗时 '+elapsed(row.durationMs));
    }
    if(chat) button('open','打开会话',()=>switchChat(chat));
    body.append(element('strong',title),element('small',[...new Set([row.botName,row.chatTitle,...meta].filter(Boolean))].join(' · ')));
    if(extra) body.append(extra);
    if(kind==='running' && row.steps) {
      const details=element('details');
      details.open=choices.get(id) || false;
      details.ontoggle=()=>{if(details.isConnected) choices.set(id,details.open);};
      details.append(element('summary','工具步骤 · '+row.steps.length));
      const list=element('ol');
      for(const step of visibleSteps(row.steps))
        list.append(element('li',[step.label,step.target,step.status].filter(Boolean).join(' · ')));
      details.append(list);
      details.hidden=!row.steps.length;
      body.append(details);
      showPlan(details,{id,plan:row.plan},choices,{live:true});
    }
    el.append(body,buttons);
    return el;
  }
  function render(data) {
    const duties=[];
    for(const category of ['异常','启用','暂停']) {
      const rows=data.duties.filter(d=>d.category===category);
      if(rows.length) duties.push(['category',[{id:category}]],['duty',rows]);
    }
    const groups=[[['pending',data.pending],['suggestion',data.suggestions]],[['running',data.running],['queued',data.queued]],
      duties,[['recent',data.recentWork]]];
    const workingChats=new Set(data.running.map(row=>row.chat));
    groups.forEach((parts,index)=>{
      const {rows,hint}=sections[index], existing=new Map([...rows.children].map(el=>[el.dataset.key,el]));
      let i=0;
      for(const [kind,items] of parts) for(const row of items) {
        const id=row.id ?? row.turnId ?? JSON.stringify([row.duty,row.topic]);
        const key=JSON.stringify([kind,id]);
        const signature=JSON.stringify([row,['duty','suggestion'].includes(kind) && workingChats.has(row.chat)]);
        let el=existing.get(key);
        existing.delete(key);
        if(el?.teamSignature!==signature) {
          const replacement=renderRow(kind,row,id,workingChats);
          replacement.dataset.key=key;replacement.teamSignature=signature;
          if(el) el.replaceWith(replacement);
          el=replacement;
        }
        if(rows.children[i]!==el)rows.insertBefore(el,rows.children[i] || null);
        i++;
      }
      for(const stale of existing.values()) stale.remove();
      hint.hidden=i>0;
    });
    updateClock();
  }
  async function load() {
    if(center.hidden)return;
    const version=++revision;
    const data=await call('teamOverview');
    if(version===revision && !center.hidden) render(data);
  }
  function schedule() {
    if(!center.hidden && !timer) timer=setTimeout(()=>{timer=null;load().catch(e=>notice(e.message));},100);
  }
  function open() {
    if(!state || !center.hidden)return;
    hideInspector();
    $('workspace').hidden=true; center.hidden=false;
    launcher.setAttribute('aria-pressed','true');
    content.replaceChildren();
    sections.length=0;
    for (const args of [['pending','待处理','暂无待确认操作或职责建议。'],['active','运行中与排队','目前没有运行或排队的工作。'],
      ['duties','长期职责','还没有长期职责。'],['recent','近期后台记录','还没有已结束的后台工作。']]) sections.push(section(...args));
    ticker=setInterval(updateClock,1000);
    $('returnFromTeam').focus();
    return load();
  }
  launcher.onclick=action(open);
  $('returnFromTeam').onclick=action(async()=>{close();await refresh();if(center.hidden) launcher.focus();});
  return {visible:()=>!center.hidden,close,badges,schedule};
}
