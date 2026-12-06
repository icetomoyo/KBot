import { guidanceRecord } from './message-queue.js';
import { grantChoices } from './grant-choices.mjs';
import {questionDock} from './questions.js';
import { formatElapsed } from './elapsed.mjs';
import { replyFiles, previewKind } from './chat-files.mjs';
import { replyFileRows } from './file-views.js';
import { groupQueueText, appendProgressNotes, foldedNoteIds, liveWorkLog, parallelHeading, processSummary, progressForReplies, visibleSteps } from './work-progress.js';
import { webLink } from './web-link.mjs';
import { opensWithSystemApp, officeType } from './file-types.js';
import { showPlan } from './work-plan.js';
import { insertTopicDividers } from './chat-context.js';
import { transcriptReader } from './transcript-reader.js';
import { chatTables, previewTables } from './chat-tables.js';
import { enhanceReport } from './report-preview.js';
import { createRichRenderer } from './markdown.mjs';
import { $, esc, call, state, selected, action, notice, byId, botFace, avatar, chart, modeLabels, botEngine, botConnection, connectionReady, avatarState, syncActivityAvatars } from "./view-elements.js";

function decisionCard({topic,question,body,label,description,continuing}) {
  const card=document.createElement('section');
  card.className='duty-decision-card';
  const title=document.createElement('strong'), status=document.createElement('span');
  title.textContent=topic;
  status.textContent=continuing?'已提交续办':'已结案';
  const heading=document.createElement('div');
  heading.className='decision-heading';
  heading.append(title,status);
  const choice=document.createElement('p');
  choice.textContent='你的选择：'+label;
  const details=document.createElement('details'), summary=document.createElement('summary');
  summary.textContent='查看问题与依据';
  const original=document.createElement('strong'), evidence=document.createElement('p');
  original.textContent=question;
  evidence.textContent=body;
  details.append(summary,original);
  if(description){
    const scope=document.createElement('p');
    scope.textContent='所选范围：'+description;
    details.append(scope);
  }
  details.append(evidence);
  card.append(heading,choice,details);
  return card;
}

