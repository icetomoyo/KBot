import { randomUUID } from 'node:crypto';
import { conflictsWithDuty } from './duty-collision.mjs';
import { allConsumed, dutyDue, fingerprint, primaryProjection, triggerDefinition } from './duty-triggers.mjs';
import { dueInGrace, nextDue, validateTimerAnchor, withinWindow } from './duty-time.mjs';

const triggerFields={
  timer:['seconds','firstAt','window'],
  once:['at'],
  schedule:['frequency','time','times','weekday','weekdays'],
  watch:['path']
};
const flatFields=['kind',...Object.values(triggerFields).flat()];
export const changesDutyTriggers=patch=>patch.triggers!==undefined || flatFields.some(f=>f in patch);

export function inputRules(input,previous=[]) {
  const rules=input.triggers!==undefined ? input.triggers :
    [previous.length ? flatUpdate(input,previous[0]) : {...input,kind:input.kind ?? 'timer'}];
  if(!Array.isArray(rules) || !rules.length || rules.length>10) throw Error('每条职责须有 1 至 10 条触发规则');
  return rules;
}
function sameRule(a,b) {
  return JSON.stringify(triggerDefinition(a))===JSON.stringify(triggerDefinition(b));
}
function flatUpdate(patch,old) {
  const kind=patch.kind ?? old.kind;
  const fields=triggerFields[kind] || [];
  for(const field of flatFields) {
    if(field!=='kind' && patch[field]!=null && patch[field]!=='' && !fields.includes(field))
      throw Object.assign(Error('当前触发方式 '+kind+' 不支持修改 '+field+'，更换方式请同时指定 kind 和对应触发条件。'),{code:'E_DUTY_ACTION'});
  }
  if(kind==='schedule' && (patch.frequency ?? old.frequency)!=='weekly' && (patch.weekday!=null || patch.weekdays!=null))
    throw Error('当前日历频率不支持修改星期');
  const rule={...(kind===old.kind && old),...patch,id:old.id,kind};
  if(patch.time!=null && patch.times==null) rule.times=[patch.time];
  if(patch.weekday!=null && patch.weekdays==null) rule.weekdays=[patch.weekday];
  if(kind==='timer' && (patch.firstAt==null || patch.firstAt==='')) {
    if(patch.seconds!=null && patch.seconds!==old.seconds) delete rule.firstAt;
    else rule.firstAt=old.firstAt;
  }
  return rule;
}

