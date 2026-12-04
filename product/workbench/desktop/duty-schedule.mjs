const units = [[86400,'天'],[3600,'小时'],[60,'分钟'],[1,'秒']];

export function dutyInterval(period) {
  const seconds=period/1000;
  const [unit,label]=units.find(([size])=>seconds>=size && seconds%size===0) || units.at(-1);
  return {value:seconds/unit,unit,label};
}

export function dutyTrigger(duty) {
  if(duty.kind==='watch') return '文件或目录变化时 · '+duty.path;
  if(duty.kind==='schedule') {
    const rule=JSON.parse(duty.calendar);
    const repeat={daily:'每日',weekdays:'工作日',weekly:'每周'+'日一二三四五六'[rule.weekday]};
    return repeat[rule.frequency]+' '+rule.time+'（本机时间）';
  }
  const {value,label}=dutyInterval(duty.period);
  return '每 '+value+' '+label+'执行一次';
}

export function nextDutyRun(duty) {
  if(!duty.enabled || duty.kind==='watch' || !duty.due) return '';
  const stamp=new Date(duty.due).toLocaleString('zh-CN',{
    year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',
    ...(duty.kind==='timer' && {second:'2-digit'}),hour12:false
  });
  return '下次执行 '+stamp;
}
