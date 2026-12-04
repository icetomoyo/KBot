import { grantChoices } from './grant-choices.mjs';
import { $, action, call, notice, state, modeLabels, botFace } from './view-elements.js';
import {showPlan} from './work-plan.js';
import {visibleSteps} from './work-progress.js';

const labels={pending:'待确认',suggestion:'建议',running:'运行中'};
const time=value=>value ? new Date(value).toLocaleString([], {month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'}) : '';
const elapsed=ms=>ms<60000?Math.max(0,Math.floor(ms/1000))+' 秒':Math.floor(ms/60000)+' 分钟';
const element=(tag,text)=>{const e=document.createElement(tag);if(text!=null)e.textContent=text;return e;};

const metrics=[
  ['pending','待我处理','clipboard-check'],['active','运行中','refresh-cw'],
  ['queued','排队中','layers'],['completed','今日已完成','circle-check']
];
function icon(name) {
  const ns='http://www.w3.org/2000/svg', svg=document.createElementNS(ns,'svg'), use=document.createElementNS(ns,'use');
  svg.setAttribute('class','ico');svg.setAttribute('aria-hidden','true');
  use.setAttribute('href','#team-icon-'+name);svg.append(use);return svg;
}
function shortGoal(goal) {
  const first=goal?.trim().split(/[。\n]/,1)[0] || '';
  return first.length>62 ? first.slice(0,61)+'…' : first;
}
export function teamCenter({switchChat,hideInspector,refresh,previewFile}) {
  const center=$('teamCenter'), content=$('teamCenterContent'), launcher=$('openTeamCenter');
  let revision=0, fileRevision=0, timer, ticker, day, showCompleted=false, filesDirty=false;
  const busy=new Set(), sections=new Map(), counts=new Map(), choices=new Map();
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
    revision++;fileRevision++;
    clearTimeout(timer); timer=null;
    clearInterval(ticker);
    choices.clear();showCompleted=false;filesDirty=false;
    center.hidden=true;content.replaceChildren();sections.clear();counts.clear();
    launcher.setAttribute('aria-pressed','false');
    $('workspace').hidden=false;
  }
  function updateClock() {
    for(const stamp of content.querySelectorAll('time[data-delivered]')) {
      const age=Date.now()-Number(stamp.dataset.delivered);
      const label=age>=0 && age<3600000 ? (age<60000?'刚刚':Math.floor(age/60000)+' 分钟前') : stamp.title;
      if(stamp.textContent!==label) stamp.textContent=label;
    }
    for(const item of content.querySelectorAll('[data-started]')) item.textContent='已用 '+elapsed(Date.now()-Number(item.dataset.started));
  }
  function section(parent,id,title,empty) {
    const group=element('section'), rows=element('div'), hint=element('p',empty);
    group.dataset.section=id;
    hint.className='team-empty';
    group.id='team-section-'+id;group.tabIndex=-1;
    group.setAttribute('aria-label',title);
    const heading=element('h2',title);
    if(id==='pending') heading.className='team-sr-only';
    group.append(heading, rows, hint);
    parent.append(group);
    sections.set(id,{group,rows,hint});
  }
  function renderRow(kind,row,id,workingChats) {
    if(kind==='file') {
      const file=element('button'), text=element('span');
      file.className='team-file';file.dataset.path=row.path;
      text.append(element('strong',row.name));
      if(row.botName || row.chatTitle) text.append(element('small',row.botName || row.chatTitle));
      file.append(icon('file-text'),text);
      if(row.stamp) {
        const stamp=element('time',time(row.stamp));
        stamp.dataset.delivered=row.stamp;stamp.title=time(row.stamp);
        stamp.dateTime=new Date(row.stamp).toISOString();file.append(stamp);
      }
      file.onclick=action(()=>previewFile(row.chat,row.path));
      return file;
    }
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
          else {
            const currentRow=[...content.querySelectorAll('[data-kind]')].find(item=>item.dataset.kind===kind && item.dataset.id===String(id));
            if(currentRow) currentRow.teamSignature=null;
          }
          if(!center.hidden) await load();
        }
      });
      buttons.append(btn);
    };
    const cmd=(name,title,op,args,disabled)=>button(name,title,()=>call(op,args),disabled);
    let title,meta=[],extra;
    let chat=row.chat;
    if(kind==='pending') {
      title=[row.botName,row.label].filter(Boolean).join(' · ');
      const d=row.detail || {}, created=d.newBot;
      const details=[d.target,d.preview && (d.preview+(d.truncated?'\n…（仅展示开头）':'')),d.policyReason,
        created && [created.name,created.role,created.provider,created.model,modeLabels[created.mode]].filter(Boolean).join(' · ')].filter(Boolean);
      extra=element('details');
      extra.className='team-request';
      extra.append(element('summary','查看申请'));
      if(details.length) extra.append(element('pre',details.join('\n')));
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
      title=shortGoal(row.goal) || (row.phase==='compact'?'压缩会话历史':row.chatTitle || '当前任务');
      const helpers=row.participants.filter(id=>id!==row.bot).map(id=>state.bots.find(b=>b.id===id)?.name).filter(Boolean);
      if(helpers.length) meta.push('参与：'+helpers.join('、'));
      if(row.started) {extra=element('small');extra.dataset.started=row.started;}
      cmd('stop','停止','stop',{chat,turnId:row.turnId},row.phase==='stopping');
    } else if(kind==='queued' || kind==='input') {
      title=row.preview || row.goal || '待办派单';
      meta.push(row.paused?'已暂停':row.state);
      if(row.queueId!=null) cmd('withdraw','撤回排队','removeQueued',{chat,id:row.queueId});
      else if(row.state==='待补件') chat=row.originChat || chat;
    } else if(kind==='duty') {
      title=shortGoal(row.goal);
      extra=element('details');
      extra.append(element('summary','查看职责'));
      if(title!==row.goal) extra.append(element('p',row.goal));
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
    const owner=kind==='pending' ? [row.chatTitle!==row.botName && row.chatTitle] : [row.botName,row.chatTitle];
    body.append(element('strong',title),element('small',[...new Set([...owner,...meta].filter(Boolean))].join(' · ')));
    if(kind==='running') {
      const heading=element('div'), identity=element('div');
      heading.className='team-task-heading';
      identity.append(...body.childNodes);
      if(extra) {identity.append(extra);extra=null;}
      const faceId=row.bot || row.participants[0];
      if(faceId) heading.append(botFace(faceId,48));
      const badge=element('span',({waiting:'待确认',stopping:'停止中'})[row.phase] || '运行中');
      badge.className='team-task-state';heading.append(identity,badge);body.append(heading);
      const items=row.plan?.items || [];
      const step=items.find(item=>item.status==='in_progress');
      const activity=element('div');
      activity.className='team-current-step';
      activity.append(icon('refresh-cw'),element('strong',step && !['waiting','stopping'].includes(row.phase) ? step.subject : row.label));
      body.append(activity);
      if(items.length) {
        const meter=element('div'), bar=element('progress');
        const done=items.filter(item=>item.status==='completed').length;
        if(items.length<=16) bar.style.setProperty('--team-step-width',100/items.length+'%');
        bar.max=items.length;bar.value=done;bar.setAttribute('aria-label','工作计划进度');
        meter.className='team-progress';meter.append(bar,element('small',`已完成 ${done}/${items.length} 步`));body.append(meter);
      }
    }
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
      if(row.plan && !choices.has(id+'/live')) choices.set(id+'/live',{open:false});
      showPlan(details,{id,plan:row.plan},choices,{live:true});
    }
    if(kind==='queued') body.prepend(icon('layers'));
    if(kind==='duty') body.prepend(icon('calendar-days'));
    if(['pending','suggestion','input'].includes(kind)) body.prepend(icon('folder'));
    el.append(body);
    if(kind==='pending' || kind==='duty') extra.append(buttons);
    else el.append(buttons);
    const plan=body.querySelector('.work-plan');
    if(plan) {
      plan.querySelector('summary strong').textContent='查看计划';
      const footer=element('div');
      footer.className='team-task-footer';footer.append(plan,buttons);el.append(footer);
    }
    return el;
  }
  function renderGroup(id,parts,workingChats=new Set()) {
    const {rows,hint}=sections.get(id), existing=new Map([...rows.children].map(el=>[el.dataset.key,el]));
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
  }
  function render(data) {
    const workingChats=new Set(data.running.map(row=>row.chat));
    const input=data.queued.filter(row=>row.state==='待补件');
    const queue=data.queued.filter(row=>row.state!=='待补件');
    const pending=data.pending.length+data.suggestions.length+input.length;
    for(const [id,n] of Object.entries({pending,active:data.running.length,queued:queue.length,completed:data.completedCount})) {
      const number=counts.get(id);
      number.textContent=n;
      number.closest('button').disabled=n===0 && !(id==='completed' && showCompleted);
    }
    sections.get('pending').group.hidden=!pending;
    renderGroup('pending',[['pending',data.pending],['input',input],['suggestion',data.suggestions]],workingChats);
    renderGroup('active',[['running',data.running]]);
    renderGroup('queued',[['queued',queue]]);
    renderGroup('duties',[['duty',data.duties]],workingChats);
    renderGroup('recent',[['recent',data.recentWork]]);
    sections.get('completed').group.hidden=!showCompleted;
    if(showCompleted) renderGroup('completed',[['completed',data.completed || []]]);
    updateClock();
  }
  async function loadFiles() {
    const version=++fileRevision;
    try {
      const files=await call('listDeliverables',{limit:3});
      if(version===fileRevision && !center.hidden) {
        sections.get('files').hint.textContent='还没有交付文件。';
        renderGroup('files',[['file',files.map(row=>({...row,id:row.path}))]]);
      }
    } catch(e) {
      if(version!==fileRevision || center.hidden)return;
      renderGroup('files',[]);
      sections.get('files').hint.textContent='交付文件加载失败：'+e.message;
    }
  }
  async function load() {
    if(center.hidden)return;
    const version=++revision;
    const data=await call('teamOverview',{includeCompleted:showCompleted});
    if(version===revision && !center.hidden) render(data);
  }
  function schedule({files=false}={}) {
    if(center.hidden)return;
    filesDirty ||= files;
    if(!timer) timer=setTimeout(()=>{
      timer=null;
      if(filesDirty) {filesDirty=false;void loadFiles();}
      load().catch(e=>notice(e.message));
    },100);
  }
  function layout() {
    const page=element('div'), strip=element('div'), grid=element('div'), main=element('div'), side=element('div');
    page.className='team-page';strip.className='team-metrics';grid.className='team-grid';
    for(const [id,label,glyph] of metrics) {
      const button=element('button'), number=element('strong'), text=element('span');
      counts.set(id,number);text.append(element('span',label),number);
      button.dataset.metric=id;button.setAttribute('aria-controls','team-section-'+id);
      button.append(icon(glyph),text);strip.append(button);
      if(id==='completed') {
        button.title='本地今日成功结束的同事工作记录，含静默结束的职责';
        button.setAttribute('aria-expanded','false');
      }
      button.onclick=action(async()=>{
        if(id==='completed') {
          showCompleted=!showCompleted;
          button.setAttribute('aria-expanded',String(showCompleted));
          await load();
          if(!showCompleted || center.hidden)return;
        }
        const group=sections.get(id).group;
        group.hidden=false;group.focus({preventScroll:true});group.scrollIntoView({block:'nearest'});
      });
    }
    page.append(strip);
    section(page,'pending','待我处理','目前没有待处理事项。');
    section(page,'completed','今日已完成','今天还没有已完成的工作。');
    sections.get('completed').group.hidden=true;
    section(main,'active','当前任务','当前没有正在运行的任务。');
    section(main,'queued','排队中','没有排队中的任务。');
    section(side,'files','最近交付','正在读取交付文件…');
    section(side,'duties','长期职责','还没有长期职责。');
    grid.append(main,side);page.append(grid);
    section(page,'recent','近期后台记录','还没有已结束的后台工作。');
    content.replaceChildren(page);
  }
  function open() {
    if(!state || !center.hidden)return;
    hideInspector();
    $('workspace').hidden=true; center.hidden=false;
    launcher.setAttribute('aria-pressed','true');
    layout();
    void loadFiles();
    day=new Date().toDateString();
    ticker=setInterval(()=>{
      updateClock();
      const today=new Date().toDateString();
      if(today!==day) {day=today;schedule();}
    },1000);
    $('returnFromTeam').focus();
    return load();
  }
  launcher.onclick=action(open);
  $('returnFromTeam').onclick=action(async()=>{close();await refresh();if(center.hidden) launcher.focus();});
  return {visible:()=>!center.hidden,close,badges,schedule};
}
