export { dutyInterval, dutyTrigger } from '../core/duty-description.mjs';

export function nextDutyRun(duty) {
  if(!duty.enabled || !duty.due) return '';
  const stamp=new Date(duty.due).toLocaleString('zh-CN',{
    year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',
    ...(duty.kind==='timer' && {second:'2-digit'}),hour12:false
  });
  return '下次执行 '+stamp;
}
