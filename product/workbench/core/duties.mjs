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
  guard = path => path
) {
  let ticking = false;
  store.run("UPDATE duties SET state='待核对', enabled=0 WHERE state='执行中'");
  store.run("UPDATE duties SET state='待补查' WHERE enabled=1 AND state='巡查中'");
  store.run("UPDATE duties SET state='已暂停' WHERE enabled=0 AND state='巡查中'");
  async function create({
    chat,
    bot,
    goal,
    kind = 'timer',
    seconds = 3600,
    firstAt, frequency, time, weekday,
    path = '',
    missed = 'merge',
  }) {
    if (!goal?.trim() || !['watch', 'timer', 'schedule'].includes(kind) || !['merge', 'skip'].includes(missed))
      throw Error('请说明职责目标和触发条件');
    if (kind === 'watch' && !isAbsolute(path)) throw Error('请选择需要关注的文件');
    if (!Number.isFinite(seconds) || seconds < 5 || seconds > 31536000)
      throw Error('间隔应在 5 秒至一年之间');
    const marker = kind === 'watch' ? await fingerprint(path,guard) : '';
    const id = randomUUID(),
      period = Math.round(seconds * 1000);
    const calendar=kind==='schedule' ? {frequency,time,weekday} : null;
    const firstDue = calendar ? nextCalendar(calendar,clock()) : kind === 'timer' && firstAt ? Date.parse(firstAt) : clock() + period;
    if (!Number.isFinite(firstDue) || firstDue <= clock()) throw Error('首次执行时间应晚于现在');
    store.run(
      'INSERT INTO duties(id,chat,bot,goal,kind,period,path,due,marker,missed,enabled,state,lastAdvice,calendar) VALUES(?,?,?,?,?,?,?,?,?,?,1,?,?,?)',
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
      '', calendar ? JSON.stringify(calendar) : null
    );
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
            store.run("UPDATE duties SET state='待核对',enabled=0 WHERE id=?",d.id);
            store.append(d.chat,'system','观察已暂停：'+(e.code==='E_PRIVATE_PATH'?'路径属于工作台私有范围。':'请核对目录范围和访问权限。'));
            notify();continue;
          }
          if (marker === d.marker && d.state !== '待补查') continue;
        } else if (now < d.due && d.state !== '待补查') continue;
        const next =
          d.kind === 'schedule' ? nextCalendar(JSON.parse(d.calendar),now) : d.kind === 'timer'
            ? Math.max(d.due, d.due + (Math.floor((now - d.due) / d.period) + 1) * d.period)
            : now + d.period;
        const skip =
          d.state !== '待补查' &&
          d.missed === 'skip' &&
          ((wake && (d.kind==='watch' || now>d.due)) || (d.kind==='schedule' && now-d.due>=60000) || (d.kind === 'timer' && now - d.due >= d.period));
        if (!skip && busy(d.chat)) continue;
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
  async function runNow(id) {
    const duty = store.one('SELECT * FROM duties WHERE id=?', id);
    if (!duty) throw Error('找不到职责');
    if (busy(duty.chat) || !['就绪', '已暂停', '待补查'].includes(duty.state))
      throw Error('请先结束当前工作，或核对上次结果');
    store.run("UPDATE duties SET state='巡查中' WHERE id=?", id);
    notify();
    try {
      await dispatch(duty);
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
  return { create, tick, runNow };
}
