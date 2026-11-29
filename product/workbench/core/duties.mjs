import { randomUUID } from 'node:crypto';
import { stat } from 'node:fs/promises';
import { isAbsolute } from 'node:path';

const fingerprint = async (path) => {
  try {
    const s = await stat(path);
    return s.mtimeMs + '/' + s.size;
  } catch (e) {
    if (e.code === 'ENOENT') return 'missing';
    throw e;
  }
};
export function duties(store, dispatch, notify, clock = Date.now, busy = () => false) {
  let ticking = false;
  store.run("UPDATE duties SET state='待核对', enabled=0 WHERE state='执行中'");
  async function create({
    chat,
    bot,
    goal,
    kind = 'timer',
    seconds = 3600,
    firstAt,
    path = '',
    missed = 'merge',
  }) {
    if (!goal?.trim() || !['watch', 'timer'].includes(kind) || !['merge', 'skip'].includes(missed))
      throw Error('请说明职责目标和触发条件');
    if (kind === 'watch' && !isAbsolute(path)) throw Error('请选择需要关注的文件');
    if (!Number.isFinite(seconds) || seconds < 5 || seconds > 31536000)
      throw Error('间隔应在 5 秒至一年之间');
    const marker = kind === 'watch' ? await fingerprint(path) : '';
    const id = randomUUID(),
      period = Math.round(seconds * 1000);
    const firstDue = kind === 'timer' && firstAt ? Date.parse(firstAt) : clock() + period;
    if (!Number.isFinite(firstDue) || firstDue <= clock()) throw Error('首次执行时间应晚于现在');
    store.run(
      'INSERT INTO duties VALUES(?,?,?,?,?,?,?,?,?,?,1,?,?)',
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
      ''
    );
    notify();
    return id;
  }
  async function tick({ wake = false } = {}) {
    if (ticking) return;
    ticking = true;
    const started = [];
    try {
      for (const d of store.all("SELECT * FROM duties WHERE enabled=1 AND state='就绪'")) {
        if (busy(d.chat)) continue;
        const now = clock();
        let marker = d.marker;
        if (d.kind === 'watch') {
          try {
            marker = await fingerprint(d.path);
          } catch {
            continue;
          }
          if (marker === d.marker) continue;
        } else if (now < d.due) continue;
        const next =
          d.kind === 'timer'
            ? d.due + (Math.floor((now - d.due) / d.period) + 1) * d.period
            : now + d.period;
        const skip =
          d.missed === 'skip' && (wake || (d.kind === 'timer' && now - d.due >= d.period));
        const result = store.run(
          "UPDATE duties SET state=?,due=?,marker=? WHERE id=? AND enabled=1 AND state='就绪'",
          skip ? '就绪' : '执行中',
          next,
          marker,
          d.id
        );
        if (!result.changes || skip) continue;
        started.push(
          (async () => {
            try {
              await dispatch(d);
              store.run("UPDATE duties SET state='就绪' WHERE id=? AND state='执行中'", d.id);
            } catch {
              store.run(
                "UPDATE duties SET state='待核对',enabled=0 WHERE id=? AND state='执行中'",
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
  return { create, tick };
}
