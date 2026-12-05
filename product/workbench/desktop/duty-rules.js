import {$, action, call, esc, field, option, select} from './view-elements.js';
import {dutyInterval, dutyTrigger, localStamp, previewDutyRuns} from './duty-schedule.mjs';
import {validateTimerAnchor} from '../core/duty-time.mjs';

const kinds={timer:'定时执行',schedule:'日历定时',once:'一次性提醒',watch:'文件或目录变化时'};
const button=(label,attr)=>'<button type="button" '+attr+'>'+esc(label)+'</button>';
const options=(labels,current)=>Object.entries(labels).map(([key,label])=>option(key,label,String(current))).join('');

const checkedDays=row=>[...row.querySelectorAll('[name=weekday]:checked')].map(box=>Number(box.value));
function weekdayFields(days=[]) {
  return '<div class="duty-weekdays">'+Array.from('日一二三四五六',(label,day)=>
    '<label><input type="checkbox" name="weekday" value="'+day+'"'+(days.includes(day)?' checked':'')+'>周'+label+'</label>'
  ).join('')+'</div>';
}

function calendarFields(row, rule, refresh) {
  const times=new Set(rule.times ?? ['09:00']);
  row.innerHTML=select('重复','frequency',options({daily:'每日',weekdays:'工作日',weekly:'每周'},rule.frequency))+
    weekdayFields(rule.weekdays)+'<div class="duty-times"></div><div class="duty-time-add">'+
    field('添加时间点','time','','time')+button('＋ 添加时间','data-add-time')+'</div>';
  const frequency=row.querySelector('[name=frequency]');
  const days=row.querySelector('.duty-weekdays');
  const showDays=()=>{days.hidden=frequency.value!=='weekly';};
  frequency.onchange=showDays;
  showDays();
  const add=row.querySelector('[data-add-time]');
  const picker=row.querySelector('[name=time]');
  function paintTimes() {
    const chips=row.querySelector('.duty-times');
    chips.replaceChildren();
    for(const time of [...times].sort()) {
      const chip=document.createElement('button');
      chip.type='button';
      chip.textContent=time+' ×';
      chip.setAttribute('aria-label','移除时间 '+time);
      chip.onclick=()=>{times.delete(time);paintTimes();refresh();};
      chips.append(chip);
    }
    add.disabled=times.size>=24 || !picker.value;
  }
  picker.oninput=paintTimes;
  add.onclick=()=>{
    if(picker.value) times.add(picker.value);
    picker.value='';
    paintTimes();
    refresh();
  };
  paintTimes();
  return ()=>{
    if(!times.size) throw Error('请添加至少一个时间点');
    const definition={frequency:frequency.value,times:[...times].sort()};
    if(frequency.value==='weekly') {
      definition.weekdays=checkedDays(days);
      if(!definition.weekdays.length) throw Error('请选择每周执行的星期');
    }
    return definition;
  };
}

function bindDate(input, at) {
  input.step='any';
  if(at!=null) {
    const date=new Date(at);
    input.value=new Date(at-date.getTimezoneOffset()*60000).toISOString().slice(0,-1);
  }
  // Preserve the exact instant, including the second occurrence of a repeated local hour.
  const original=input.value;
  return ()=>input.value===original ? at : input.value ? Date.parse(input.value) : undefined;
}

function onceFields(row,rule) {
  row.innerHTML=field('提醒时间（本机时间）','at','','datetime-local');
  const readAt=bindDate(row.querySelector('[name=at]'),rule.at);
  return preview=>{
    const at=readAt();
    if(!Number.isFinite(at)) throw Error('请选择单次提醒时间');
    const consumed=rule.firedAt!=null && at===rule.at;
    if(!consumed && at!==rule.at && at<=Date.now()) throw Error('单次提醒时间应晚于现在');
    return {at,...(preview && consumed && {firedAt:rule.firedAt})};
  };
}

