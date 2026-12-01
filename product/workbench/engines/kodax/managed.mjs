import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { KODAX_TOOLS, resolveWorkMode, runManagedTask, setAgentConfigHome, resolveToolOutputDir } from '@kodax-ai/kodax/coding';
import { getModelCapabilities, isProviderQuotaError, registerModelProvider, runWithProviderCredential } from '@kodax-ai/kodax/llm';

// One Host serves one profile. This boot-time setting is shared by that profile's Bots.
export function initializeHost(root) {
  setAgentConfigHome(join(root, 'engine-state'));
  return [resolveToolOutputDir()];
}

const native = {
  bash: ['run_command', 'exec'],
  read: ['read_file', 'read'],
  write: ['write_file', 'write'],
  edit: ['edit_file', 'write'],
  multi_edit: ['multi_edit', 'write'],
  insert_after_anchor: ['insert_after_anchor', 'write'],
  undo: ['undo', 'write'],
  todo_create: ['todo_create', 'internal'],
  todo_update: ['todo_update', 'internal'],
  todo_list: ['todo_list', 'read'],
  todo_get: ['todo_get', 'read'],
  glob: ['list_files', 'read'],
  grep: ['search_files', 'read'],
  web_search: ['web_search', 'read'],
  web_fetch: ['web_fetch', 'read'],
};
export function nativeTools() {
  return KODAX_TOOLS.filter((t) => Object.hasOwn(native, t.name))
    .map((t) => ({
      name: t.name,
      kind: native[t.name][0],
      effect: native[t.name][1],
      native: true,
    }));
}
const excluded = [
  'spawn_agent',
  'list_dispatchable_agents',
  'run_workflow',
  'send_message',
  'followup_task',
  'wait_agent',
  'list_agents',
  'interrupt_agent',
  'agent_output',
];
const registrations = new Map();
function attachProvider(provider) {
  if (!provider.name.startsWith('kbot-workbench-')) return () => {};
  let entry = registrations.get(provider.name);
  if (!entry) {
    entry = { users: 0, detach: registerModelProvider(provider.name, () => provider) };
    registrations.set(provider.name, entry);
  }
  entry.users++;
  return () => {
    if (--entry.users === 0) {
      entry.detach();
      registrations.delete(provider.name);
    }
  };
}

function reasoningOptions(effort, profile, customReasoning) {
  if (effort === 'off') return customReasoning || profile?.supportsDisabledThinking
    ? { reasoningMode: 'off', effort: 'none' } : {};
  if (effort && effort !== 'default' && (profile?.supportsReasoningEffort || customReasoning))
    return { effort };
  return { effort: profile?.defaultEffort || (customReasoning ? 'medium' : undefined) };
}

