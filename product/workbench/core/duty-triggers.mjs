import { createHash, randomUUID } from 'node:crypto';
import { lstat, opendir } from 'node:fs/promises';
import { isAbsolute, join, relative } from 'node:path';

export function legacyTrigger(row) {
  const id=randomUUID();
  if(row.kind==='watch') return {id,kind:'watch',path:row.path,marker:row.marker};
  if(row.kind==='schedule') {
    const {frequency,time,weekday}=JSON.parse(row.calendar);
    return {id,kind:'schedule',frequency,times:[time],...(frequency==='weekly' && {weekdays:[weekday]}),due:row.due};
  }
  return {id,kind:'timer',seconds:row.period/1000,due:row.due};
}

const localTime=/^([01]\d|2[0-3]):[0-5]\d$/;

export function triggerDefinition(raw) {
  if(!raw || typeof raw!=='object') throw Error('请指定触发规则');
  const {kind}=raw;
  if(kind==='watch') {
    if(typeof raw.path!=='string' || !isAbsolute(raw.path)) throw Error('请选择需要关注的文件或目录');
    return {kind,path:raw.path};
  }
  if(kind==='timer') {
    const {seconds=3600}=raw;
    if(!Number.isFinite(seconds) || seconds<5 || seconds>31536000) throw Error('间隔应在 5 秒至一年之间');
    const firstAt=typeof raw.firstAt==='string'?Date.parse(raw.firstAt):raw.firstAt;
    if(raw.firstAt!=null && raw.firstAt!=='' && !Number.isFinite(firstAt)) throw Error('请指定有效的首次执行时间');
    return {kind,seconds:Math.round(seconds*1000)/1000,...(Number.isFinite(firstAt) && {firstAt})};
  }
  if(kind!=='schedule') throw Error('请说明职责目标和触发条件');
  const {frequency,times= [raw.time],weekdays= [raw.weekday]}=raw;
  if(!['daily','weekdays','weekly'].includes(frequency) || !Array.isArray(times) ||
     !times.length || times.some(t=>typeof t!=='string' || !localTime.test(t)))
    throw Error('请指定有效的日历时间和星期');
  const slots=[...new Set(times)].sort();
  if(slots.length>24) throw Error('每条规则最多支持 24 个时间点');
  if(frequency!=='weekly') return {kind,frequency,times:slots};
  if(!Array.isArray(weekdays) || !weekdays.length || weekdays.some(d=>!Number.isInteger(d) || d<0 || d>6))
    throw Error('请指定有效的日历时间和星期');
  return {kind,frequency,times:slots,weekdays:[...new Set(weekdays)].sort((a,b)=>a-b)};
}

export function nextCalendar({frequency,times,weekdays}, after) {
  const start=new Date(after);
  for(let offset=0;offset<=7;offset++) {
    for(const time of times) {
      const [h,m]=time.split(':').map(Number);
      const date=new Date(start.getFullYear(),start.getMonth(),start.getDate()+offset,h,m);
      const day=date.getDay();
      if (+date>after && (frequency==='daily' || (frequency==='weekly' ? weekdays.includes(day) : day>=1 && day<=5))) return +date;
    }
  }
  throw Error('找不到下一次日历时间');
}
export function nextDue(trigger,now) {
  if(trigger.kind==='schedule') return nextCalendar(trigger,now);
  const period=Math.round(trigger.seconds*1000);
  if(trigger.due!=null) return trigger.due+Math.max(0,Math.floor((now-trigger.due)/period)+1)*period;
  const first=trigger.firstAt ?? now+period;
  if(first<=now) throw Error('首次执行时间应晚于现在');
  return first;
}

export function dutyDue(triggers) {
  const dates=triggers.filter(t=>t.due!=null).map(t=>t.due);
  return dates.length ? Math.min(...dates) : null;
}

export function primaryProjection([t]) {
  const calendar=t.kind==='schedule'?JSON.stringify({
    frequency:t.frequency,time:t.times[0],...(t.frequency==='weekly' && {weekday:t.weekdays[0]})
  }):null;
  return {kind:t.kind,period:Math.round((t.seconds ?? 3600)*1000),calendar,path:t.path ?? '',marker:t.marker ?? ''};
}
export async function fingerprint(path,guard) {
  const root=guard(path);
  let info;
  try {info=await lstat(root);} catch(e){if(e.code==='ENOENT')return 'missing';throw e;}
  if(!info.isDirectory()) return info.mtimeMs+'/'+info.size;
  const queue=[[root,0]], files=[];let visited=0;
  while(queue.length) {
    const [dir,depth]=queue.pop();
    let directory;
    try { directory=await opendir(guard(dir)); }
    catch(e) { if(e.code==='ENOENT' || e.code==='ENOTDIR') continue; throw e; }
    for await(const ent of directory) {
      if(ent.isSymbolicLink() || ['.git','node_modules'].includes(ent.name.toLowerCase()))continue;
      if(++visited>2048) throw Error('目录超过 2048 项，请选择更小的观察范围');
      const file=join(dir,ent.name);
      try {
        guard(file);
        if(ent.isDirectory() && depth<3) queue.push([file,depth+1]);
        else if(ent.isFile()) {
          const s=await lstat(file);
          files.push(JSON.stringify([relative(root,file),s.mtimeMs,s.size,s.ctimeMs,s.ino]));
        }
      } catch(e){ if(!['ENOENT','E_PRIVATE_PATH','E_PATH_ALIAS','E_WORKSPACE_PATH'].includes(e.code))throw e; }
    }
  }
  return createHash('sha256').update(files.sort().join('\n')).digest('hex');
}
