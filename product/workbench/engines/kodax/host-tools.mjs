import { realpath } from 'node:fs/promises';
import { checkCapabilities, enabledSkillName } from './host.mjs';
import { replyText } from './reply-text.mjs';

function redactContent(content, redact) {
  if (typeof content === 'string') return redact(content);
  if (Array.isArray(content)) {
    return content.map(item => item && item.type === 'text' && typeof item.text === 'string'
      ? { ...item, text: redact(item.text) }
      : item);
  }
  return redact(JSON.stringify(content ?? ''));
}

function contentText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .filter(item => item && item.type === 'text' && typeof item.text === 'string')
      .map(item => item.text)
      .join('\n');
  }
  return JSON.stringify(content ?? '');
}

function canonicalize(value) {
  if (Array.isArray(value)) return value.map(item => (item === undefined ? null : canonicalize(item)));
  if (value && typeof value === 'object') {
    const sorted = {};
    for (const key of Object.keys(value).sort()) {
      if (value[key] !== undefined) sorted[key] = canonicalize(value[key]);
    }
    return sorted;
  }
  return value;
}

function canonicalJson(value) {
  return JSON.stringify(canonicalize(value ?? {}));
}

function matchAdmission(turn, call) {
  if (call.toolCallId) {
    const direct = turn.receipts.get(call.toolCallId);
    return direct && !direct.executed && direct.name === call.tool ? direct : undefined;
  }
  const targetInput = canonicalJson(call.input);
  let pendingExact;
  for (const admission of turn.receipts.values()) {
    if (admission.executed || admission.name !== call.tool) continue;
    if (canonicalJson(admission.input) !== targetInput) continue;
    if (!admission.pendingAsk) return admission;
    pendingExact ??= admission;
  }
  return pendingExact;
}

