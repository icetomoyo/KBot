import { createHash } from 'node:crypto';
import { lstat, opendir } from 'node:fs/promises';
import { join, relative } from 'node:path';

export function nextCalendar({frequency,time,weekday}, after) {
  if (!['daily','weekdays','weekly'].includes(frequency) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time) ||
      (frequency==='weekly' && (!Number.isInteger(weekday) || weekday<0 || weekday>6)))
    throw Error('请指定有效的日历时间和星期');
  const [h,m]=time.split(':').map(Number), start=new Date(after);
  for(let offset=0;offset<=7;offset++) {
    const date=new Date(start.getFullYear(),start.getMonth(),start.getDate()+offset,h,m);
    const day=date.getDay();
    if (+date>after && (frequency==='daily' || (frequency==='weekly' ? day===weekday : day>=1 && day<=5))) return +date;
  }
  throw Error('找不到下一次日历时间');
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
