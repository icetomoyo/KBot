import { randomUUID } from 'node:crypto';

export const MODE_RANK = Object.freeze({ 'ask-on-write': 0, 'auto[llm]': 1, 'full-access': 2 });
export function leastPermission(modes) {
  if (!modes.length || modes.some(mode=>mode!=='auto[llm]' && mode!=='full-access')) return 'ask-on-write';
  if (modes.includes('auto[llm]')) return 'auto[llm]';
  return 'full-access';
}
export function isDirectUserTurn(ctx, bot) {
  return ctx.chat === bot.id && !ctx.group && !ctx.nested && !ctx.assignment && !ctx.duty &&
    !ctx.synthesis && ctx.userInitiated !== false;
}

function decision(raw) {
  const text = String(raw).trim().replace(/^```(?:json)?\s*|\s*```$/gi, '');
  try {
    const value = JSON.parse(text);
    return typeof value?.decision === 'string' ? value.decision.trim().toLowerCase() : 'ask';
  } catch { return 'ask'; }
}

export function toolPolicy({ bot, chat, engineFor, connection, judgeBot, auth, pending, event, changed, activity, usageEvents, clock = Date.now }) {
  function approve(ctx, b, label, detail, grantSuggestions) {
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
        chain: [...(ctx.policyChain || []),...ctx.chain],
        label,
        detail,
        ...(grantSuggestions && {grantSuggestions}),
        createdAt:clock(),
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
  async function permit(t, args, ctx, b, label, detail, step, scope, requireConfirmation = false, hostAdmission) {
    ctx.signal.throwIfAborted();
    const effect = engineFor(b).classifyToolAction?.(t, args, scope) ?? t.effect;
    if (effect === 'deny') return false;
    if (!requireConfirmation && effect === 'read') return 'read';
    const chain=[...(ctx.policyChain || []),...ctx.chain];
    const participants = chain.map((id) => bot(id).mode);
    const mode = leastPermission(participants);
    if (!requireConfirmation && (effect === 'internal' || mode === 'full-access')) return true;
    if (new Set(chain).size > 1) {
      const names = [...new Set(chain.filter((id,i) => participants[i] === mode))].map(id=>auth.redact(bot(id).name));
      detail.policyReason = mode === 'ask-on-write'
        ? names.join('、') + ' 设置了「写入需确认」'
        : names.join('、') + ' 的自动评估需要你确认';
    }
    if (hostAdmission) {
      if (requireConfirmation || mode==='ask-on-write') hostAdmission.ask(label,detail,step);
      return true;
    }
    if (!requireConfirmation && mode === 'auto[llm]' && ctx.review.denials < 3) {
      try {
        const judge = judgeBot() || b;
        const judgeConnection = connection(judge);
        const verdict = await engineFor(judge).runTurn({
          lightweight: true, workspace: scope?.workspace,
          bot: {
            ...b,
            ...judge,
            role: '你评估这项具体工具动作。遵照用户目标和明确限制；仅返回一个 JSON 对象，例如 {"decision":"ask","reason":"需要确认写入目标"}。decision 取 allow（允许）、deny（禁止）或 ask（询问本人）。',
          },
          connection: judgeConnection,
          messages: [
            {
              role: 'user',
              content: auth.redact(
                JSON.stringify({
                  goal: ctx.policyGoal || ctx.goal,
                  ...(ctx.policyGoal ? {assignedGoal:ctx.goal} : {}),
                  action: t.name,
                  target: label,
                  effect,
                  arguments: args,
                })
              ),
            },
          ],
          tools: [],
          signal: ctx.signal,
          onEvent: usageEvents?.(ctx.chat,b,'judge',judgeConnection) ?? (()=>{}),
        });
        ctx.signal.throwIfAborted();
        if (chain.some((id, i) => bot(id)?.mode !== participants[i]))
          return permit(t, args, ctx, b, label, detail, step, scope, requireConfirmation);
        if (ctx.review.denials < 3) {
          const outcome = decision(verdict);
          if (outcome === 'deny') {
            if (++ctx.review.denials < 3) return false;
          } else {
            ctx.review.denials = 0;
            if (outcome === 'allow') return true;
          }
        }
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
  permit.hostApproval = async (ctx, b, interaction, ask) => {
    const {request} = interaction;
    const grants = (request.grantSuggestions ?? []).map(({id,kind,label})=>({id,kind,label:auth.redact(label)}));
    const result = await approve(ctx,b,ask?.label ?? auth.redact(request.toolName),ask?.detail ?? {
      action:request.toolName==='mcp_call'?'调用 MCP':auth.redact(request.toolName),
      target:auth.redact(request.inputPreview ?? ''),policyReason:auth.redact(request.reason ?? ''),
    },grants);
    if (typeof result === 'object') return result;
    return {type:result ? 'allow_once' : 'reject'};
  };
  return permit;
}
