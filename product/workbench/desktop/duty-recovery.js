import {action,call} from './view-elements.js';

export const recoveryModes=[
  ['verify_resume','核对并续跑'],
  ['skip_resume','跳过本次并恢复排程']
];

export function reviewDescription(duty){
  const info=duty.interruption;
  if(!info)return '上次执行中断，实际结果待核对。';
  return [info.at && new Date(info.at).toLocaleString(),info.reason,
    info.fileCount>0 && '已登记 '+info.fileCount+' 个文件',
    info.stepCount>0 && '已记录 '+info.stepCount+' 个步骤'].filter(Boolean).join(' · ');
}

export function recoveryActions(parent,duty,busy,refresh){
  const actions=document.createElement('div');
  actions.className='duty-recovery-actions';
  for(const [mode,label] of recoveryModes){
    const button=document.createElement('button');
    button.type='button';button.textContent=label;button.dataset.action=mode;button.disabled=busy;
    if(busy)button.title='当前会话结束工作后即可恢复';
    button.onclick=action(async()=>{
      for(const peer of actions.children)peer.disabled=true;
      try{await call('recoverDuty',{id:duty.id,mode});}
      finally{
        if(actions.isConnected)for(const peer of actions.children)peer.disabled=busy;
        await refresh();
      }
    });
    actions.append(button);
  }
  parent.append(actions);
}

export function renderDutyBanner(banner,duties,busyChats,refresh){
  const pending=duties.filter(d=>d.state==='待核对');
  const signature=JSON.stringify(pending.map(d=>[d.id,d.goal,d.interruption,busyChats.includes(d.chat)]));
  if(banner.dataset.signature===signature)return;
  banner.dataset.signature=signature;
  banner.hidden=!pending.length;
  banner.replaceChildren();
  for(const duty of pending){
    const row=document.createElement('div'),text=document.createElement('strong');
    text.textContent='长期职责「'+duty.goal+'」上次执行中断，已暂停等待核对';
    text.title=reviewDescription(duty);
    row.append(text);
    recoveryActions(row,duty,busyChats.includes(duty.chat),refresh);
    banner.append(row);
  }
}