export function conversationView({editor, panel, openSettings, schedule, checkImageInput}) {
  const authorSize = 56;
  const historicalName=id=>byId(id)?.name ?? state.deletedBotNames[id];
  $('thread').style.setProperty('--author-size', authorSize + 'px');
  let delivery, previewRevision=0;
  const pendingRetries=new Set();
  const expandedLogs = new Set();
  const liveChoices = new Map(), closedErrors = new Set();
  const planChoices = new Map();
  let groupRefreshPending=false;
  const renderMarkdown = createRichRenderer(window);
  const reader = transcriptReader($('thread'),action(value=>call('setReadingSize',value)));
  const syncTables = chatTables($('thread'));
  const documentTables = previewTables();
  const dock=questionDock($('userQuestions'),{call,notice,schedule,botName:id=>byId(id)?.name || '同事'});
  function showActivity(label, phase = '', started, steps, helper, helperState = 'working') {
    const el = $('activity');
    if (!el) return;
    syncFace(el.firstChild, helper, 26, {state: helperState, animated: true, slot: 'live-helper'});
    el.children[1].textContent = label;
    if(phase==='thinking' && el.dataset.phase!==phase){el.dataset.thinkingSince=Date.now();delete el.dataset.curious;}
    el.dataset.phase = phase;
    if (started) el.dataset.started = started;
    updateElapsed();
  }
  function updateElapsed() {
    const el = $('activity');
    if(el?.dataset.phase==='thinking' && !document.hidden && !el.dataset.curious && Date.now()-Number(el.dataset.thinkingSince)>8500){
      const face=$('delta')?.querySelector('small [data-avatar-state="thinking"]');
      if(face){face.setExpression('curious');el.dataset.curious='1';}
    }
    if (el) el.lastChild.textContent = el.dataset.started && el.dataset.phase !== 'waiting'
      ? '本轮已用 ' + formatElapsed(Date.now() - Number(el.dataset.started)) : '';
  }
  function showLiveActivity(live) {
    const approval = state.pending[0];
    const question=state.questions?.[0];
    const waiting = approval || question || live.phase === 'waiting';
    const actor = approval ? approval.bot : live.helper;
    const helper = actor !== live.bot ? actor : null;
    const label = question && !approval ? '等你回答' : waiting ? (helper ? (byId(helper)?.name || '同事') + ' 等你确认' : '等你确认') : live.label;
    const heading = live.stopping ? '正在停止本轮' : !waiting && ['tool','delegating'].includes(live.phase)
      ? parallelHeading(live.steps) || label : label;
    showActivity(heading, waiting ? 'waiting' : live.phase, live.started, live.steps, helper,
      waiting ? 'asking' : avatarState(live.helperPhase, live.helperLabel, live.steps, helper));
    const block = $('delta');
    if (block) {
      showPlan(block.querySelector('#activity'),live.progress,planChoices,{live:true});
      liveWorkLog(block,live,state.messages,liveChoices,drawSteps);
    }
  }
  setInterval(updateElapsed, 1000);
  function syncFace(slot, id, size, options = {}) {
    const face = slot.firstElementChild;
    if (!id) { if (face) face.remove(); return; }
    if (face?.dataset.bot !== id) slot.replaceChildren(botFace(id, size, options));
    else if (options.state && face.dataset.avatarState !== options.state) face.update({state: options.state});
  }
  function drawSteps(list, steps, faces = true, owner = list.closest('.message')?.dataset.actor) {
    // Expanding a disclosure also refreshes its avatars. Keep the text nodes
    // alive so a search highlight or a user's selection survives that update.
    const setText = (el,value) => { if (el.textContent !== value) el.textContent = value; };
    steps.forEach((step, i) => {
      let item = list.children[i];
      if (!item) {
        item = document.createElement('li');
        item.append(document.createElement('span'), document.createElement('span'));
        list.append(item);
      }
      const previous = i ? steps[i-1].actorId : owner;
      const handoff = step.actorId && step.actorId !== previous;
      syncFace(item.firstChild, faces && handoff && step.actorId, 23);
      item.dataset.actor = step.actorId || '';
      item.dataset.handoff = String(!!handoff);
      item.dataset.status = step.status;
      const line = item.lastChild;
      if (step.target && ['web_search','web_fetch'].includes(step.tool)) {
        line.className = 'web-step';
        if (line.children.length !== 3)
          line.replaceChildren(document.createElement('span'),document.createElement('strong'),document.createElement('span'));
        setText(line.children[0],(handoff ? step.actor + ' · ' : '') + step.label);
        line.children[0].title = step.actor;
        setText(line.children[1],step.target);
        setText(line.children[2],step.status);
        item.setAttribute('aria-label', [step.actor, step.label, step.target, step.status].join('，'));
      } else {
        line.className = '';
        item.removeAttribute('aria-label');
        const repeat=step.count && ('连续 '+step.count+' 次'+(!step.target?'（未记录明细）':''));
        const detail = [step.label,repeat,step.target,step.change,step.status].filter(Boolean).join(' · ');
        setText(line,(handoff ? step.actor + ' · ' : '') + detail + (step.approved ? '（已获允许）' : ''));
      }
    });
    while (list.children.length > steps.length) list.lastChild.remove();
  }
  function renderChat(c) {
    groupRefreshPending=false;
    dock.update(c.id,state.questions || [],state.suggestions,state.questionResults);
    const live = state.live.find((l) => l.chat === selected);
    const progressByReply = progressForReplies(c, state.messages, state.replyLinks);
    const folded = foldedNoteIds([live?.progress,...progressByReply.values()]);
    const receipts = new Map(state.guidance.map(row=>[row.seq,row]));
    const messageIds = new Set(state.messages.map(m=>m.seq));
    const liveWorks = new Set((live?.queuePlan ? live.speakers : live ? [live] : []).map(slot=>slot.workId));
    const embedded = [], visible = [];
    for (const message of state.messages) {
      const receipt = receipts.get(message.seq);
      if (receipt && (messageIds.has(receipt.reply) || liveWorks.has(receipt.work))) embedded.push(message);
      else if (!folded.has(message.seq)) visible.push(message);
    }
    const thread = $('thread'), sameChat = thread.dataset.chat === c.id;
    const position = sameChat ? reader.capture() : null;
    const bodyFocus = sameChat && document.activeElement.closest('.chat-table-scroll, .duty-decision-card') && document.activeElement;
    reader.setSize(state.readingSize);
    if (!sameChat) reader.close();
    const focused = thread.dataset.chat === c.id && document.activeElement.closest('#delta .live-worklog');
    const focusedPlan = sameChat && document.activeElement.closest('.work-plan');
    const planControl = focusedPlan && document.activeElement.tagName.toLowerCase();
    const focusMore = focused && document.activeElement.tagName === 'BUTTON';
    const d = $('decisions');
    if (thread.contains(d)) $('composer').before(d);
    const previousBodies = new Map();
    if (thread.dataset.chat === c.id) {
      for (const row of thread.querySelectorAll('.message[data-seq]'))
        previousBodies.set(row.dataset.seq, row.querySelector('.message-body'));
    }
    thread.dataset.chat = c.id;
    const layouts = new Map(state.messageParts.map((p) => [p.seq, p.layout]));
    function renderReferences(message,layout) {
      return messageWithRefs(layout,(p,pos)=>editor.chip(p,false,action(async ref=>{
        if (ref.kind==='image') openImage(ref.label,await call('messageImage',{chat:c.id,seq:message.seq,pos}),ref.sourcePath);
        else if (ref.kind==='file' && officeType(ref.value)) await showDelivery(c.id,ref.value);
        else notice(ref.value);
      })));
    }
    function renderGuidance(message) {
      const layout=layouts.get(message.seq);
      return guidanceRecord(message,layout?.some(p=>typeof p!=='string') && renderReferences(message,layout));
    }
    const decisions = new Map(state.replyLinks.filter(link=>link.kind==='duty_decision').map(link=>[link.seq,link.ref]));
    const content = $('threadContent');
    content.innerHTML = visible
      .map(
        (m) =>
          '<div class="message ' +
          (m.author === 'user' ? 'mine' : m.author === 'system' ? 'system' : '') +
          '"><small>' +
          esc(decisions.has(m.seq) ? '职责决定' : m.author === 'user' ? '你' : historicalName(m.author) || '工作台') +
          '</small><div class="message-body"></div></div>'
      )
      .join('');
    thread.querySelectorAll('.message').forEach((el, i) => {
      const m = visible[i], id = m.author;
      el.dataset.seq = m.seq;
      el.dataset.actor = id;
      if (receipts.has(m.seq)) {
        // The original run may predate work attribution. Keep its receipt at the recorded time.
        el.classList.remove('mine');
        el.replaceChildren(renderGuidance(m));
        return;
      }
      const body = el.querySelector('.message-body'), previous = previousBodies.get(String(m.seq));
      if (previous?.messageSource === m.body && previous.messageStamp === m.stamp) body.replaceWith(previous);
      else {
        body.messageSource = m.body;
        body.messageStamp = m.stamp;
        const layout = layouts.get(m.seq);
        if (decisions.has(m.seq)) body.append(decisionCard(JSON.parse(decisions.get(m.seq))));
        else if (id === 'user' && layout?.some((p) => typeof p !== 'string')) {
          body.append(renderReferences(m,layout));
        } else body.append(renderMarkdown(m.body));
      }
      if (byId(id)) el.querySelector('small').prepend(botFace(id, authorSize, {animated: true, slot: 'message/'+c.id+'/'+m.seq}));
      const stamp = new Date(m.stamp),
        time = document.createElement('time');
      time.dateTime = stamp.toISOString();
      time.title = stamp.toLocaleString();
      time.textContent = stamp.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      el.querySelector('small').append(time);
      if (m.seq===state.retryableTurn?.seq) {
        const retry=document.createElement('button');
        retry.type='button';
        retry.textContent='重试';
        retry.disabled=pendingRetries.has(m.seq);
        retry.onclick=action(async()=>{
          if(pendingRetries.has(m.seq))return;
          pendingRetries.add(m.seq);
          retry.disabled=true;
          try {await call('retryTurn',{chat:c.id,seq:m.seq});}
          finally {pendingRetries.delete(m.seq);schedule();}
        });
        el.querySelector('small').append(retry);
      }
      if (id !== 'system') {
        const copy = document.createElement('button');
        copy.type = 'button';
        copy.className = 'copy-turn';
        copy.textContent = '复制';
        copy.setAttribute('aria-label', '复制这条消息');
        copy.onclick = action(async () => {
          await navigator.clipboard.writeText(m.body);
          notice('已复制消息');
        });
        el.querySelector('small').append(copy);
      }
    });
    insertTopicDividers(content,state.checkpoints);
    const receiver = byId($('speaker').value || c.members[0]);
    const service = botConnection(receiver);
    const usable = b => {
      if (botEngine(b)?.capabilities.providerManaged === false) return botEngine(b).status.available;
      const c = botConnection(b);
      return connectionReady(c);
    };
    const ready = c.kind === 'group' && !$('speaker').value
      ? c.members.some(id => usable(byId(id))) : usable(receiver);
    if (!c.archived && !ready && c.members.length && !live) {
      const intro = document.createElement('div');
      intro.className = 'intro setup';
      intro.innerHTML =
        '<div><span class="smallmark" aria-hidden="true">⌘</span><h1>连接 ' +
        esc(byId('kbot').name) +
        ' 的第一个模型</h1><p>添加模型服务后，就可以与 Bot 对话、委托工作。</p><button class="primary">添加模型连接</button><small>软件设置　›　模型连接</small></div>';
      if (service) {
        intro.querySelector('h1').textContent = '配置 ' + service.name + ' 的密钥';
        intro.querySelector('p').textContent =
          (receiver?.name || c.title) + ' 已选择此供应商。添加或更新密钥后即可继续。';
        intro.querySelector('button').textContent = '配置供应商密钥';
      }
      if (botEngine(receiver)?.capabilities.providerManaged === false) {
        intro.querySelector('h1').textContent = botEngine(receiver).name + ' 未就绪';
        intro.querySelector('p').textContent = botEngine(receiver).status.detail;
        intro.querySelector('button').textContent = '查看 Bot 设置';
        intro.querySelector('button').onclick = () => panel('profile',receiver.id);
      } else intro.querySelector('button').onclick = () => openSettings('connections', true, service);
      content.prepend(intro);
    } else if (!state.messages.length && !live) {
      const box = document.createElement('div');
      box.className = 'intro';
      if (c.kind === 'group') box.append(chart(c, 48, 'intro'));
      else if (c.members.length) box.append(avatar(c.members[0], 80, 'intro'));
      const h = document.createElement('h2');
      h.textContent = c.title;
      box.append(h);
      const p = document.createElement('p');
      p.textContent = c.archived ? '归档前没有私聊消息。' : !c.members.length
        ? '在右侧「资料」中添加群成员后即可发言。'
        : ready
          ? c.kind === 'group'
            ? '直接发起讨论，或 @ 一位同事接手。'
            : '当前使用 ' + (service ? service.name + ' / ' + (receiver.model || service.model) : botEngine(receiver).name)
          : '在「模型服务」中连接你的第一个模型。';
      box.append(p);
      if (c.kind === 'direct' && !c.archived && ready) {
        const link = document.createElement('button');
        link.className = 'text-link';
        link.textContent = '查看 Bot 资料';
        link.onclick = () => panel('profile', c.id);
        box.append(link);
      }
      content.append(box);
    }
    if (live) {
      const block = document.createElement('div');
      block.id = 'delta';
      block.className = 'message stream';
      block.dataset.author = byId(live.bot)?.name || '';
      if (live.queuePlan) renderGroupLive(block,live);
      else streamContents(block, live.bot, live.text, live.phase);
      content.append(block);
    }
    const messages = new Map(
      [...thread.querySelectorAll('.message:not(.stream)')].map((el, i) => [
        visible[i]?.seq,
        el,
      ])
    );
    const helpers = new Map(state.delegations.map((d) => [d.id, d]));
    const byReply = new Map();
    for (const link of state.replyLinks) {
      if (!byReply.has(link.seq)) byReply.set(link.seq, []);
      byReply.get(link.seq).push(link);
    }
    for (const [seq, links] of byReply) {
      const el = messages.get(seq);
      if (!el) continue;
      const work = links
        .filter((l) => l.kind === 'delegations')
        .map((l) => helpers.get(l.ref))
        .filter(Boolean);
      const recorded = links.find((l) => l.kind === 'activity');
      const progress = progressByReply.get(seq);
      if (recorded || progress || (c.kind === 'direct' && work.length)) {
        const details = document.createElement('details'),
          summary = document.createElement('summary');
        details.className = 'worklog';
        if (progress?.id) details.dataset.replyId = progress.id;
        const steps = recorded ? JSON.parse(recorded.ref) : [];
        summary.textContent = ['查看工作过程', processSummary(progress, steps)].filter(Boolean).join(' · ');
        if (c.kind === 'direct') for (const id of new Set(work.map((d) => d.helper))) {
          summary.append(' · ', botFace(id, 22), historicalName(id) || '同事');
        }
        details.append(summary);
        appendProgressNotes(details, progress, state.messages, renderMarkdown);
        const list = document.createElement('ol');
        list.className = 'reply-steps';
        if (steps.length) details.append(list);
        if (progress?.id && liveChoices.has(progress.id)) {
          if (liveChoices.get(progress.id) === 'all') expandedLogs.add(seq);
          liveChoices.delete(progress.id);
        }
        const interrupted = el.classList.contains('system');
        details.open = expandedLogs.has(seq) || (interrupted && !closedErrors.has(seq));
        const rows=visibleSteps(steps);
        drawSteps(list, rows, details.open, el.dataset.actor);
        details.ontoggle = () => {
          if (details.isConnected) {
            drawSteps(list, rows, details.open, el.dataset.actor);
            if (details.open) expandedLogs.add(seq);
            else { expandedLogs.delete(seq); if (interrupted) closedErrors.add(seq); }
          }
        };
        for (const d of c.kind === 'direct' ? work : []) {
          const row = document.createElement('div');
          row.append(botFace(d.owner, 22), historicalName(d.owner) || '同事', ' 请教 ',
            botFace(d.helper, 22), historicalName(d.helper) || '同事', ' · ', d.summary || d.status);
          details.append(row);
        }
        if (progress) el.querySelector('.message-body').before(details);
        else el.append(details);
        if (progress?.plan) {
          showPlan(details,progress,planChoices,{actorName:interrupted ? historicalName(progress.plan.actor) : ''});
          if (!steps.length && !progress.thinking && !progress.notes.length && !progress.route && !work.length) details.remove();
        }
        if (!interrupted && steps.some(s => s.tool === 'web_search' || s.tool === 'web_fetch' || ['读取网页','联网搜索'].includes(s.label))) {
          const body = el.querySelector(':scope > .message-body');
          if (!body.querySelector('a[href]')) {
            const info = document.createElement('div');
            info.className = 'research-sources';
            info.textContent = '这份回答未附可核对的引用链接。';
            const sources = [...new Set(steps.filter(s=>s.status === '已完成').map(s=>webLink(s.source)).filter(Boolean))];
            if (sources.length) info.append('本轮已读取：');
            for (const href of sources) {
              const a = document.createElement('a');
              a.href = href; a.textContent = href; info.append(a);
            }
            body.after(info);
          }
        }
      }
      const paths=links.filter(l=>l.kind==='files').map(l=>l.ref);
      if(paths.length) {
        const body=el.querySelector('.message-body').messageSource;
        const rows=replyFileRows(replyFiles(paths,body),c.id,showDelivery,
          paths=>panel('files',undefined,paths));
        el.insertBefore(rows,progress ? null : el.querySelector('.worklog'));
      }
    }
    const waiting = state.pending.length > 0;
    if (live && !live.queuePlan) showLiveActivity(live);
    const stream = $('delta');
    const liveBodies = new Map([...stream?.querySelectorAll('.group-speaker') || []]
      .map(row=>[row.dataset.workId,row.lastElementChild]));
    if (live && !live.queuePlan) liveBodies.set(live.workId,stream.querySelector('.stream-text'));
    for (const message of embedded) {
      const {reply,work} = receipts.get(message.seq);
      const body = messages.get(reply)?.querySelector(':scope > .message-body') || liveBodies.get(work);
      body.before(renderGuidance(message));
    }
    if (focusedPlan) {
      const card=[...thread.querySelectorAll('.work-plan')].find(el=>el.dataset.replyId===focusedPlan.dataset.replyId);
      (card?.querySelector(planControl==='button' && card.open?'button:not([hidden])':'summary') || card?.querySelector('summary'))?.focus({preventScroll:true});
    }
    if (focused?.dataset?.replyId) {
      const log = [...thread.querySelectorAll('.worklog')].find(el => el.dataset.replyId === focused.dataset.replyId);
      (focusMore && log?.querySelector('button:not([hidden])') || log?.querySelector('summary'))?.focus({preventScroll:true});
    }

    checkImageInput();
    $('stop').hidden = !live;
    d.replaceChildren();
    if (live && waiting) $('delta').append(d);
    for (const p of state.pending) {
      const el = document.createElement('div');
      el.className = 'card';
      const buttons = document.createElement('div');
      buttons.className = 'decision-actions';
      const subject = document.createElement('strong');
      const requester = botFace(p.bot, 23, {state: 'asking', animated: true, slot: 'decision/'+p.id});
      const created = p.detail?.newBot;
      if (created) {
        el.classList.add('creation-card');
        subject.textContent = '创建' + created.name;
        const proposer = document.createElement('small');
        proposer.append(requester, byId(p.bot).name + ' 提议');
        const heading = document.createElement('div');
        heading.className = 'creation-heading';
        heading.append(subject, proposer);
        const fields = document.createElement('dl');
        for (const [label, value] of [
          ['职责', created.role || '未填写'],
          ['供应商', (created.provider || '未配置') + (created.defaultConnection ? '（跟随工作台默认）' : '')],
          ['模型', (created.model || '未配置') + (created.defaultModel ? '（跟随连接默认）' : '')],
          ['权限', modeLabels[created.mode]],
        ]) {
          const dt = document.createElement('dt'), dd = document.createElement('dd');
          dt.textContent = label;
          dd.textContent = value;
          fields.append(dt, dd);
        }
        el.append(heading, fields, buttons);
      } else {
        const name = p.detail?.target?.split(/[\\/]/).pop();
        subject.textContent =
          byId(p.bot).name + ' 申请' + (p.detail?.action || '执行操作') + (name ? ' · ' + name : '');
        subject.prepend(requester);
        const info = document.createElement('details'), summary = document.createElement('summary');
        summary.textContent = p.detail?.preview ? '查看位置和拟写内容' : '查看操作详情';
        const path = document.createElement('p');
        path.textContent = p.detail?.target || p.label;
        info.append(summary, path);
        if (p.detail?.preview) {
          const preview = document.createElement('pre');
          preview.textContent = p.detail.preview + (p.detail.truncated ? '\n…（仅展示开头）' : '');
          info.append(preview);
        }
        el.append(subject, buttons, info);
      }
      if (p.detail?.policyReason) {
        const reason = document.createElement('small');
        reason.textContent = p.detail.policyReason;
        buttons.before(reason);
      }
      for (const {text,suggestionId} of grantChoices(p)) {
        const b=document.createElement('button');
        b.textContent=text;
        b.onclick=action(()=>call('decide',{id:p.id,chat:selected,allow:true,suggestionId}));
        buttons.append(b);
      }
      for (const allow of [false, true]) {
        const b = document.createElement('button');
        b.textContent = allow ? (created ? '确认创建' : '允许一次') : '拒绝';
        b.onclick = action(() => call('decide', { id: p.id, chat: selected, allow }));
        buttons.append(b);
      }
      d.append(el);
    }
    for (const p of state.suggestions) {
      if(p.form)continue;
      const el = document.createElement('div');
      el.className = 'card';
      el.textContent = p.body;
      for (const choice of ['接受', '忽略', '拒绝']) {
        const b = document.createElement('button');
        b.textContent = choice === '接受' && state.busyChats.includes(selected) ? '接受并排队' : choice;
        b.onclick = action(() => call('suggestion', { ...p, choice }));
        el.append(b);
      }
      (live && waiting ? content : d).append(el);
    }
    syncTables();
    if (bodyFocus?.isConnected) bodyFocus.focus({preventScroll:true});
    reader.search();
    reader.restore(position);
    return c.members.length && ready && !c.archived;
  }
  function messageWithRefs(layout, chip) {
    const prefix = 'KBotRef' + crypto.randomUUID().replaceAll('-', '') + '_';
    const fragment = renderMarkdown(layout.map((p, i) => typeof p === 'string' ? p : prefix + i + '_').join(''));
    const walker = document.createTreeWalker(fragment, NodeFilter.SHOW_TEXT);
    const nodes = [];
    while (walker.nextNode()) if (walker.currentNode.data.includes(prefix)) nodes.push(walker.currentNode);
    const resolved = new Set();
    for (const node of nodes) {
      const parts = node.data.split(new RegExp(prefix + '(\\d+)_', 'g'));
      node.replaceWith(...parts.map((s, i) => {
        if (!(i % 2)) return s;
        const pos = Number(s); resolved.add(pos); return chip(layout[pos], pos);
      }));
    }
    // Keep attachments available even when the surrounding markup had no visible text.
    layout.forEach((p, i) => { if (typeof p !== 'string' && !resolved.has(i)) fragment.append(chip(p, i)); });
    return fragment;
  }
  async function showDelivery(chat,path,isCurrent=()=>selected===chat) {
    const request=++previewRevision, kind=previewKind(path), format=officeType(path);
    const stillHere=()=>request===previewRevision && isCurrent();
    if(kind==='image') {
      const {source}=await call('previewDelivery',{chat,path});
      if(stillHere()) openImage(path.split(/[\\/]/).pop(),source);
      return;
    }
    const dialog=$('delivery'), body=$('deliveryBody'), original=$('openOriginal');
    $('deliveryName').textContent = path.split(/[\\/]/).pop();
    original.textContent = opensWithSystemApp(path) ? '用系统应用打开' : '在文件夹中显示';
    if(format) {
      body.textContent='正在提取 '+format+' 内容…';
      original.disabled=true;
      if(!dialog.open) dialog.showModal();
    }
    let data;
    try {
      if(kind) data=await call('previewDelivery', { chat, path });
    } catch(error) {
      if(request!==previewRevision) return;
      if(!format) throw error;
      body.textContent=error.message;
      // A damaged or encrypted document can still open in its native app.
      delivery={chat,path}; original.disabled=false;
      return;
    }
    if(request!==previewRevision) return;
    if(!stillHere()) {
      if(format && dialog.open) dialog.close();
      return;
    }
    delivery = { chat, path }; original.disabled=false;
    const plainText = kind==='text';
    body.classList.toggle('plain-text', plainText);
    if (!data) body.textContent='此格式暂无工作台预览。';
    else if (plainText) body.textContent = data.text;
    else body.replaceChildren(renderMarkdown(data.text, { html: /\.html?$/i.test(path), report: /\.(?:md|markdown)$/i.test(path) }));
    documentTables.prepare(body);
    if (data?.more) body.append(document.createTextNode('… 文件较长，可用系统应用查看全文。'));
    if(!dialog.open) dialog.showModal();
    if (/\.(?:md|markdown)$/i.test(path)) void enhanceReport(body);
  }
  $('closeDelivery').onclick = () => $('delivery').close();
  $('openOriginal').onclick = action(() => call('openFile', delivery));
  // Invalidate the old read during close, before a subsequent preview can start.
  $('delivery').addEventListener('beforetoggle',event=>{
    if(event.newState!=='closed')return;
    previewRevision++;
    documentTables.reset();
    $('deliveryBody').replaceChildren();
    delivery = null;
  });
  function speakerDetail(slot) {
    return [slot.progress?.plan?.items.find(item=>item.status==='in_progress')?.subject,
      slot.text || slot.progress?.notes.at(-1)?.text].filter(Boolean).join('\n');
  }
  function renderGroupLive(block,live) {
    const name=id=>byId(id)?.name || '同事';
    const queue=document.createElement('div');
    queue.className='group-queue';
    queue.textContent=groupQueueText(live.queuePlan,name);
    block.append(queue);
    for (const slot of live.speakers) {
      const row=document.createElement('section');
      row.className='group-speaker';
      row.dataset.workId=slot.workId;
      const heading=document.createElement('strong'),body=document.createElement('div');
      heading.textContent=name(slot.bot)+' · '+slot.label;
      body.textContent=speakerDetail(slot);
      row.append(heading,body);
      block.append(row);
    }
  }
  function liveEvent(e) {
    if (e.chat !== selected) return;
    if (e.queuePlan) {
      const turn=state?.live.find(l=>l.chat===selected && l.turnId===e.turnId);
      const row=[...document.querySelectorAll('#delta .group-speaker')].find(el=>el.dataset.workId===e.workId);
      const slot=turn?.speakers?.find(s=>s.workId===e.workId && s.bot===e.bot);
      if (!row || !slot) {
        if (!groupRefreshPending) {groupRefreshPending=true;schedule();}
        return;
      }
      if (e.type==='text_delta') slot.text+=e.text;
      if (e.type==='tool_preamble') slot.text='';
      if (e.progress) slot.progress=e.progress;
      const info=e.speakers.find(s=>s.workId===e.workId);
      if (info) row.firstChild.textContent=(byId(slot.bot)?.name || '同事')+' · '+info.label;
      row.lastChild.textContent=speakerDetail(slot);
      return;
    }
    const live = state?.live.find(l => l.chat === e.chat && l.bot === e.bot);
    if (live && e.turnId && live.turnId !== e.turnId) { schedule(); return; }
    if (e.type === 'plan_update') {
      if (!live || $('delta')?.dataset.actor!==e.bot || live.progress?.id!==e.progress.id) { schedule(); return; }
      live.progress=e.progress;
      syncActivityAvatars();
      showLiveActivity(live);
      return;
    }
    if (e.type === 'tool_preamble') {
      if (!live || $('delta')?.dataset.actor !== e.bot) { schedule(); return; }
      live.progress = e.progress;
      live.text = '';
      setStreamText($('delta').querySelector('.stream-text'), '');
      showLiveActivity(live);
      return;
    }
    if (e.type === 'activity') {
      if (live) Object.assign(live, {
        phase: e.phase, label: e.label, helper: e.helper, helperPhase: e.helperPhase,
        helperLabel: e.helperLabel, started: e.started, steps: e.steps, progress:e.progress,
      });
      const block = $('delta');
      if (!block || block.dataset.actor !== e.bot) { schedule(); return; }
      showLiveActivity(live || e);
      if (live) syncActivityAvatars();
      else schedule();
    }
    if (e.type === 'text_delta') {
      if (live) {
        live.text += e.text;
        if (live.phase !== 'streaming') {
          live.phase = 'streaming';
          live.helper = null;
          syncActivityAvatars();
        }
      }
      let el = $('delta');
      if (!el) {
        el = document.createElement('div');
        el.id = 'delta';
        el.className = 'message stream';
        $('threadContent').append(el);
      }
      el.dataset.author = byId(e.bot)?.name || '';
      if (el.dataset.actor !== e.bot) streamContents(el, e.bot, '', 'streaming');
      const waiting=state.pending.length || state.questions?.length;
      if (!waiting) showActivity('正在回复', 'streaming');
      const body = el.querySelector('.stream-text');
      body.streamSource += e.text;
      if (!body.paintTimer) body.paintTimer = setTimeout(() => {
        body.paintTimer = null;
        if (!body.isConnected) return;
        const position = reader.capture();
        body.replaceChildren(renderMarkdown(body.streamSource));
        reader.search(); reader.restore(position);
      }, 80);
      const face = el.querySelector('[data-bot]');
      if(face && !waiting && body.streamSource.length>240 && /\n\s*\n/.test(body.streamSource.slice(-e.text.length-1)) && Date.now()-Number(el.dataset.lastNod||0)>10000){face.play('nod');el.dataset.lastNod=Date.now();}
      if (face && !waiting && face.dataset.avatarState !== 'streaming') {
        face.update({ state: 'streaming' });
      }
    }
  }
  function setStreamText(body, text) {
    clearTimeout(body.paintTimer); body.paintTimer = null;
    body.streamSource = text || '';
    body.replaceChildren(renderMarkdown(body.streamSource));
  }
  function streamContents(el, id, text, phase) {
    el.dataset.actor = id;
    const name = document.createElement('small');
    if (id) {
      const live = state.live.find(l => l.bot === id);
      name.append(avatar(id, authorSize, 'live-author', live ? undefined : avatarState(phase)));
    }
    name.append(byId(id)?.name || '群聊');
    const body = document.createElement('div');
    body.className = 'stream-text message-body';
    setStreamText(body, text);
    const status = document.createElement('div');
    status.id = 'activity';
    status.setAttribute('role', 'status');
    const elapsed = document.createElement('time');
    elapsed.setAttribute('aria-hidden', 'true');
    status.append(document.createElement('span'), document.createElement('span'), elapsed);
    // Preserve a mounted approval if streaming changes the responding member.
    const decisions = el.querySelector('#decisions');
    el.replaceChildren(name, status, body);
    if (decisions) el.append(decisions);
  }
  function openImage(name, data, sourcePath, convert) {
    $('imageName').textContent = name;
    $('fullImage').alt = name;
    $('fullImage').src = data.startsWith('data:image/') ? data : 'data:image/png;base64,' + data;
    $('imageSourcePath').textContent = sourcePath || '';
    $('imageSourcePath').hidden = !sourcePath;
    $('imageAsPath').hidden = !convert;
    $('imageAsPath').onclick = convert ? () => {
      $('imageViewer').close();
      convert();
    } : null;
    $('imageViewer').showModal();
  }
  $('closeImage').onclick = () => $('imageViewer').close();
  $('fullImage').onerror = () => {
    if ($('imageViewer').open) {
      $('imageViewer').close();
      notice('无法预览这张图片，请检查文件格式或打开原件。');
    }
  };
  $('imageViewer').onclose = () => {
    $('fullImage').removeAttribute('src');
    $('imageAsPath').onclick = null;
  };
  return { renderChat, liveEvent, showActivity, streamContents, openImage, showDelivery,
    followLatest:reader.followLatest, holdPosition:reader.holdPosition, locateQuestion:dock.locate };
}
