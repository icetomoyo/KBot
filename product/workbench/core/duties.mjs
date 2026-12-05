import { randomUUID } from 'node:crypto';
import { nextCalendar, fingerprint } from './duty-triggers.mjs';
import { isAbsolute } from 'node:path';

export function duties(
  store,
  dispatch,
  notify,
  clock = Date.now,
  busy = () => false,
  closing = () => false,
  guard = path => path,
  validateOwner = () => {}
) {
  let ticking = false;
  store.run("UPDATE duties SET state='待核对', enabled=0 WHERE state='执行中'");
  store.run("UPDATE duties SET state='待补查' WHERE enabled=1 AND state='巡查中'");
  store.run("UPDATE duties SET state='已暂停' WHERE enabled=0 AND state='巡查中'");
  function definition({goal,kind='timer',seconds=3600,frequency,time,weekday,path='',missed='merge'}) {
    if (typeof goal!=='string' || !goal.trim() || !['watch','timer','schedule'].includes(kind) || !['merge','skip'].includes(missed))
      throw Error('请说明职责目标和触发条件');
    if (kind==='watch' && !isAbsolute(path)) throw Error('请选择需要关注的文件或目录');
    if (!Number.isFinite(seconds) || seconds<5 || seconds>31536000) throw Error('间隔应在 5 秒至一年之间');
    const calendar=kind==='schedule' ? JSON.stringify(frequency==='weekly'?{frequency,time,weekday}:{frequency,time}) : null;
    if (calendar) nextCalendar(JSON.parse(calendar),clock());
    return {goal:goal.trim(),kind,period:Math.round(seconds*1000),path:kind==='watch'?path:'',missed,calendar};
  }
  function nextDue(d,firstAt) {
    const now=clock();
    const due=d.calendar ? nextCalendar(JSON.parse(d.calendar),now) : d.kind==='timer' && firstAt ? Date.parse(firstAt) : now+d.period;
    if (!Number.isFinite(due) || due<=now) throw Error('首次执行时间应晚于现在');
    return due;
  }
  function futureDue(d,now) {
    if(d.kind==='schedule')return nextCalendar(JSON.parse(d.calendar),now);
    if(d.kind==='timer' && d.due>0)return d.due+Math.max(0,Math.floor((now-d.due)/d.period)+1)*d.period;
    return now+d.period;
  }
  function sameTrigger(a,b) {
    if(a.kind!==b.kind) return false;
    if(a.kind==='watch') return a.path===b.path;
    if(a.kind==='timer') return a.period===b.period;
    const x=JSON.parse(a.calendar),y=JSON.parse(b.calendar);
    return x.frequency===y.frequency && x.time===y.time && (x.frequency!=='weekly'||x.weekday===y.weekday);
  }
  const collision=()=>Object.assign(Error('该同事在此会话已有相同触发条件的职责。先用 manage_duty.list 核对，修改原职责用 update。确需并行新建独立职责才传 separate=true。'),{code:'E_DUTY_ACTION'});
  async function create(input, fromTool=false) {
    const {chat,bot}=input;
    const d=definition(input);
    const {goal,kind,period,path,missed,calendar}=d;
    const marker=kind==='watch'?await fingerprint(path,guard):'';
    const firstDue=nextDue(d,input.firstAt);
    if(fromTool) {
      const matches=store.all('SELECT * FROM duties WHERE chat=? AND bot=? AND kind=?',chat,bot,kind)
        .filter(row=>sameTrigger(row,d) && (kind!=='timer' || !input.firstAt || row.due===firstDue));
      const same=matches.find(row=>row.goal===goal && row.missed===missed && row.enabled);
      if(same) return same.id;
      if(matches.length && input.separate!==true) throw collision();
    }
    const id=randomUUID();
    store.run(
      'INSERT INTO duties(id,chat,bot,goal,kind,period,path,due,marker,missed,enabled,state,lastAdvice,calendar,createdBy) VALUES(?,?,?,?,?,?,?,?,?,?,1,?,?,?,?)',
      id,
      chat,
      bot,
      goal,
      kind,
      period,
      path,
      firstDue,
      marker,
      missed,
      '就绪',
      '', calendar, fromTool ? input.createdBy : null
    );
    notify();
    return id;
  }
  async function update({id,...patch}) {
    const get=()=>store.one('SELECT * FROM duties WHERE id=?',id);
    const old=get();
    if(!old) throw Error('找不到职责');
    if(['执行中','巡查中'].includes(old.state)) throw Error('职责本期正在执行，请在完成后修改');
    const kind=patch.kind ?? old.kind;
    const calendar=JSON.parse(old.calendar || '{}');
    const allowed=kind==='schedule' ? ['frequency','time',...((patch.frequency??calendar.frequency)==='weekly'?['weekday']:[])]
      : kind==='watch'?['path']:['seconds','firstAt'];
    for(const field of ['frequency','time','weekday','path','seconds','firstAt']) {
      if(patch[field]!=null && patch[field]!=='' && !allowed.includes(field))
        throw Object.assign(Error('当前触发方式 '+kind+' 不支持修改 '+field+'，更换方式请同时指定 kind 和对应触发条件。'),{code:'E_DUTY_ACTION'});
    }
    const d=definition({...old,...calendar,seconds:old.period/1000,...patch});
    const reset=!sameTrigger(old,d) || (d.kind==='timer' && patch.firstAt);
    const marker=reset && d.kind==='watch' ? await fingerprint(d.path,guard) : reset?'':old.marker;
    if(JSON.stringify(get())!==JSON.stringify(old)) throw Error('职责已变化，请重新核对');
    store.run('UPDATE duties SET goal=?,kind=?,period=?,path=?,missed=?,calendar=?,due=?,marker=? WHERE id=?',
      d.goal,d.kind,d.period,d.path,d.missed,d.calendar,reset?nextDue(d,patch.firstAt):old.due,marker,id);
    notify();
    return id;
  }
  async function tick({ wake = false } = {}) {
    if (ticking) return;
    ticking = true;
    const started = [];
    try {
      for (const d of store.all(
        "SELECT * FROM duties WHERE enabled=1 AND state IN ('就绪','待补查')"
      )) {
        if (busy(d.chat) && !(wake && d.missed==='skip')) continue;
        const now = clock();
        let marker = d.marker;
        if (d.kind === 'watch') {
          try {
            marker = await fingerprint(d.path,guard);
            if (closing()) return;
          } catch (e) {
            if (closing()) return;
            if (JSON.stringify(store.one('SELECT * FROM duties WHERE id=?',d.id))!==JSON.stringify(d)) continue;
            store.run("UPDATE duties SET state='待核对',enabled=0,reviewNote=? WHERE id=?",e.code==='E_PRIVATE_PATH'?'观察路径属于工作台私有范围。':'无法读取观察范围，请核对目录和访问权限。',d.id);
            store.append(d.chat,'system','观察已暂停：'+(e.code==='E_PRIVATE_PATH'?'路径属于工作台私有范围。':'请核对目录范围和访问权限。'));
            notify();continue;
          }
          if (marker === d.marker && d.state !== '待补查') continue;
        } else if (now < d.due && d.state !== '待补查') continue;
        const next = futureDue(d,now);
        const skip =
          d.state !== '待补查' &&
          d.missed === 'skip' &&
          ((wake && (d.kind==='watch' || now>d.due)) || (d.kind==='schedule' && now-d.due>=60000) || (d.kind === 'timer' && now - d.due >= d.period));
        if (!skip && busy(d.chat)) continue;
        if (JSON.stringify(store.one('SELECT * FROM duties WHERE id=?',d.id))!==JSON.stringify(d)) continue;
        const result = store.run(
          'UPDATE duties SET state=?,due=?,marker=? WHERE id=? AND enabled=1 AND state=?',
          skip ? '就绪' : '巡查中',
          next,
          marker,
          d.id,
          d.state
        );
        if (!result.changes || skip) continue;
        started.push(
          (async () => {
            try {
              await dispatch(d);
              store.run(
                "UPDATE duties SET state='就绪' WHERE id=? AND state IN ('巡查中','执行中')",
                d.id
              );
            } catch {
              if (!closing())
                store.run(
                  "UPDATE duties SET state='待核对',enabled=0 WHERE id=? AND state IN ('巡查中','执行中')",
                  d.id
                );
            }
            notify();
          })()
        );
      }
    } finally {
      ticking = false;
    }
    await Promise.all(started);
  }
  async function runNow(id,claim) {
    const duty = store.one('SELECT * FROM duties WHERE id=?', id);
    if (!duty) throw Error('找不到职责');
    if (busy(duty.chat) || !['就绪', '已暂停', '待补查'].includes(duty.state))
      throw Error('请先结束当前工作，或核对上次结果');
    store.atomic(()=>{
      claim?.();
      store.run("UPDATE duties SET state='巡查中' WHERE id=?", id);
    });
    return executeNow(duty);
  }
  async function resumeWatch(duty){
    const marker=await fingerprint(duty.path,guard);
    if(closing())throw Error('工作台正在关闭');
    validateOwner(duty);
    if(JSON.stringify(store.one('SELECT * FROM duties WHERE id=?',duty.id))!==JSON.stringify(duty))throw Error('职责已变化，请重新核对');
    store.run("UPDATE duties SET state='就绪',enabled=1,marker=?,due=? WHERE id=?",marker,futureDue(duty,clock()),duty.id);
    notify();
  }
  async function recover({id,mode}) {
    if(!['verify_resume','skip_resume'].includes(mode))throw Error('请选择有效的职责恢复方式');
    const duty=store.one('SELECT * FROM duties WHERE id=?',id);
    if(duty?.state!=='待核对')throw Error('此职责已处理或无需核对');
    validateOwner(duty);
    const marker=duty.kind==='watch'?await fingerprint(duty.path,guard):duty.marker;
    const verify=mode==='verify_resume';
    store.atomic(()=>{
      if(closing() || busy(duty.chat))throw Error('请先结束会话中的当前工作');
      validateOwner(duty);
      if(JSON.stringify(store.one('SELECT * FROM duties WHERE id=?',id))!==JSON.stringify(duty))throw Error('职责已变化，请重新核对');
      // Claim even the read-only part of a recovery as 执行中. A second crash requires another explicit recovery.
      store.run('UPDATE duties SET enabled=1,state=?,due=?,marker=?,reviewNote=NULL WHERE id=?',
        verify?'执行中':'就绪',futureDue(duty,clock()),marker,id);
    });
    if(verify)return executeNow(duty,true);
    notify();
  }
  async function executeNow(duty,recovering=false) {
    const {id}=duty;
    notify();
    try {
      await dispatch(duty,recovering);
      if(recovering){
        if(closing())return;
        const latest=store.one("SELECT * FROM duties WHERE id=? AND state='执行中'",id);
        if(latest){
          const marker=latest.kind==='watch'?await fingerprint(latest.path,guard):latest.marker;
          if(closing())return;
          store.run("UPDATE duties SET due=?,marker=? WHERE id=? AND state='执行中'",futureDue(latest,clock()),marker,id);
        }
      }
      store.run(
        "UPDATE duties SET state=CASE WHEN enabled=1 THEN '就绪' ELSE '已暂停' END WHERE id=? AND state IN ('巡查中','执行中')",
        id
      );
    } catch (error) {
      if (!closing())
        store.run(
          "UPDATE duties SET enabled=0,state='待核对' WHERE id=? AND state IN ('巡查中','执行中')",
          id
        );
      throw error;
    } finally {
      notify();
    }
  }
  return { create, update, tick, runNow, recover, resumeWatch };
}
