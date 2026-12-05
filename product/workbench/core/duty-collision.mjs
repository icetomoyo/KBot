import { relative } from 'node:path';
import { nextDue, windowBounds } from './duty-time.mjs';

const allDays=[0,1,2,3,4,5,6];
const workdays=[1,2,3,4,5];
const dayMs=86400000;
const calendarDays=t=>t.frequency==='weekly'?t.weekdays:t.frequency==='weekdays'?workdays:allDays;
const goalTitle=goal=>goal.trim().split(/\r?\n/,1)[0].normalize('NFKC').toLowerCase().trim().replace(/\s+/gu,' ');
const millis=time=>(Number(time.slice(0,2))*60+Number(time.slice(3)))*60000;
const period=t=>Math.round(t.seconds*1000);

function gcd(a,b) {
  while(b) [a,b]=[b,a%b];
  return a;
}

// Represent recurring local slots as finite progressions on a Sunday-based week.
function weeklySlots(rule) {
  if(rule.kind==='schedule') return calendarDays(rule).flatMap(day=>rule.times.map(time=>{
    const at=day*dayMs+millis(time);
    return {start:at,end:at,step:1};
  }));
  const {start,end,weekdays=allDays}=rule.window;
  const from=millis(start),to=millis(end)+(end<start?dayMs:0);
  return [-1,...allDays].filter(day=>weekdays.includes((day+7)%7))
    .map(day=>({start:day*dayMs+from,end:day*dayMs+to,step:period(rule)}));
}

function shareSlot(a,b) {
  const start=Math.max(a.start,b.start),end=Math.min(a.end,b.end);
  if(start>end || (a.start-b.start)%gcd(a.step,b.step)!==0) return false;
  // Check only the sparser progression inside the common part of the windows.
  const [scan,other]=a.step>b.step?[a,b]:[b,a];
  const first=scan.start+Math.ceil((start-scan.start)/scan.step)*scan.step;
  for(let at=first;at<=end;at+=scan.step) if((at-other.start)%other.step===0) return true;
  return false;
}

// Inverse for coprime integers. Multiplying the result by a millisecond phase
// can exceed Number's exact integer range for supported intervals.
function modularInverse(value,modulus) {
  let a=value,b=modulus,x=1n,y=0n;
  while(b) {
    const quotient=a/b;
    [a,b]=[b,a%b];
    [x,y]=[y,x-quotient*y];
  }
  return x;
}

function laterFixedMatch(fixed,local,from,after) {
  const anchor=nextDue(fixed,after),step=period(fixed);
  const date=new Date(anchor);
  if(!Number.isSafeInteger(anchor) || !Number.isFinite(+date)) return false;
  const anchorPhase=date.getDay()*dayMs+((date.getHours()*60+date.getMinutes())*60+date.getSeconds())*1000+date.getMilliseconds();
  const offsets=new Set([date.getTimezoneOffset()]);
  for(let at=from;at<=after;at+=dayMs) offsets.add(new Date(at).getTimezoneOffset());
  const week=7*dayMs,divisor=gcd(step,week);
  const cycle=BigInt(week/divisor),inverse=modularInverse(BigInt(step/divisor),cycle);
  // A solution returns every strideWeeks. After 20871 weeks, the Gregorian
  // date and weekday repeat, including annual weekday-based DST transitions.
  const strideWeeks=step/divisor,stride=BigInt(strideWeeks)*BigInt(week);
  const seasons=20871/gcd(strideWeeks,20871);
  const checked=new Set(),slots=weeklySlots(local);
  function hasActualMatch(difference) {
    // Solve anchor + n * step = local slot (mod one week). Several
    // local slots or offsets can yield the same sequence of candidates.
    const residue=BigInt(difference/divisor)*inverse%cycle;
    const n=(residue+cycle)%cycle;
    if(checked.has(n)) return false;
    checked.add(n);
    let instant=BigInt(anchor)+n*BigInt(step);
    for(let i=0;i<seasons && instant<=8640000000000000n;i++,instant+=stride) {
      const at=Number(instant);
      if(nextDue(local,at-1)===at) return true;
    }
    return false;
  }
  for(const offset of offsets) {
    const phase=anchorPhase+(date.getTimezoneOffset()-offset)*60000;
    for(const slot of slots) {
      if((slot.start-phase)%gcd(slot.step,divisor)!==0) continue;
      for(let time=slot.start;time<=slot.end;time+=slot.step) {
        const difference=time-phase;
        if(difference%divisor===0 && hasActualMatch(difference)) return true;
      }
    }
  }
  return false;
}

function fixedMeetsLocal(fixed,local) {
  // Compare real instants over two full years from the first shared active date.
  // Wall time and a rolling interval can change relative phase when clocks shift.
  const from=Math.max(fixed.due,local.due);
  const first=nextDue(fixed,from-1),step=period(fixed);
  const horizon=new Date(from);
  horizon.setFullYear(horizon.getFullYear()+2);
  if(step>=dayMs) {
    for(let at=first;at<=horizon;at+=step) if(nextDue(local,at-1)===at) return true;
  } else if(local.kind==='schedule') {
    for(let at=nextDue(local,from-1);at<=horizon;at=nextDue(local,at))
      if((at-first)%step===0) return true;
  } else {
    const day=new Date(from);
    const fixedSlots={start:first,end:+horizon,step};
    const days=Math.ceil((horizon-from)/dayMs);
    for(let offset=-1;offset<=days+1;offset++) {
      const bounds=windowBounds(local.window,day,offset);
      if(bounds && shareSlot(fixedSlots,{...bounds,step:period(local)})) return true;
    }
  }
  return laterFixedMatch(fixed,local,from,+horizon);
}

function overlappingRules(a,b) {
  if(a.kind==='watch' || b.kind==='watch')
    return a.kind===b.kind && relative(a.path,b.path)==='';
  if(a.kind==='once' || b.kind==='once') {
    const [once,other]=a.kind==='once'?[a,b]:[b,a];
    return once.firedAt==null && other.due!=null && once.at>=other.due && nextDue(other,once.at-1)===once.at;
  }
  const isFixed=t=>t.kind==='timer' && !t.window;
  if(isFixed(a) && isFixed(b)) return (a.due-b.due)%gcd(period(a),period(b))===0;
  if(isFixed(a)) return fixedMeetsLocal(a,b);
  if(isFixed(b)) return fixedMeetsLocal(b,a);
  const other=weeklySlots(b);
  return weeklySlots(a).some(x=>other.some(y=>shareSlot(x,y)));
}

export function conflictsWithDuty(rows,goal,triggers) {
  const title=goalTitle(goal);
  return rows.some(row=>goalTitle(row.goal)===title ||
    JSON.parse(row.triggers).some(existing=>triggers.some(proposed=>overlappingRules(existing,proposed))));
}