export function duties(
  store,
  dispatch,
  notify,
  clock = Date.now,
  busy = () => false,
  closing = () => false,
  guard = path => path,
  validateOwner = () => {},
  redact = text => text
) {
  let ticking = false;
  store.run("UPDATE duties SET state='待核对', enabled=0 WHERE state='执行中'");
  store.run("UPDATE duties SET state='待补查' WHERE enabled=1 AND state='巡查中'");
  store.run("UPDATE duties SET state='已暂停' WHERE enabled=0 AND state='巡查中'");
  async function rulesFor(input,previous=[]) {
    const rules=inputRules(input,previous);
    const now=clock(), result=[], ids=new Set();
    for(const raw of rules) {
      const definition=triggerDefinition(raw);
      const prior=raw.id ? previous.find(t=>t.id===raw.id) :
        previous.find(t=>!ids.has(t.id) && sameRule(t,definition));
      // A caller editing a listed or displayed rule only sees the redacted path.
      if(prior?.kind==='watch' && definition.kind==='watch' && definition.path===redact(prior.path))
        definition.path=prior.path;
      const id=raw.id ?? prior?.id ?? randomUUID();
      if(typeof id!=='string' || !id.trim() || ids.has(id)) throw Error('触发规则标识无效或重复');
      ids.add(id);
      if(prior && sameRule(definition,prior)) result.push(prior);
      else if(definition.kind==='watch') result.push({id,...definition,marker:await fingerprint(definition.path,guard)});
      else {
        validateTimerAnchor(definition,prior,now);
        const due=nextDue(definition,now);
        if(due==null) throw Error('单次提醒时间应晚于现在');
        result.push({id,...definition,due});
      }
    }
    return result;
  }
  function validate(goal,missed) {
    if(typeof goal!=='string' || !goal.trim() || !['merge','skip'].includes(missed))
      throw Error('请说明职责目标和触发条件');
  }
  const collision=()=>Object.assign(Error('该同事在此会话已有同名或含相同触发条件的启用职责。先用 manage_duty(list) 核对，再用 manage_duty(update) 增改原职责的规则。确需并行新建独立职责才传 separate=true。'),{code:'E_DUTY_ACTION'});
  async function create(input, fromTool=false) {
    const {chat,bot,goal,missed='merge'}=input;
    validate(goal,missed);
    const triggers=await rulesFor(input);
    const {kind,period,path,marker,calendar}=primaryProjection(triggers);
    if(fromTool && input.separate!==true) {
      const enabled=store.all('SELECT goal,triggers FROM duties WHERE chat=? AND bot=? AND enabled=1',chat,bot);
      if(conflictsWithDuty(enabled,goal,triggers)) throw collision();
    }
    const id=randomUUID();
    store.run(
      "INSERT INTO duties(id,chat,bot,goal,kind,period,path,due,marker,missed,enabled,state,lastAdvice,calendar,createdBy,triggers) VALUES(?,?,?,?,?,?,?,?,?,?,1,'就绪','',?,?,?)",
      id,chat,bot,goal.trim(),kind,period,path,dutyDue(triggers),marker,missed,calendar,fromTool ? input.createdBy : null,JSON.stringify(triggers)
    );
    notify();
    return id;
  }
  async function update({id,...patch}) {
    const get=()=>store.one('SELECT * FROM duties WHERE id=?',id);
    const old=get();
    if(!old) throw Error('找不到职责');
    if(['执行中','巡查中'].includes(old.state)) throw Error('职责本期正在执行，请在完成后修改');
    const {goal=old.goal,missed=old.missed}=patch;
    validate(goal,missed);
    const previous=JSON.parse(old.triggers);
    const triggers=changesDutyTriggers(patch) ? await rulesFor(patch,previous) : previous;
    if(JSON.stringify(get())!==JSON.stringify(old)) throw Error('职责已变化，请重新核对');
    const {kind,period,path,marker,calendar}=primaryProjection(triggers);
    let {state,enabled}=old;
    if(state!=='待核对' && allConsumed(triggers)) { state='已完成'; enabled=0; }
    else if(state==='已完成') { state='就绪'; enabled=1; }
    store.run('UPDATE duties SET goal=?,kind=?,period=?,path=?,missed=?,calendar=?,due=?,marker=?,triggers=?,state=?,enabled=? WHERE id=?',
      goal.trim(),kind,period,path,missed,calendar,dutyDue(triggers),marker,JSON.stringify(triggers),state,enabled,id);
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
        const triggers=JSON.parse(d.triggers);
        let changed=false;
        try {
          changed=await refreshMarkers(d,triggers);
        } catch {
          if(closing())return;
          continue;
        }
        if(closing()) return;
        const now=clock();
        // A legacy lone watch skips changes accumulated during sleep. In a union
        // a changed watch can independently trigger even if all timed slots skip.
        let run=changed && !(wake && d.missed==='skip' && triggers.length===1);
        if(d.state==='待补查' && triggers.some(t=>t.kind==='watch' || (t.due!=null && (!t.window || withinWindow(t,now,wake))))) run=true;
        let claimingOnce=false;
        for(const t of triggers) {
          if(t.due==null || t.due>now) continue;
          if((!t.window || withinWindow(t,now,wake)) &&
            (d.missed==='merge' || dueInGrace(t,now,wake))) {
            run=true;
            if(t.kind==='once') claimingOnce=true;
          }
          advance(t,now);changed=true;
        }
        if(!changed && !run || run && busy(d.chat)) continue;
        if (JSON.stringify(store.one('SELECT * FROM duties WHERE id=?',d.id))!==JSON.stringify(d)) continue;
        const completed=!run && allConsumed(triggers);
        // A claimed reminder must be reviewed after a crash, even before the first tool call.
        const state=run ? (claimingOnce ? '执行中' : '巡查中') : completed ? '已完成' : '就绪';
        const result = store.run(
          'UPDATE duties SET state=?,enabled=?,due=?,marker=?,triggers=? WHERE id=? AND enabled=1 AND state=?',
          state,Number(!completed),...triggerFieldsForStore(triggers),d.id,d.state
        );
        if (!result.changes) continue;
        if (run) started.push(executeNow({...d,state,triggers:JSON.stringify(triggers)}).catch(()=>{}));
        else notify();
      }
    } finally {
      ticking = false;
    }
    await Promise.all(started);
  }
  async function runNow(id,claim) {
    const duty = store.one('SELECT * FROM duties WHERE id=?', id);
    if (!duty) throw Error('找不到职责');
    if (busy(duty.chat) || !['就绪', '已暂停', '待补查', '已完成'].includes(duty.state))
      throw Error('请先结束当前工作，或核对上次结果');
    store.atomic(()=>{
      claim?.();
      store.run('UPDATE duties SET state=? WHERE id=?',duty.state==='已完成'?'执行中':'巡查中',id);
    });
    return executeNow(duty);
  }
  function advance(t,now) {
    if(t.kind==='once') {
      t.firedAt=now;
      delete t.due;
    } else t.due=nextDue(t,now);
  }
  async function refreshMarkers(duty,triggers) {
    let changed=false;
    try {
      for(const t of triggers) {
        if(t.kind!=='watch') continue;
        const marker=await fingerprint(t.path,guard);
        if(t.marker!==marker) changed=true;
        t.marker=marker;
      }
    } catch(error) {
      if(!closing() && JSON.stringify(store.one('SELECT * FROM duties WHERE id=?',duty.id))===JSON.stringify(duty)) {
        const note=error.code==='E_PRIVATE_PATH'?'观察路径属于工作台私有范围。':'无法读取观察范围，请核对目录和访问权限。';
        store.run("UPDATE duties SET state='待核对',enabled=0,reviewNote=? WHERE id=?",note,duty.id);
        if(duty.state!=='待核对')store.append(duty.chat,'system','观察已暂停：'+note);
        notify();
      }
      throw error;
    }
    return changed;
  }
  async function recoveryTriggers(duty) {
    const triggers=JSON.parse(duty.triggers);
    await refreshMarkers(duty,triggers);
    // Legacy single recurring duties restart on their next future slot. In a
    // union, the interrupted tick already advanced the slots that it claimed.
    const [only]=triggers;
    const now=clock();
    if(triggers.length===1 && ['timer','schedule'].includes(only.kind) && only.due!=null && only.due<=now)
      advance(only,now);
    return triggers;
  }
  function triggerFieldsForStore(triggers) {
    return [dutyDue(triggers),primaryProjection(triggers).marker,JSON.stringify(triggers)];
  }
  async function resumeWatch(duty){
    const triggers=JSON.parse(duty.triggers);
    await refreshMarkers(duty,triggers);
    if(closing())throw Error('工作台正在关闭');
    validateOwner(duty);
    if(JSON.stringify(store.one('SELECT * FROM duties WHERE id=?',duty.id))!==JSON.stringify(duty))throw Error('职责已变化，请重新核对');
    store.run("UPDATE duties SET state='就绪',enabled=1,due=?,marker=?,triggers=? WHERE id=?",...triggerFieldsForStore(triggers),duty.id);
    notify();
  }
  async function recover({id,mode}) {
    if(!['verify_resume','skip_resume'].includes(mode))throw Error('请选择有效的职责恢复方式');
    const duty=store.one('SELECT * FROM duties WHERE id=?',id);
    if(duty?.state!=='待核对')throw Error('此职责已处理或无需核对');
    validateOwner(duty);
    const triggers=await recoveryTriggers(duty);
    const verify=mode==='verify_resume';
    const completed=!verify && allConsumed(triggers);
    store.atomic(()=>{
      const latest=store.one('SELECT * FROM duties WHERE id=?',id);
      if(latest?.state!=='待核对')throw Error('此职责已处理或无需核对');
      if(JSON.stringify(latest)!==JSON.stringify(duty))throw Error('职责已变化，请重新核对');
      if(closing() || busy(duty.chat))throw Error('请先结束会话中的当前工作');
      validateOwner(duty);
      // Claim even the read-only part of a recovery as 执行中. A second crash requires another explicit recovery.
      store.run('UPDATE duties SET enabled=?,state=?,due=?,marker=?,triggers=?,reviewNote=NULL WHERE id=?',
        Number(!completed),verify?'执行中':completed?'已完成':'就绪',...triggerFieldsForStore(triggers),id);
    });
    if(verify)return executeNow({...duty,triggers:JSON.stringify(triggers)},true);
    notify();
  }
  async function executeNow(duty,recovering=false) {
    const {id}=duty;
    notify();
    try {
      await dispatch(duty,recovering);
      if(closing())return;
      let triggers=JSON.parse(duty.triggers);
      if(recovering){
        const latest=store.one("SELECT * FROM duties WHERE id=? AND state='执行中'",id);
        if(!latest)return;
        triggers=await recoveryTriggers(latest);
        if(closing() || JSON.stringify(latest)!==JSON.stringify(store.one('SELECT * FROM duties WHERE id=?',id)))return;
        store.run("UPDATE duties SET due=?,marker=?,triggers=? WHERE id=? AND state='执行中'",...triggerFieldsForStore(triggers),id);
      }
      const completed=allConsumed(triggers);
      store.run(`UPDATE duties SET state=CASE WHEN ? THEN '已完成' WHEN enabled=1 THEN '就绪' ELSE '已暂停' END,
        enabled=CASE WHEN ? THEN 0 ELSE enabled END WHERE id=? AND state IN ('巡查中','执行中')`,
        Number(completed),Number(completed),id);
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
