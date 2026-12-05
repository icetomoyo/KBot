export { dutyInterval, dutyTrigger } from '../core/duty-description.mjs';
import {nextDue} from '../core/duty-time.mjs';

export function localStamp(at, seconds) {
  return new Date(at).toLocaleString('zh-CN',{
    year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',
    ...(seconds && {second:'2-digit'}),hour12:false
  });
}

export function nextDutyRun(duty) {
  if(!duty.enabled || !duty.due) return '';
  return '下次执行 '+localStamp(duty.due,new Date(duty.due).getSeconds()!==0);
}

export function previewDutyRuns(rules, now) {
  const timed=rules.filter(rule=>rule.kind!=='watch');
  const slots=timed.map(rule=>nextDue(rule,now));
  const preview=[];
  while(preview.length<3 && slots.some(at=>at!=null)) {
    const first=Math.min(...slots.filter(at=>at!=null));
    preview.push(first);
    for(const [i,rule] of timed.entries()) {
      if(slots[i]===first) slots[i]=nextDue({...rule,due:first},first);
    }
  }
  return preview;
}