export async function managedTurn(turn, provider, instructions, toolFailure, modelFailure) {
  const { bot, connection, messages, onEvent } = turn;
  const redact = turn.redact || (text => text.replaceAll(connection.apiKey, '[已隐藏]'));
  // A capped reply is incomplete. Stop before the SDK's optional paid continuation.
  const limit = new AbortController();
  const signal = turn.signal ? AbortSignal.any([turn.signal, limit.signal]) : limit.signal;
  const tools = new Map((turn.tools || []).map((t) => [t.name, t]));
  const scoped = [...tools.values()]
    .filter((t) => !t.native)
    .map((t) => ({
      name: t.name,
      description: t.description,
      inputSchema: t.inputSchema,
      capabilityId: t.name,
      sideEffect:
        { read: 'readonly', internal: 'readonly', write: 'mutates-state', external: 'mutates-network' }[
          t.effect
        ] || 'mutates-state',
      planModeAllowed: t.effect === 'read' || t.effect === 'internal',
    }));
  const shellCalls = new Map();
  const leases = new Map(),
    operations = new Map();
  const key = (name, args) => JSON.stringify([name, args]);
  const extensionRuntime = {
    listRunTools: (id) => (id === 'mcp' ? scoped : []),
    async executeCapability(id, name, args) {
      signal?.throwIfAborted();
      const admitted = leases.get(key(name, args))?.shift();
      if (id !== 'mcp' || !admitted) return { kind: 'tool', isError: true, content: '本轮工具未获授权' };
      try {
        return { kind: 'tool', content: await admitted.perform() };
      } catch (e) {
        signal?.throwIfAborted();
        return { kind: 'tool', isError: true, content: toolFailure(e, name) };
      }
    },
  };
  const parent = turn.engineHome || tmpdir();
  if (turn.engineHome) await mkdir(parent, { recursive: true });
  const taskDir = await mkdtemp(join(parent, 'turn-'));
  const maintenance = [];
  let detach;
  try {
    detach = attachProvider(provider);
    const cwd = turn.workspace || taskDir;
    const writePaths = new Set();
    const writeRoots = new Set();
    const last = messages.at(-1)?.content;
    const prompt =
      typeof last === 'string'
        ? last
        : (last || [])
            .filter((b) => b.type === 'text')
            .map((b) => b.text)
            .join('\n');
    const artifacts = Array.isArray(last)
      ? last
          .filter((b) => b.type === 'image')
          .map((b) => ({ kind: 'image', path: b.path, mediaType: b.mediaType, source: 'user-inline' }))
      : [];
    const profile =
      provider.name === connection.provider
        ? getModelCapabilities(connection.provider, connection.model)?.reasoningProfile
        : undefined;
    let segment = '',
      thinking = false,
      sawTool = false;
    const options = {
      provider: provider.name,
      model: connection.model,
      ...reasoningOptions(bot.effort, profile, connection.reasoning),
      workMode: 'agent',
      guardrails: [{
        kind: 'tool', name: 'kbot-shell-output',
        async afterTool(call, result) {
          if (call.name !== 'bash' || typeof result.content !== 'string') return { action: 'allow' };
          return { action: 'rewrite', payload: { ...result, content: redact(result.content) } };
        },
      }],
      abortSignal: signal,
      session: { initialMessages: messages.slice(0, -1) },
      context: {
        workModePolicy: 'intersect',
        agentProfile: { id: bot.id, name: bot.name, instructions },
        prompt: { kodaxGuidance: 'omit' },
        hostMemory: 'off',
        executionCwd: cwd,
        // Select the SDK host route. Each concrete bash call still needs its one-use KBot approval.
        resolveShellPermissionMode: () => 'full-access',
        async authorizeShellHostExecution(request) {
          const approved = shellCalls.get(request.toolCallId);
          shellCalls.delete(request.toolCallId);
          return !signal.aborted && !!approved && approved.input === JSON.stringify(request.toolInput) && (approved.recheck?.() ?? true);
        },
        gitRoot: null,
        projectRulesRoot: cwd,
        configHome: turn.engineHome || taskDir,
        managedTaskWorkspaceDir: taskDir,
        workspaceSandboxRoots: {
          list: () => [...writeRoots],
          async register() {
            throw Error('工具不能自行添加写入范围');
          },
          async unregister(root) {
            writeRoots.delete(root);
          },
        },
        inputArtifacts: artifacts,
        excludeTools: excluded,
        toolVisibilityPolicy: (t) => tools.has(t.name),
        assertReadablePath: turn.assertPath,
      },
      extensionRuntime,
      events: {
        scheduleManagedTaskMaintenance(project) { maintenance.push(project()); },
        onRetry(reason) {
          if (/output budget reached|max_tokens|output token limit/i.test(reason))
            limit.abort(Error('模型达到输出上限，回复未完成'));
        },
        onThinkingDelta(delta) {
          if (delta && !thinking) {
            thinking = true;
            onEvent?.({ type: 'thinking' });
          }
        },
        onTextDelta(text) {
          if (!text) return;
          thinking = false;
          sawTool = false;
          segment += text;
          onEvent?.({ type: 'text_delta', text });
        },
        async beforeToolExecute(name, args, meta) {
          signal?.throwIfAborted();
          const t = tools.get(name);
          if (!t) return false;
          if (!sawTool) {
            onEvent?.({ type: 'tool_preamble', text: segment });
            segment = '';
            sawTool = true;
          }
          // SDK capacity recovery issues opaque, in-memory text capabilities. Its read tool
          // validates these itself and applies assertReadablePath to every filesystem fallback.
          const pagedRead = name === 'read' && /^kodax-transient:\/\/text\/[a-f0-9]{64}$/.test(args.path);
          const writesPath = t.native && t.effect === 'write' && name !== 'undo';
          if (t.native && !pagedRead && (writesPath || ['read', 'glob', 'grep'].includes(name))) {
            try {
              turn.assertPath?.(args.path || '.');
            } catch {
              return '工作台路径未获允许';
            }
          }
          // SDK undo chooses its own canonical backup. Recheck every possible target of this run.
          if (name === 'undo' && t.native) {
            try { for (const path of writePaths) turn.assertPath?.(path); }
            catch { return '撤销目标已不在允许范围'; }
          }
          if (['todo_create','todo_update'].includes(name) && (args.evaluator || args.items?.some?.(item => item.evaluator)))
            return '工作台待办用于记录进度；运行检查请使用命令工具。';
          const admission = t.admit ? await t.admit(args, name === 'undo' ? [...writePaths].join('、') : undefined)
            : { perform: () => t.execute(args) };
          if (!admission) return '用户或授权策略拒绝了此动作，未执行。';
          if (t.native) {
            if (name === 'undo') {
              try { for (const path of writePaths) turn.assertPath?.(path); }
              catch { admission.failed(Error('撤销目标已变化')); return '撤销目标已不在允许范围'; }
            }
            if (name === 'bash' && meta?.toolId) shellCalls.set(meta.toolId, { input: JSON.stringify(args), recheck: admission.recheck });
            if (writesPath) {
              const target = turn.assertPath?.(args.path) || resolve(cwd, args.path);
              writeRoots.add(dirname(target));
              writePaths.add(target);
            }
            operations.set(meta?.executionId || meta?.toolId, admission);
          } else {
            const k = key(name, args);
            if (!leases.has(k)) leases.set(k, []);
            leases.get(k).push(admission);
          }
          return true;
        },
        onToolResult(result, meta) {
          shellCalls.delete(result.id);
          const id = operations.has(meta?.executionId) ? meta.executionId : result.id;
          const receipt = operations.get(id);
          if (!receipt) return;
          operations.delete(id);
          // rc.7 can return an HTTP error page inside a successful retrieval envelope.
          const fetchSummary = result.name === 'web_fetch' && result.content.startsWith('Retrieval result for web_fetch\n')
            ? result.content.split('\n\n',1)[0].split('\n').find(line=>line.startsWith('Summary: ')) : '';
          if (result.toolResult?.is_error || /^\[(?:Tool )?Error\]/i.test(result.content) || / with non-success status \d{3}\.$/.test(fetchSummary))
            receipt.failed(Error('工具未完成'));
          else {
            const restored = result.name === 'undo' && /^Restored: (.+)$/.exec(result.content)?.[1];
            const source = fetchSummary && /Fetched (https?:\/\/\S+) \(2\d\d\)\.$/.exec(fetchSummary)?.[1];
            receipt.completed(result.content, restored && writePaths.has(restored) ? restored : undefined,source);
          }
        },
      },
    };
    if (resolveWorkMode(options) !== 'agent') throw Error('KodaX 未进入托管 Agent 模式');
    const result = await runWithProviderCredential(provider.name, connection.apiKey, () =>
      runManagedTask(options, prompt)
    ).catch(error => {
      signal.throwIfAborted();
      throw modelFailure(error);
    });
    signal.throwIfAborted();
    return completedText(result, redact);
  } finally {
    await Promise.allSettled(maintenance);
    detach?.();
    await rm(taskDir, { recursive: true, force: true, maxRetries: 4 });
  }
}

export function completedText(result, redact) {
  if (result.limitReached) throw Error('托管 Agent 达到迭代上限，工作尚未完成');
  if (result.failure) {
    const f = result.failure;
    const status = f.httpStatus ? `（HTTP ${f.httpStatus}）` : '';
    const reason = f.httpStatus === 402 || isProviderQuotaError(f)
      ? '供应商余额或配额不足'
      : ({
          rate_limit: '模型服务限流', provider_overloaded: '模型服务过载',
          request_timeout: '模型请求超时', stream_idle_timeout: '回复流超时',
          chunk_timeout: '回复流超时', incomplete_stream: '模型回复流中断',
          connection_failure: '模型服务连接失败', user_abort: '任务已取消',
        })[f.errorClass] || f.safeMessage || '托管 Agent 执行失败';
    const detail = f.detail && f.detail !== reason ? '。' + f.detail : '';
    throw Error(redact(reason + status + detail).slice(0, 600));
  }
  if (result.interrupted) throw Error('托管 Agent 已中断，工作尚未完成');
  if (!result.success || !result.lastText?.trim()) throw Error('托管 Agent 未形成完整交付');
  return result.lastText;
}
