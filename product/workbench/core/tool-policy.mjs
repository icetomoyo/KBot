import { randomUUID } from 'node:crypto';

export function toolPolicy({ bot, chat, engine, connection, judge, auth, pending, event, changed, activity }) {
  function approve(ctx, b, label, detail) {
    return new Promise((resolve, reject) => {
      const id = randomUUID(),
        signal = ctx.signal;
      signal.throwIfAborted();
      function finish(ok) {
        signal.removeEventListener('abort', abort);
        pending.delete(id);
        event({ type: 'approval_closed', id });
        changed();
        resolve(ok);
      }
      function abort() {
        pending.delete(id);
        event({ type: 'approval_closed', id });
        changed();
        reject(Error('已取消'));
      }
      pending.set(id, {
        id,
        chat: ctx.chat,
        bot: b.id,
        chain: ctx.chain,
        label,
        detail,
        settle: finish,
      });
      event({
        type: 'approval_needed',
        id,
        chat: ctx.chat,
        title: chat(ctx.chat).title,
        bot: b.name,
      });
      signal.addEventListener('abort', abort, { once: true });
      changed();
    });
  }
  async function permit(t, args, ctx, b, label, detail, step) {
    ctx.signal.throwIfAborted();
    const participants = ctx.chain.map((id) => bot(id).mode);
    const mode =
      t.effect !== 'read' && participants.includes('ask-on-write')
        ? 'ask-on-write'
        : participants.includes('auto[llm]')
          ? 'auto[llm]'
          : bot(b.id).mode;
    if (t.effect === 'internal' || mode === 'full-access' || t.effect === 'read') return true;
    if (mode === 'auto[llm]') {
      try {
        const verdict = await engine.runTurn({
          lightweight: true,
          bot: {
            ...b,
            role: '你评估这项具体工具动作。遵照用户目标和明确限制；可自动放行仅答 ALLOW，需用户确认答 ASK，明确禁止答 DENY。',
          },
          connection: connection(judge() ? { connection: judge() } : b),
          messages: [
            {
              role: 'user',
              content: auth.redact(
                JSON.stringify({
                  goal: ctx.goal,
                  action: t.name,
                  target: label,
                  effect: t.effect,
                  arguments: args,
                })
              ),
            },
          ],
          tools: [],
          signal: ctx.signal,
          onEvent: () => {},
        });
        ctx.signal.throwIfAborted();
        if (ctx.chain.some((id, i) => bot(id).mode !== participants[i]))
          return permit(t, args, ctx, b, label, detail, step);
        if (verdict.trim() === 'DENY') return false;
        if (verdict.trim() === 'ALLOW') return true;
      } catch {
        ctx.signal.throwIfAborted();
      }
    }
    step.status = '待确认';
    activity(ctx, b, '等你确认', 'waiting');
    const allowed = await approve(ctx, b, label, detail);
    step.approved = allowed;
    return allowed;
  }
  return permit;
}
