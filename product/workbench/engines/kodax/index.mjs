import { createAgent, Runner } from '@kodax-ai/kodax/agent';
import {
  classifyStopReason,
  createCustomProvider,
  getProvider,
  KODAX_PROVIDER_SNAPSHOTS,
  KodaXAnthropicCompatProvider,
  KodaXOpenAICompatProvider,
  runWithProviderCredential,
} from '@kodax-ai/kodax/llm';

function protocolOf(provider) {
  if (provider instanceof KodaXAnthropicCompatProvider) return 'anthropic';
  if (provider instanceof KodaXOpenAICompatProvider) return 'openai';
}

export function listProviders() {
  return Object.keys(KODAX_PROVIDER_SNAPSHOTS).flatMap((name) => {
    const provider = getProvider(name);
    const protocol = protocolOf(provider);
    const baseUrl = provider.getBaseUrl();
    return protocol && baseUrl ? [{ id: name, name, protocol, baseUrl, models: provider.getAvailableModels() }] : [];
  });
}

function normalizeBaseUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error('模型服务地址无效');
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error('请输入不含凭据和查询参数的 HTTP(S) 模型服务地址');
  }
  return url.href.replace(/\/+$/, '');
}

function resolveProvider(connection, model) {
  const { protocol } = connection;
  if (protocol !== 'openai' && protocol !== 'anthropic') throw new Error('模型服务协议不受支持');
  const baseUrl = normalizeBaseUrl(connection.baseUrl);
  if (Object.hasOwn(KODAX_PROVIDER_SNAPSHOTS, connection.provider)) {
    const known = getProvider(connection.provider);
    const defaultUrl = known.getBaseUrl();
    if (protocolOf(known) === protocol && defaultUrl && normalizeBaseUrl(defaultUrl) === baseUrl) return known;
  }

  return createCustomProvider({
    name: 'kbot-workbench',
    protocol,
    baseUrl,
    model,
    // The SDK requires an environment fallback name even with request-local credentials.
    apiKeyEnv: 'KBOT_WORKBENCH_REQUEST_KEY',
    reasoning: 'none',
    ...(protocol === 'openai' ? { maxOutputTokensField: 'max_tokens' } : {}),
  });
}

export async function runTurn({ bot, connection, messages, tools = [], signal, onEvent }) {
  signal?.throwIfAborted();
  const model = connection.model?.trim();
  const apiKey = connection.apiKey?.trim();
  if (!model || !apiKey) throw new Error('请填写模型和 API 密钥');
  const provider = resolveProvider(connection, model);
  const instructions = [`你是 ${bot.name}。`, bot.role].filter(Boolean).join('\n');
  const definitions = tools.map(({ name, description, inputSchema, execute }) => ({
    name,
    description,
    input_schema: inputSchema,
    async execute(args) {
      signal?.throwIfAborted();
      try {
        const content = await execute(args);
        signal?.throwIfAborted();
        return { content };
      } catch {
        signal?.throwIfAborted();
        return { content: '工具执行失败', isError: true };
      }
    },
  }));
  const wireTools = definitions.map(({ name, description, input_schema }) => ({ name, description, input_schema }));
  const agent = createAgent({ id: bot.id, name: bot.name, instructions, tools: definitions });
  const result = await Runner.run(agent, messages, {
    tracer: null,
    abortSignal: signal,
    async llm(transcript) {
      signal?.throwIfAborted();
      const stream = await runWithProviderCredential(provider.name, apiKey, () => provider.stream(
        [...transcript], wireTools, instructions, false, {
          modelOverride: model,
          singleAttempt: true,
          env: {},
          fetch: (input, init) => globalThis.fetch(input, { ...init, redirect: 'error' }),
          onTextDelta(text) {
            if (!signal?.aborted) onEvent?.({ type: 'text_delta', text });
          },
        }, signal,
      )).catch((error) => {
        signal?.throwIfAborted();
        const status = error?.status;
        throw new Error(Number.isInteger(status) ? `模型请求失败（HTTP ${status}）` : '模型请求失败');
      });
      signal?.throwIfAborted();

      const stop = classifyStopReason(stream.stopReason);
      if (stop === 'truncated') throw new Error('模型回复达到输出上限');
      if (stop === 'refused') throw new Error('模型拒绝回复');
      if (stop !== 'end' && stop !== 'tool') throw new Error('模型回复未正常结束');
      const text = stream.textBlocks.map((block) => block.text).join('');
      if (!stream.toolBlocks.length && (stop === 'tool' || !text.trim())) {
        throw new Error('模型未返回完整回复');
      }
      return {
        text,
        toolCalls: stream.toolBlocks,
        stopReason: stream.stopReason,
        contentBlocks: stream.contentBlocks,
        thinkingBlocks: stream.thinkingBlocks,
        nativeHistory: stream.nativeHistory,
      };
    },
  });
  signal?.throwIfAborted();
  if (typeof result.output !== 'string' || !result.output.trim()) throw new Error('模型未返回最终正文');
  return result.output;
}
