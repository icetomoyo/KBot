// Local wall-clock rules shared by the scheduler and the desktop preview.
function localSlot(day, offset, time) {
  const [hour, minute] = time.split(':').map(Number);
  return new Date(day.getFullYear(), day.getMonth(), day.getDate() + offset, hour, minute);
}

function windowBounds(window, day, offset) {
  const start = localSlot(day, offset, window.start);
  if (window.weekdays && !window.weekdays.includes(start.getDay())) return null;
  const overnight = window.start > window.end;
  return { start: +start, end: +localSlot(day, offset + Number(overnight), window.end) };
}

export function withinWindow(window, now) {
  const day = new Date(now);
  for (const offset of [-1, 0]) {
    const bounds = windowBounds(window, day, offset);
    if (bounds && bounds.start <= now && now <= bounds.end) return true;
  }
  return false;
}

function nextWindowSlot(trigger, now, period) {
  const earliest = Math.max(now + 1, trigger.firstAt ?? -Infinity);
  const day = new Date(earliest);
  for (let offset = -1; offset <= 7; offset++) {
    const bounds = windowBounds(trigger.window, day, offset);
    if (!bounds) continue;
    const steps = Math.max(0, Math.ceil((earliest - bounds.start) / period));
    const slot = bounds.start + steps * period;
    if (slot <= bounds.end) return slot;
  }
  throw Error('找不到下一次时段内的执行时间');
}

export function nextCalendar({frequency,times,weekdays}, after) {
  const start=new Date(after);
  for(let offset=0;offset<=7;offset++) {
    for(const time of times) {
      const date=localSlot(start,offset,time);
      const day=date.getDay();
      if (+date>after && (frequency==='daily' || (frequency==='weekly' ? weekdays.includes(day) : day>=1 && day<=5))) return +date;
    }
  }
  throw Error('找不到下一次日历时间');
}

export function nextDue(trigger,now) {
  if(trigger.kind==='schedule') return nextCalendar(trigger,now);
  if(trigger.kind==='once') return trigger.firedAt==null && trigger.at>now ? trigger.at : null;
  const period=Math.round(trigger.seconds*1000);
  if(trigger.window) return nextWindowSlot(trigger,now,period);
  if(trigger.due!=null) return trigger.due+Math.max(0,Math.floor((now-trigger.due)/period)+1)*period;
  const first=trigger.firstAt ?? now+period;
  if(first<=now) throw Error('首次执行时间应晚于现在');
  return first;
}
