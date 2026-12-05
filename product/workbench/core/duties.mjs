import { randomUUID } from 'node:crypto';
import { dutyDue, fingerprint, nextDue, primaryProjection, triggerDefinition } from './duty-triggers.mjs';

const triggerFields={
  timer:['seconds','firstAt'],
  schedule:['frequency','time','times','weekday','weekdays'],
  watch:['path']
};
const flatFields=['kind',...Object.values(triggerFields).flat()];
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
  validateOwner = () => {}
) {
  let ticking = false;
  store.run("UPDATE duties SET state='待核对', enabled=0 WHERE state='执行中'");
  store.run("UPDATE duties SET state='待补查' WHERE enabled=1 AND state='巡查中'");
  store.run("UPDATE duties SET state='已暂停' WHERE enabled=0 AND state='巡查中'");
  async function rulesFor(input,previous=[]) {
    const rules=input.triggers!==undefined ? input.triggers :
      [previous.length ? flatUpdate(input,previous[0]) : {...input,kind:input.kind ?? 'timer'}];
    if(!Array.isArray(rules) || !rules.length || rules.length>10) throw Error('每条职责须有 1 至 10 条触发规则');
    const now=clock(), result=[], ids=new Set();
    for(const raw of rules) {
      const definition=triggerDefinition(raw);
      const prior=raw.id ? previous.find(t=>t.id===raw.id) :
        previous.find(t=>!ids.has(t.id) && sameRule(t,definition));
      const id=raw.id ?? prior?.id ?? randomUUID();
      if(typeof id!=='string' || !id.trim() || ids.has(id)) throw Error('触发规则标识无效或重复');
      ids.add(id);
      if(prior && sameRule(definition,prior)) result.push(prior);
      else if(definition.kind==='watch') result.push({id,...definition,marker:await fingerprint(definition.path,guard)});
      else result.push({id,...definition,due:nextDue(definition,now)});
    }
    return result;
  }
  function validate(goal,missed) {
    if(typeof goal!=='string' || !goal.trim() || !['merge','skip'].includes(missed))
      throw Error('请说明职责目标和触发条件');
  }
  const collision=()=>Object.assign(Error('该同事在此会话已有相同触发条件的职责。先用 manage_duty.list 核对，修改原职责用 update。确需并行新建独立职责才传 separate=true。'),{code:'E_DUTY_ACTION'});
  async function create(input, fromTool=false) {
    const {chat,bot,goal,missed='merge'}=input;
    validate(goal,missed);
    const triggers=await rulesFor(input);
    const {kind,period,path,marker,calendar}=primaryProjection(triggers);
    if(fromTool) {
      const matches=store.all('SELECT * FROM duties WHERE chat=? AND bot=? AND kind=?',chat,bot,kind)
        .filter(row=>{
          const prior=JSON.parse(row.triggers);
          return prior.length===triggers.length && triggers.every((t,i)=>sameRule(t,prior[i]));
        });
      const same=matches.find(row=>row.goal===goal.trim() && row.missed===missed && row.enabled);
      if(same) return same.id;
      if(matches.length && input.separate!==true) throw collision();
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
    const triggers=patch.triggers!==undefined || flatFields.some(f=>f in patch) ? await rulesFor(patch,previous) : previous;
    if(JSON.stringify(get())!==JSON.stringify(old)) throw Error('职责已变化，请重新核对');
    const {kind,period,path,marker,calendar}=primaryProjection(triggers);
    store.run('UPDATE duties SET goal=?,kind=?,period=?,path=?,missed=?,calendar=?,due=?,marker=?,triggers=? WHERE id=?',
      goal.trim(),kind,period,path,missed,calendar,dutyDue(triggers),marker,JSON.stringify(triggers),id);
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
        const triggers=JSON.parse(d.triggers);
        let run=d.state==='待补查', changed=false;
        try {
          for(const t of triggers) {
            if(t.kind==='watch') {
              const marker=await fingerprint(t.path,guard);
              if(closing()) return;
              if(marker!==t.marker) {
                t.marker=marker;changed=true;
                if(!(wake && d.missed==='skip')) run=true;
              }
            } else if(t.due<=now) {
              const late=now-t.due;
              const grace=t.kind==='timer'?Math.round(t.seconds*1000):60000;
              if(d.missed==='merge' || (!(wake && late>0) && late<grace)) run=true;
              t.due=nextDue(t,now);changed=true;
            }
          }
        } catch(e) {
          if(closing()) return;
          if(JSON.stringify(store.one('SELECT * FROM duties WHERE id=?',d.id))!==JSON.stringify(d)) continue;
          store.run("UPDATE duties SET state='待核对',enabled=0,reviewNote=? WHERE id=?",e.code==='E_PRIVATE_PATH'?'观察路径属于工作台私有范围。':'无法读取观察范围，请核对目录和访问权限。',d.id);
          store.append(d.chat,'system','观察已暂停：'+(e.code==='E_PRIVATE_PATH'?'路径属于工作台私有范围。':'请核对目录范围和访问权限。'));
          notify();continue;
        }
        if(!changed && !run || run && busy(d.chat)) continue;
        if (JSON.stringify(store.one('SELECT * FROM duties WHERE id=?',d.id))!==JSON.stringify(d)) continue;
        const skip=!run;
        const result = store.run(
          'UPDATE duties SET state=?,due=?,marker=?,triggers=? WHERE id=? AND enabled=1 AND state=?',
          skip ? '就绪' : '巡查中',dutyDue(triggers),primaryProjection(triggers).marker,JSON.stringify(triggers),d.id,d.state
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
  async function refreshed(duty) {
    const triggers=JSON.parse(duty.triggers),now=clock();
    for(const t of triggers) {
      if(t.kind==='watch') t.marker=await fingerprint(t.path,guard);
      else if(t.due<=now) t.due=nextDue(t,now);
    }
    return [dutyDue(triggers),primaryProjection(triggers).marker,JSON.stringify(triggers)];
  }
  async function resumeWatch(duty){
    const fields=await refreshed(duty);
    if(closing())throw Error('工作台正在关闭');
    validateOwner(duty);
    if(JSON.stringify(store.one('SELECT * FROM duties WHERE id=?',duty.id))!==JSON.stringify(duty))throw Error('职责已变化，请重新核对');
    store.run("UPDATE duties SET state='就绪',enabled=1,due=?,marker=?,triggers=? WHERE id=?",...fields,duty.id);
    notify();
  }
  async function recover({id,mode}) {
    if(!['verify_resume','skip_resume'].includes(mode))throw Error('请选择有效的职责恢复方式');
    const duty=store.one('SELECT * FROM duties WHERE id=?',id);
    if(duty?.state!=='待核对')throw Error('此职责已处理或无需核对');
    validateOwner(duty);
    const fields=await refreshed(duty);
    const verify=mode==='verify_resume';
    store.atomic(()=>{
      const latest=store.one('SELECT * FROM duties WHERE id=?',id);
      if(latest?.state!=='待核对')throw Error('此职责已处理或无需核对');
      if(JSON.stringify(latest)!==JSON.stringify(duty))throw Error('职责已变化，请重新核对');
      if(closing() || busy(duty.chat))throw Error('请先结束会话中的当前工作');
      validateOwner(duty);
      // Claim even the read-only part of a recovery as 执行中. A second crash requires another explicit recovery.
      store.run('UPDATE duties SET enabled=1,state=?,due=?,marker=?,triggers=?,reviewNote=NULL WHERE id=?',
        verify?'执行中':'就绪',...fields,id);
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
          const fields=await refreshed(latest);
          if(closing())return;
          store.run("UPDATE duties SET due=?,marker=?,triggers=? WHERE id=? AND state='执行中'",...fields,id);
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