function timerFields(row,rule) {
  const interval=dutyInterval((rule.seconds ?? 3600)*1000);
  row.innerHTML='<div class="pair">'+field('每隔','interval',interval.value,'number')+
    select('单位','unit',options({60:'分钟',3600:'小时',86400:'天',1:'秒'},interval.unit))+'</div>'+
    field('首次执行（可选）','firstAt','','datetime-local')+
    '<label class="duty-window-toggle"><input type="checkbox" name="limitWindow">限定活跃时段</label>'+
    '<div class="duty-window"><div class="pair">'+field('开始','start',rule.window?.start ?? '10:00','time')+
    field('结束','end',rule.window?.end ?? '18:00','time')+'</div><small>起始日（不选即每天）</small>'+
    weekdayFields(rule.window?.weekdays)+'</div>';
  row.querySelector('[name=interval]').step='any';
  const toggle=row.querySelector('[name=limitWindow]');
  const windowFields=row.querySelector('.duty-window');
  toggle.checked=Boolean(rule.window);
  toggle.onchange=()=>{windowFields.hidden=!toggle.checked;};
  toggle.onchange();
  const readFirst=bindDate(row.querySelector('[name=firstAt]'),rule.firstAt);
  return preview=>{
    const seconds=Number(row.querySelector('[name=interval]').value)*Number(row.querySelector('[name=unit]').value);
    if(!Number.isFinite(seconds) || seconds<5 || seconds>31536000) throw Error('间隔应在 5 秒至一年之间');
    const firstAt=readFirst();
    validateTimerAnchor({kind:'timer',firstAt},rule,Date.now());
    const definition={seconds,...(firstAt!=null && {firstAt})};
    if(toggle.checked) {
      const start=row.querySelector('[name=start]').value,end=row.querySelector('[name=end]').value;
      if(!start || !end || start===end) throw Error('请指定有效且不同的时段起止时间');
      const weekdays=checkedDays(windowFields);
      definition.window={start,end,...(weekdays.length && {weekdays})};
    } else if(preview && !rule.window && seconds===rule.seconds && firstAt===rule.firstAt && rule.due!=null) {
      definition.due=rule.due;
    }
    return definition;
  };
}

function watchFields(row,rule,refresh) {
  row.innerHTML=field('观察文件或目录（目录内最多 4 层、2048 项）','path',rule.path)+
    button('选择文件','data-file')+button('选择目录','data-folder');
  const path=row.querySelector('[name=path]');
  for(const [selector,op] of [['[data-file]','pickFile'],['[data-folder]','pickFolder']]) {
    row.querySelector(selector).onclick=action(async()=>{
      const picked=await call(op);
      const value=Array.isArray(picked)?picked[0]:picked;
      if(value) {path.value=value;refresh();}
    });
  }
  return ()=>({path:path.value});
}

export function bindDutyRules(initial=[{kind:'timer'}]) {
  const list=$('dutyRules');
  const add=$('addDutyRule');
  const readers=new Map();
  const rules=(preview=false)=>Array.from(readers.values(),read=>read(preview));
  function refresh() {
    const summary=$('dutySummary');
    try {
      const triggers=rules(true);
      summary.textContent=dutyTrigger({triggers});
      const dates=previewDutyRuns(triggers,Date.now());
      if(dates.length) {
        const preview=document.createElement('div');
        preview.append('预计执行：');
        for(const at of dates) {
          const time=document.createElement('time');
          time.dateTime=new Date(at).toISOString();
          time.textContent=localStamp(at,new Date(at).getSeconds()!==0);
          preview.append(time);
        }
        summary.append(preview);
      }
    } catch(e) {summary.textContent=e.message;}
  }
  function limits() {
    add.disabled=readers.size>=10;
    for(const remove of list.querySelectorAll('[data-remove-rule]')) remove.disabled=readers.size===1;
  }
  function append(saved) {
    const id=saved.id ?? crypto.randomUUID();
    const row=document.createElement('fieldset');
    row.innerHTML='<legend>触发规则</legend>'+select('触发方式','kind',options(kinds,saved.kind))+
      '<div data-settings></div>'+button('移除规则','data-remove-rule');
    list.append(row);
    const kind=row.querySelector('[name=kind]');
    const settings=row.querySelector('[data-settings]');
    function configure() {
      const render={timer:timerFields,schedule:calendarFields,once:onceFields,watch:watchFields}[kind.value];
      const read=render(settings,saved.kind===kind.value?saved:{},refresh);
      readers.set(row,preview=>({id,kind:kind.value,...read(preview)}));
    }
    configure();
    kind.onchange=()=>{configure();refresh();};
    row.querySelector('[data-remove-rule]').onclick=()=>{
      readers.delete(row); row.remove(); limits(); refresh();
    };
    limits();
  }
  for(const rule of initial) append(rule);
  add.onclick=()=>{append({kind:'timer'});refresh();};
  list.oninput=list.onchange=refresh;
  refresh();
  return rules;
}
