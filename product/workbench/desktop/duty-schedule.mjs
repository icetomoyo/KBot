const units = [[86400,'天'],[3600,'小时'],[60,'分钟'],[1,'秒']];

export function dutyInterval(period) {
  const seconds=period/1000;
  const [unit,label]=units.find(([size])=>seconds>=size && seconds%size===0) || units.at(-1);
  return {value:seconds/unit,unit,label};
}

function ruleSummary(rule) {
  if(rule.kind==='once') {
    const stamp=new Date(rule.at).toLocaleString('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false});
    return rule.firedAt!=null?'已完成（原定 '+stamp+'）':'一次性 '+stamp+'（本机时间）';
  }
  if(rule.kind==='watch') return '文件或目录变化时 · '+rule.path;
  if(rule.kind==='schedule') {
    const days=(rule.weekdays ?? [rule.weekday]).map(d=>'日一二三四五六'[d]).join('、');
    const repeat={daily:'每日',weekdays:'工作日',weekly:'每周'+days};
    return repeat[rule.frequency]+' '+(rule.times ?? [rule.time]).join('、')+'（本机时间）';
  }
  const {value,label}=dutyInterval(rule.period ?? rule.seconds*1000);
  if(rule.window) {
    const {start,end,weekdays}=rule.window;
    const days=weekdays?'每周'+weekdays.map(d=>'日一二三四五六'[d]).join('、'):'每日';
    return days+' '+start+'–'+end+' 每 '+value+' '+label;
  }
  return '每 '+value+' '+label+'执行一次';
}
export function dutyTrigger(duty) {
  if(duty.triggers?.length) return duty.triggers.map(ruleSummary).join('；');
  return ruleSummary({...duty,...JSON.parse(duty.calendar || '{}')});
}

export function nextDutyRun(duty) {
  if(!duty.enabled || !duty.due) return '';
  const stamp=new Date(duty.due).toLocaleString('zh-CN',{
    year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',
    ...(duty.kind==='timer' && {second:'2-digit'}),hour12:false
  });
  return '下次执行 '+stamp;
}