export function hostTools() {
  let turns;
  const leases = new Map();

  function activate(extension, contexts) {
    turns = contexts;
    extension.hook('tool:before', async call => {
      const turn = turns.get(call.sessionId);
      if (!turn?.entries) return;
      const tool = turn.entries.get(call.name);
      if (!tool) return false;
      // The Host supplies the authoritative goal context to its own builtin handlers.
      if (call.name === 'get_goal' || call.name === 'update_goal') return;
      await turn.syncView?.();
      const input = call.input;
      if (call.name === 'skill') {
        const name = input.skill ?? input.name;
        const entry = turn.skills?.find(s => typeof s === 'object' && s && enabledSkillName(s) === name);
        if (entry?.entryPath && turn.assertHostPath) turn.assertHostPath(entry.entryPath, false);
        if (entry?.path && turn.readSkill) {
          const { skill } = await turn.readSkill(name);
          const resolved = skill?.path && await realpath(skill.path).catch(() => null);
          const expected = await realpath(entry.path).catch(() => null);
          if (!resolved || !expected || resolved !== expected) return '技能目录已改变，请刷新后重试。';
        }
      }
      if (tool.allowedActions && !tool.allowedActions.includes(input.action)) return '本次恢复只可查询。';
      if (['todo_create', 'todo_update'].includes(call.name) && (input.evaluator || input.items?.some(item => item.evaluator)))
        return '请通过命令工具执行检查。';
      turn.attemptedTool = true;
      if (tool.effect !== 'read' && !tool.readonlyActions?.includes(input.action)) turn.replayUnsafe = true;
      let ask;
      try {
        const receipt = tool.admit
          ? await tool.admit(input, undefined, false, { ask: (label, detail, step) => { ask = { label, detail, step }; } })
          : { perform: () => tool.execute(input) };
        if (!receipt) return '用户或授权策略拒绝了此动作。';
        turn.receipts.set(call.toolId, {
          name: call.name,
          tool,
          receipt,
          ask,
          input,
          targetPath: call.targetPath,
          pendingAsk: Boolean(ask),
          executed: false,
        });
      } catch (error) {
        turn.signal?.throwIfAborted();
        return turn.redact(turn.toolFailure(error, tool.name));
      }
      if (ask) return { decision: 'ask', reason: ask.label };
    });

    extension.hook('tool:after', async ctx => {
      const turn = turns.get(ctx.sessionId);
      if (!turn?.entries) {
        return { content: '[Error] 本轮上下文已结束，已阻断未脱敏工具输出。', isError: true };
      }
      const admission = ctx.toolCallId ? turn.receipts.get(ctx.toolCallId) : undefined;
      if (ctx.toolCallId) turn.receipts.delete(ctx.toolCallId);
      const tool = admission?.tool ?? turn.entries?.get(ctx.name);
      if (admission?.ask) admission.ask.step.approved = true;

      if (ctx.name === 'bash') {
        const log = await turn.logs.describe(ctx.result);
        if (log.failed) admission?.receipt?.failed?.(Error('命令未完成'), log.detail);
        else admission?.receipt?.completed?.(log.content, undefined, undefined, log.detail);
        return { content: log.content, isError: log.failed };
      }

      if (ctx.name === 'mcp_call') {
        const content = typeof ctx.result.content === 'string'
          ? await turn.logs.mcpResult(ctx.result.content)
          : redactContent(ctx.result.content, turn.redact);
        const text = contentText(content);
        if (ctx.result.isError) admission?.receipt?.failed?.(Error('工具未完成'));
        else admission?.receipt?.completed?.(text);
        return { content };
      }

      const content = redactContent(ctx.result.content, turn.redact);
      const text = contentText(content);

      if (tool && !tool.native) {
        if (turn.recovery && (tool.effect === 'read' || tool.readonlyActions?.includes(ctx.input?.action))) {
          turn.readEvidence ??= [];
          turn.readEvidence.push({ tool: tool.name, result: text.slice(0, 4000) });
          if (turn.readEvidence.length > 3) turn.readEvidence.shift();
        }
        if (turn.finishWithoutReply?.()) turn.stop?.();
        return { content };
      }

      const restoredPath = ctx.name === 'undo' ? admission?.targetPath : undefined;
      if (ctx.result.isError) {
        admission?.receipt?.failed?.(Error('工具未完成'));
      } else {
        const statusCode = ctx.result.metadata?.statusCode;
        const url = ctx.name === 'web_fetch' && typeof ctx.result.metadata?.url === 'string'
          ? ctx.result.metadata.url
          : undefined;
        const source = url && (statusCode === undefined || (statusCode >= 200 && statusCode < 300)) ? url : undefined;
        admission?.receipt?.completed?.(text, restoredPath, source);
      }
      return { content };
    });

    return async function answerToolCall(call) {
      const turn = leases.get(call.leaseId);
      if (!turn || turn.signal?.aborted) {
        return { content: '[Error] 本轮未获授权。', isError: true };
      }
      const admission = matchAdmission(turn, call);
      if (!admission) {
        return { content: '[Error] 本轮未获授权。', isError: true };
      }
      admission.executed = true;
      admission.pendingAsk = false;
      const denied = checkCapabilities(turn, call.tool, call.input);
      if (denied) {
        admission.receipt.failed?.(Error(denied), denied);
        return { content: '[Error] ' + denied, isError: true };
      }
      if (admission.ask) admission.ask.step.approved = true;
      try {
        const raw = await admission.receipt.perform();
        const text = typeof raw === 'string' ? raw : JSON.stringify(raw ?? '');
        return { content: text };
      } catch (error) {
        return { content: '[Error] ' + turn.toolFailure(error, admission.tool.name), isError: true };
      }
    };
  }

  async function withTools(turn, command, run) {
    turn.segment = '';
    turn.resetOutput = () => {
      turn.output = replyText(text => {
        turn.segment += text;
        turn.onEvent?.({ type: 'text_delta', text });
      });
    };
    turn.resetOutput();
    const customTools = [...turn.entries.values()]
      .filter(tool => !tool.native)
      .map(tool => ({
        name: tool.name,
        description: tool.description,
        inputSchema: tool.inputSchema,
        sideEffect: ['read', 'internal'].includes(tool.effect) ? 'none' : 'non_idempotent',
      }));
    let leaseId;
    if (customTools.length) {
      turn.signal?.throwIfAborted();
      const { lease } = await command('lease.register', { kind: 'host_tool', tools: customTools });
      leaseId = lease.id;
      leases.set(leaseId, turn);
    }
    try {
      return await run(leaseId);
    } finally {
      if (leaseId) {
        leases.delete(leaseId);
        await command('lease.revoke', { kind: 'host_tool', leaseId }).catch(() => {});
      }
    }
  }

  return { activate, withTools };
}
