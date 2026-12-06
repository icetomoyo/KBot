import { grantChoices } from './grant-choices.mjs';
import { formatElapsed } from './elapsed.mjs';
import {planFraction} from './avatar-activity.js';
import { $, action, call, notice, state, modeLabels, botFace, avatarState } from './view-elements.js';
import {showPlan} from './work-plan.js';
import {dutyTrigger,nextDutyRun} from './duty-schedule.mjs';
import {recoveryModes,reviewDescription} from './duty-recovery.js';
import {visibleSteps} from './work-progress.js';
import {dutyDirectory} from './team-duties.js';

const labels={pending:'待我处理',suggestion:'建议',running:'运行中'};
const time=value=>value ? new Date(value).toLocaleString([], {month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'}) : '';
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
export function teamCenter({switchChat,openQuestion,hideInspector,refresh,previewFile,editDuty}) {
  const center=$('teamCenter'), content=$('teamCenterContent'), launcher=$('openTeamCenter');
  let revision=0, fileRevision=0, timer, ticker, day, directory, directorySelection, showCompleted=false, filesDirty=false;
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
    directorySelection=directory?.selection();directory=null;
    launcher.setAttribute('aria-pressed','false');
    $('workspace').hidden=false;
  }
  function updateClock() {
    for(const stamp of content.querySelectorAll('time[data-delivered]')) {
      const age=Date.now()-Number(stamp.dataset.delivered);
      const label=age>=0 && age<3600000 ? (age<60000?'刚刚':Math.floor(age/60000)+' 分钟前') : stamp.title;
      if(stamp.textContent!==label) stamp.textContent=label;
    }
    for(const item of content.querySelectorAll('[data-started]')) item.textContent='已用 '+formatElapsed(Date.now()-Number(item.dataset.started));
  }
  function section(parent,id,title,empty) {
    const group=element('section'), rows=element('div'), hint=element('p',empty);
    group.dataset.section=id;
    hint.className='team-empty';
    group.id='team-section-'+id;group.tabIndex=-1;
    group.setAttribute('aria-label',title);
    const heading=element('h2',title);
    group.append(heading, rows, hint);
    parent.append(group);
    sections.set(id,{group,rows,hint});
  }
  function runningTask(row, article, actions) {
    const heading=element('div'), text=element('div'), meta=element('div');
    heading.className='team-task-heading';
    text.className='team-task-text';
    meta.className='team-task-meta';
    const title=element('strong',shortGoal(row.goal) || row.chatTitle || '当前任务');
    title.title=row.goal || title.textContent;
    const face=row.bot || row.participants[0];
    if(face) heading.append(botFace(face,32,{
      state:avatarState(row.phase,row.label,row.steps,face,row.plan), progress:planFraction(row.plan), animated:true, slot:'team-task/'+row.turnId
    }));
    const names=[...new Set([row.botName,row.chatTitle].filter(Boolean))];
    const helpers=row.participants.filter(id=>id!==row.bot).map(id=>state.bots.find(b=>b.id===id)?.name).filter(Boolean);
    if(helpers.length) names.push('参与：'+helpers.join('、'));
    if(names.length) meta.append(element('span',names.join(' · ')));
    const step=row.plan?.items.find(item=>item.status==='in_progress');
    const paused=['waiting','stopping'].includes(row.phase);
    const activity=element('span',(!paused && step?.subject) || row.label || '运行中');
    activity.className='team-task-activity';
    activity.title=activity.textContent;
    meta.append(activity);
    if(row.started) {
      const clock=element('span');
      clock.dataset.started=row.started;meta.append(clock);
    }
    text.append(title,meta);heading.append(text,actions);
    article.dataset.phase=row.phase;article.append(heading);
    if(!row.steps?.length && !row.plan?.items.length)return;

    const disclosures=element('div'), tools=element('details'), id=row.turnId;
    disclosures.className='team-task-disclosures';
    disclosures.append(tools);article.append(disclosures);
    if(row.steps?.length) {
      const summary=element('summary','工具步骤 · '+row.steps.length), list=element('ol');
      summary.dataset.action='steps';
      tools.open=choices.get(id) || false;
      summary.onclick=e=>{
        e.preventDefault();
        tools.open=!tools.open;choices.set(id,tools.open);
      };
      for(const step of visibleSteps(row.steps))
        list.append(element('li',[step.label,step.target,step.status].filter(Boolean).join(' · ')));
      tools.append(summary,list);
    }
    if(row.plan?.items.length) {
      if(!choices.has(id+'/live')) choices.set(id+'/live',{open:false});
      showPlan(tools,{id,plan:row.plan},choices,{live:true});
      const plan=disclosures.querySelector('.work-plan');
      plan.querySelector('summary').dataset.action='plan';
      plan.querySelector('button').dataset.action='plan-items';
    }
    if(!row.steps?.length) tools.remove();
  }
  function renderRow(kind,row,id,workingChats,grouped) {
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
    if(kind==='running') {
      const chat=row.chat;
      button('open','打开会话',()=>switchChat(chat));
      cmd('stop','停止','stop',{chat,turnId:row.turnId},row.phase==='stopping');
      runningTask(row,el,buttons);
      return el;
    }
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
    } else if(kind==='question') {
      title=row.questions[0]?.question || '待答问题';
      meta.push('等待回答',time(row.createdAt));
      button('answer','回答',()=>openQuestion(chat,row.id));
    } else if(kind==='suggestion') {
      title=row.topic;extra=element('p',row.body);meta.push(row.dutyGoal);
      if(row.form)button('answer','填写决定',()=>openQuestion(chat,JSON.stringify([row.duty,row.topic])));
      else for(const [name,choice] of [['accept','接受'],['ignore','忽略'],['reject','拒绝']])
        cmd(name,choice==='接受' && workingChats.has(chat)?'接受并排队':choice,'suggestion',{duty:row.duty,topic:row.topic,choice});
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
      extra.append(element('p',row.missed==='skip'?'错过时跳过本次':'错过时合并补查一次'));
      meta.push(row.state);
      if(row.state==='待核对'){
        for(const [mode,label] of recoveryModes)cmd(mode,label,'recoverDuty',{id:row.id,mode},workingChats.has(chat));
      }else{
        cmd('run','立即试跑','runDuty',row.id,workingChats.has(chat) || !['就绪','已暂停','待补查','已完成'].includes(row.state));
        if(row.state!=='已完成')cmd('toggle',row.enabled?'暂停':'启用','toggleDuty',{id:row.id,enabled:!row.enabled});
      }
    } else {
      title=row.topic || row.summary || '后台任务';
      if(/失败|未完成|异常|中断/.test(row.state)) el.dataset.failed='true';
      if(row.summary && title!==row.summary) extra=element('p',row.summary);
      meta.push(row.state,time(row.ended),row.durationMs!=null && '耗时 '+formatElapsed(row.durationMs));
    }
    if(chat && kind!=='question' && !row.form) button('open','打开会话',()=>switchChat(chat));
    const owner=grouped ? [row.chat!==row.bot && row.chatTitle] :
      kind==='pending' ? [row.chatTitle!==row.botName && row.chatTitle] : [row.botName,row.chatTitle];
    const metadata=element('small',[...new Set([...owner,...meta].filter(Boolean))].join(' · '));
    body.append(element('strong',title));
    if(!grouped)body.append(metadata);
    if(kind==='duty') {
      const edit=element('button','编辑职责');
      edit.dataset.action='edit';
      edit.disabled=['执行中','巡查中'].includes(row.state);
      if(edit.disabled) edit.title='本期执行结束后可编辑';
      edit.onclick=action(()=>editDuty(row));
      body.prepend(edit);
      if(row.state==='待核对'){
        const badge=element('strong','待核对');badge.className='duty-review-badge';
        body.append(badge,element('p',reviewDescription(row)));
      }
      const rule=element('p');
      rule.className='team-duty-trigger';
      if(grouped)rule.append(metadata);
      rule.append(element('span',dutyTrigger(row)));
      body.append(rule);
      const next=nextDutyRun(row);
      if(next) rule.append(element('small',next));
      if(edit.disabled) body.append(element('small',edit.title));
    }
    if(extra) body.append(extra);
    if(kind==='queued') body.prepend(icon('layers'));
    if(kind==='duty' && !grouped) body.prepend(icon('calendar-days'));
    if(['pending','suggestion','input'].includes(kind)) body.prepend(icon('folder'));
    el.append(body);
    if(kind==='pending' || (kind==='duty' && row.state!=='待核对')) extra.append(buttons);
    else el.append(buttons);
    return el;
  }
  function renderRows(rows,parts,workingChats,grouped=false) {
    const existing=new Map([...rows.children].map(el=>[el.dataset.key,el]));
    let i=0;
    for(const [kind,items] of parts) for(const row of items) {
      const id=row.id ?? row.turnId ?? JSON.stringify([row.duty,row.topic]);
      const key=JSON.stringify([kind,id]);
      const signature=JSON.stringify([row,['duty','suggestion'].includes(kind) && workingChats.has(row.chat)]);
      let el=existing.get(key);
      existing.delete(key);
      if(el?.teamSignature!==signature) {
        // Release the slot before building the new row so the task keeps its animation.
        if(kind==='running') el?.querySelector('kbot-avatar')?.remove();
        const replacement=renderRow(kind,row,id,workingChats,grouped);
        replacement.dataset.key=key;replacement.teamSignature=signature;
        const focus=el?.contains(document.activeElement) && document.activeElement.dataset.action;
        if(kind==='duty' && el?.querySelector('details[open]')) replacement.querySelector('details').open=true;
        if(el) el.replaceWith(replacement);
        if(focus) replacement.querySelector('[data-action="'+focus+'"]')?.focus({preventScroll:true});
        el=replacement;
      }
      if(rows.children[i]!==el)rows.insertBefore(el,rows.children[i] || null);
      i++;
    }
    for(const stale of existing.values()) stale.remove();
    return i;
  }
  function renderGroup(id,parts,workingChats=new Set()) {
    const {group,rows,hint}=sections.get(id);
    const i=renderRows(rows,parts,workingChats);
    hint.hidden=i>0;
    group.hidden=i===0 && id!=='completed';
  }
  function render(data) {
    const workingChats=new Set(data.running.map(row=>row.chat));
    const input=data.queued.filter(row=>row.state==='待补件');
    const queue=data.queued.filter(row=>row.state!=='待补件');
    const reviews=data.duties.filter(d=>d.state==='待核对');
    const questions=data.questions || [];
    const pending=data.pending.length+questions.length+data.suggestions.length+input.length+reviews.length;
    for(const [id,n] of Object.entries({pending,active:data.running.length,queued:queue.length,completed:data.completedCount})) {
      const number=counts.get(id);
      number.textContent=n;
      number.closest('button').disabled=n===0 && !(id==='completed' && showCompleted);
    }
    renderGroup('pending',[['pending',data.pending],['question',questions],['input',input],['suggestion',data.suggestions],['duty',reviews]],workingChats);
    renderGroup('active',[['running',data.running]]);
    renderGroup('queued',[['queued',queue]]);
    directory.update(data.duties,workingChats);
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
      sections.get('files').group.hidden=false;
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
    const page=element('div'), strip=element('div'), work=element('div'), grid=element('div'), feed=element('div');
    page.className='team-page';strip.className='team-metrics';work.className='team-work-grid';grid.className='team-grid';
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
    section(work,'active','当前任务','当前没有正在运行的任务。');
    section(work,'queued','排队中','没有排队中的任务。');
    section(feed,'files','最近交付','正在读取交付文件…');
    section(feed,'recent','近期后台记录','还没有已结束的后台工作。');
    grid.append(feed);
    section(grid,'duties','长期职责','还没有长期职责。');
    directory=dutyDirectory(sections.get('duties'),{element,botFace,renderRows},directorySelection);
    const empty=element('p','暂无团队活动。开始会话或安排职责后，可在这里查看进展。');
    empty.className='team-idle';
    for(const [id,{group}] of sections) group.hidden=id!=='files';
    page.append(work,grid,empty);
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
  return {visible:()=>!center.hidden,open,close,badges,schedule};
}
