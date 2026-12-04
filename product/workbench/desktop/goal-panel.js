import {$,byId,state,selected,call,action} from './view-elements.js';

const labels={active:'进行中',waiting_team:'等待同事推进',paused:'已暂停',blocked:'阻塞待处理',budget_limited:'已达预算',complete:'已完成'};
export function goalPanel({refresh}){
  const dialog=$('goalDialog'), bar=$('goalBar'), form=$('goalForm');
  let intent,rendered;
  function open(adding=false){
    const g=state.longGoal;
    intent={chat:selected,action:adding?'resume':'start',goalId:g?.id};
    form.reset();$('goalError').textContent='';
    $('goalObjectiveLabel').hidden=$('goalCriteriaLabel').hidden=adding;
    $('goalObjective').required=!adding;
    $('goalTitle').textContent=adding?'追加目标预算':'启动长程目标';
    $('goalApply').textContent=adding?'追加并恢复':'启动目标';
    $('goalPreset').value=adding?'custom':'2000000';
    $('goalBudget').hidden=!adding;
    if(adding)$('goalBudget').value=Math.max(g.tokensUsed+500000,g.tokenBudget+500000);
    const members=selected==='kbot'?state.bots:[byId(selected)];
    $('goalPermission').textContent=members.some(b=>b.mode==='ask-on-write')?'团队中有同事设置了写入需确认，运行中可能需要你批准操作。':'';
    dialog.showModal();
  }
  $('openGoal').onclick=()=>open();
  $('goalCancel').onclick=()=>dialog.close();
  $('goalPreset').onchange=()=>{$('goalBudget').hidden=$('goalPreset').value!=='custom';};
  form.onsubmit=async e=>{
    e.preventDefault();if(!intent || intent.chat!==selected)return;
    const tokenBudget=Number($('goalPreset').value==='custom'?$('goalBudget').value:$('goalPreset').value);
    if(!Number.isSafeInteger(tokenBudget) || tokenBudget<=0 || (intent.action==='resume' && tokenBudget<=state.longGoal.tokensUsed)){
      $('goalError').textContent='请输入高于已用额度的正整数预算';return;
    }
    $('goalApply').disabled=true;
    try {
      await call('goalControl',{...intent,objective:$('goalObjective').value,criteria:$('goalCriteria').value,tokenBudget});
      dialog.close();await refresh();
    } catch(err){$('goalError').textContent=err.message;} finally {$('goalApply').disabled=false;}
  };
  function render(c){
    if(dialog.open && intent?.chat!==selected)dialog.close();
    const direct=c.kind==='direct' && !c.archived && byId(c.id)?.engine==='kodax',g=state.longGoal;
    $('openGoal').hidden=!direct || !!g;bar.hidden=!direct || !g;
    if(bar.hidden){rendered=undefined;return;}
    const key=JSON.stringify([c.id,g,state.busyChats.includes(c.id)]);
    if(key===rendered)return;
    rendered=key;
    bar.replaceChildren();
    const title=document.createElement('strong'),status=document.createElement('span'),meter=document.createElement('progress'),count=document.createElement('small');
    title.textContent=g.objective;title.title=g.criteria || g.objective;
    status.textContent=(g.recovered?'上次有未完成的长程目标 · ':'')+(labels[g.status] || g.status);
    if(g.team?.length)status.textContent+=' · '+g.team.map(w=>w.name+'（'+w.state+'）').join('、');
    if(g.unsettled?.length)status.textContent+=' · 子单记账待核对';
    status.className='goal-status';
    meter.max=g.tokenBudget;meter.value=g.tokensUsed;meter.setAttribute('aria-label','Token 用量');
    count.textContent=g.tokensUsed.toLocaleString()+' / '+g.tokenBudget.toLocaleString()+' tokens';
    bar.append(title,status,meter,count);
    function button(text,fn){const b=document.createElement('button');b.textContent=text;b.onclick=action(fn);bar.append(b);}
    const control=async name=>{await call('goalControl',{chat:c.id,goalId:g.id,action:name});await refresh();};
    if(['active','waiting_team'].includes(g.status))button('暂停',()=>control('pause'));
    if(g.status==='paused')button(g.recovered?'点此恢复':'恢复',()=>control('resume'));
    if(['paused','budget_limited'].includes(g.status))button('追加预算',()=>open(true));
    if(!state.busyChats.includes(c.id) && !g.team.length)button('清除',()=>control('clear'));
  }
  return {render};
}
