import { relative } from 'node:path';

const allDays=[0,1,2,3,4,5,6];
const workdays=[1,2,3,4,5];
const dayMs=86400000;
const calendarDays=t=>t.frequency==='weekly'?t.weekdays:t.frequency==='weekdays'?workdays:allDays;
const goalTitle=goal=>goal.trim().split(/\r?\n/,1)[0].normalize('NFKC').toLowerCase().trim().replace(/\s+/gu,' ');

function weeklyWindows({start,end,weekdays=allDays}) {
  const millis=time=>(Number(time.slice(0,2))*60+Number(time.slice(3)))*60000;
  const from=millis(start), to=millis(end)+(end<start?dayMs:0);
  // Include the preceding Saturday so Sunday 00:00 can match an overnight window.
  return [-1,...allDays].filter(day=>weekdays.includes((day+7)%7))
    .map(day=>({start:day*dayMs+from,end:day*dayMs+to}));
}

function overlappingRules(a,b) {
  if(a.kind!==b.kind) return false;
  if(a.kind==='watch') return relative(a.path,b.path)==='';
  if(a.kind==='once') return a.at===b.at;
  if(a.kind==='schedule') return a.times.some(time=>b.times.includes(time)) &&
    calendarDays(a).some(day=>calendarDays(b).includes(day));
  if(a.seconds!==b.seconds || !!a.window!==!!b.window) return false;
  const period=Math.round(a.seconds*1000);
  if(!a.window) return a.firstAt===b.firstAt ||
    (a.firstAt!=null && b.firstAt!=null && (a.firstAt-b.firstAt)%period===0);
  const other=weeklyWindows(b.window);
  return weeklyWindows(a.window).some(x=>other.some(y=>
    Math.max(x.start,y.start)<=Math.min(x.end,y.end) && (x.start-y.start)%period===0));
}

export function conflictsWithDuty(rows,goal,triggers) {
  const title=goalTitle(goal);
  return rows.some(row=>goalTitle(row.goal)===title ||
    JSON.parse(row.triggers).some(existing=>triggers.some(proposed=>overlappingRules(existing,proposed))));
}
