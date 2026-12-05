import { createHash } from 'node:crypto';
import { reportUsage } from './token-usage.mjs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname, isAbsolute, relative, sep } from 'node:path';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { classifyBashCommand, isBashReadCommandAutoAllowed } from '@kodax-ai/kodax/coding';
import { runHostTurn } from './host-turn.mjs';
export { closeHost, resetSession } from './host-turn.mjs';
import {
  classifyStopReason,
  createCustomProvider,
  getProvider,
  getModelCapabilities,
  isProviderQuotaError,
  KODAX_PROVIDER_SNAPSHOTS,
  KodaXAnthropicCompatProvider,
  KodaXContextOverflowError,
  KodaXNetworkError,
  KodaXOpenAICompatProvider,
  KodaXRateLimitError,
  runWithProviderCredential,
} from '@kodax-ai/kodax/llm';

export const id = 'kodax';
export const name = 'KodaX';
export const capabilities = { providerManaged: true, supportsImages: true, reasoningEfforts: ['off','low','medium','high'] };

// Git discovers repositories above cwd and some local configs invoke external programs.
function localStatus(workspace, guard) {
  if (['GIT_DIR','GIT_WORK_TREE','GIT_INDEX_FILE','GIT_COMMON_DIR','GIT_CONFIG_PARAMETERS'].some(k => process.env[k])) return false;
  // Only inspect configuration names; credential and HTTP option values stay private.
  const count = Number(process.env.GIT_CONFIG_COUNT || 0);
  if (!Number.isSafeInteger(count) || count < 0 || count > 256) return false;
  for (let i = 0; i < count; i++)
    if (!/^(?:safe\.directory|core\.autocrlf|credential\.|http\.|protocol\.|url\.)/i.test(process.env['GIT_CONFIG_KEY_' + i] || '')) return false;
  const root = guard('.');
  for (let dir = root; ; dir = dirname(dir)) {
    const git = join(dir, '.git');
    const info = lstatSync(git, { throwIfNoEntry: false });
    if (info) {
      if (dir !== root || !info.isDirectory() || info.isSymbolicLink()) return false;
      const config = readFileSync(guard(join(git, 'config')), 'utf8');
      return !/\[\s*(?:include|filter|submodule|diff)|^\s*(?:fsmonitor|worktree|attributesfile)\s*=/im.test(config)
        && !existsSync(join(git, 'config.worktree')) && !existsSync(join(root, '.gitmodules'));
    }
    if (dirname(dir) === dir) return true;
  }
}

// The SDK classifies shell syntax. Only literal workspace operands can be checked by KBot.
export function classifyToolAction(tool, args, { workspace, assertPath } = {}) {
  if (!tool.native || tool.name !== 'run_command' || typeof args.command !== 'string') return tool.effect;
  const command = args.command.trim();
  if (!workspace || !assertPath || args.run_in_background || !/^[\p{L}\p{N}_. /-]+$/u.test(command) ||
      !isBashReadCommandAutoAllowed(command, workspace) || classifyBashCommand(command).level !== 'safe') return 'exec';
  const [program, ...tokens] = command.split(/ +/);
  if (process.platform === 'win32' && program !== 'dir' &&
      ['', ...(process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';')].some(ext => existsSync(join(workspace, program + ext))))
    return 'exec';
  if (program === 'git') {
    if (!/^git status(?: --short| --branch| -sb)*$/.test(command)) return 'exec';
    try { return localStatus(workspace, assertPath) ? 'read' : 'exec'; }
    catch { return 'exec'; }
  }
  if (!['ls','dir','pwd','cat','type'].includes(program)) return 'exec';
  for (const token of tokens) {
    if (program === 'ls' && /^-[alh]+$/.test(token)) continue;
    if (token.startsWith('-') || token.startsWith('/') || program === 'pwd') return 'exec';
    try {
      const rel = relative(assertPath('.'), assertPath(token));
      if (isAbsolute(rel) || rel === '..' || rel.startsWith('..' + sep)) return 'exec';
    } catch { return 'deny'; }
  }
  return 'read';
}

function protocolOf(provider) {
  if (provider instanceof KodaXAnthropicCompatProvider) return 'anthropic';
  if (provider instanceof KodaXOpenAICompatProvider) return 'openai';
}

const displayNames = {
  anthropic: 'Anthropic', openai: 'OpenAI', deepseek: 'DeepSeek', kimi: 'Kimi (Moonshot)',
  'kimi-code': 'Kimi for Coding', qwen: 'Qwen (Alibaba)', 'qwen-token-plan': 'Qwen Token Plan',
  zhipu: 'Zhipu (BigModel)', 'zhipu-coding': 'Zhipu Coding Plan', 'zai-coding': 'Z.ai Coding Plan',
  'minimax-coding': 'MiniMax Coding', 'mimo-coding': 'MiMo Coding (Xiaomi)', mimo: 'MiMo (Xiaomi)',
  'ark-coding': 'Volcengine Ark Coding',
};
export function listProviders() {
  return Object.keys(KODAX_PROVIDER_SNAPSHOTS).flatMap((name) => {
    const provider = getProvider(name);
    const protocol = protocolOf(provider);
    const baseUrl = provider.getBaseUrl();
    return protocol && baseUrl ? [{ id: name, name: displayNames[name] || name, protocol, baseUrl, apiKeyEnv: KODAX_PROVIDER_SNAPSHOTS[name].apiKeyEnv, environmentAvailable: !!process.env[KODAX_PROVIDER_SNAPSHOTS[name].apiKeyEnv]?.trim(), defaultModel: KODAX_PROVIDER_SNAPSHOTS[name].model, models: provider.getAvailableModels() }] : [];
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

// Only the Host resolves an explicitly selected environment credential for its canonical SDK route.
export function environmentCredential(c, env = process.env) {
  if (!Object.hasOwn(KODAX_PROVIDER_SNAPSHOTS,c.provider)) return '';
  const known=getProvider(c.provider);
  if (!known.getBaseUrl() || protocolOf(known)!==c.protocol ||
    normalizeBaseUrl(known.getBaseUrl())!==normalizeBaseUrl(c.baseUrl)) return '';
  return env[KODAX_PROVIDER_SNAPSHOTS[c.provider].apiKeyEnv]?.trim() || '';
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

  if (typeof connection.id !== 'string' || !connection.id) throw new Error('自定义模型连接缺少 ID');
  const connectionHash = createHash('sha256').update(JSON.stringify([connection.id, baseUrl, model, protocol, !!connection.reasoning, !!connection.imageInput])).digest('hex');
  return createCustomProvider({
    name: `kbot-workbench-${connectionHash}`,
    protocol,
    baseUrl,
    model,
    // The SDK requires an environment fallback name even with request-local credentials.
    apiKeyEnv: 'KBOT_WORKBENCH_REQUEST_KEY',
    reasoning: connection.reasoning ? { efforts: ['off', 'low', 'medium', 'high'], default: 'medium' } : 'none',
    imageInput: connection.imageInput === true,
    ...(protocol === 'openai' ? { maxOutputTokensField: 'max_tokens' } : {}),
  });
}

function modelFailure(error) {
  const metadata = error?.metadata;
  const candidate = metadata?.httpStatus ?? error?.status ?? error?.statusCode;
  const status = Number.isInteger(candidate) && candidate >= 400 && candidate <= 599 ? candidate : undefined;
  const prefix = status ? `模型请求失败（HTTP ${status}）` : '模型请求失败';
  let reason;
  if (error instanceof KodaXContextOverflowError) reason = '输入超出模型容量，请缩短对话或减少材料';
  else if (status === 401) reason = '请检查此连接的 API 密钥是否有效';
  else if (status === 403) reason = '请核对账号是否有权使用此服务和模型';
  else if (status === 402 || isProviderQuotaError(error)) reason = '请在供应商处核对余额与模型配额';
  else if (status === 429 || error instanceof KodaXRateLimitError) reason = '模型服务限流，请降低请求频率，稍后再试';
  else if (metadata?.upstreamCode === 'model_not_found') reason = '请检查模型 ID 和账号的模型访问权限';
  else if (status === 404) reason = '请检查模型 ID、服务地址和兼容协议';
  else if (status === 413) reason = '请求过大，请减少材料或缩短对话';
  else if (status >= 500) reason = '模型服务暂时不可用，请检查供应商状态';
  else if (error instanceof KodaXNetworkError && error.isTimeout) reason = '连接超时，请检查网络和服务状态';
  else if (error instanceof KodaXNetworkError || error?.cause?.code === 'ECONNREFUSED') reason = '请检查网络并确认服务正在运行';
  else if (metadata?.stage === 'response_stream') reason = '回复流中断，请检查网络和服务状态后再决定是否重试';
  else reason = '请检查模型服务地址、协议和连接设置';
  return new Error(`${prefix}。${reason}。`);
}

function toolFailure(error, name, fallback = '工具执行失败。请检查参数和操作前提，需要补充信息时向用户说明。') {
  // Tool errors can contain paths, commands, remote responses and credentials.
  const code = error?.code;
  if (name === 'run_command' && Number.isSafeInteger(code) && code !== 0) {
    return [`命令执行失败（退出码 ${code}）。请检查命令与参数。`, error.safeSummary].filter(Boolean).join('\n');
  }
  switch (code) {
    case 'E_DOCUMENT_TOOL': return '此文件为办公文档，请使用 read_document 按页或工作表读取；若工具未列出，请用户先引用此文档。';
    case 'E_DOC_PARSE': return name==='read_document' ? error.message : '文档无法解析。';
    case 'E_TEAM_ACTION': return ['manage_task','manage_bot','manage_group','group_post','manage_duty','bot_memory','team_roster','inspect_work'].includes(name)
      ? error.message : '当前场景不能执行该团队操作。';
    case 'E_BOT_ACTION': return name === 'manage_bot' ? error.message : '同事设置未更改。';
    case 'E_DUTY_REVIEW': return error.message;
    case 'E_DUTY_ACTION': return ['duty_verify_state','manage_duty','duty_mark_quiet','duty_submit_suggestion'].includes(name) ? error.message : '职责操作未完成。';
    case 'E_GROUP_ACTION': return ['manage_group','group_post'].includes(name)
      ? error.message : '群操作未完成，请核对目标群。';
    case 'E_BOT_UNKNOWN': return '找不到指定同事。请用 team_roster 核对当前同事及 ID，或向用户确认人选。';
    case 'E_IMAGE_REF': return '图片引用无效、已清除或不属于本次会话中交给你的附件。请使用消息所附的原始引用。';
    case 'E_BOT_VISION': return '目标同事当前模型不支持图片输入。请用 team_roster 查找已配置且能接收图片的同事，或调整方案。';
    case 'E_BOT_CONNECTION': return '所选连接或模型当前不可用。请用 team_roster(includeConnections: true) 核对最新配置。';
    case 'E_DELEGATION_CYCLE': return '这次委托会回到自己或已在同一委托链中的同事。请选链外同事，或由当前同事继续处理。';
    case 'E_PRIVATE_PATH': return '该路径属于工作台私有设置。请选择用户提供的资料或工作文件。';
    case 'E_WORKSPACE_PATH': return '相对路径只能访问当前工作目录。请核对相对路径，或请用户明确指定外部文件。';
    case 'E_PATH_ALIAS': return '无法安全解析此路径。请使用目标文件或目录的普通路径。';
    case 'E_SKILL_PATH': return '技能资源只读，且须位于已登记的技能目录内。';
    case 'E_READONLY_PATH': return '随单材料只读，请在自己的工作目录另存结果。';
    case 'E_PATH_AUDIENCE': return '请仅使用本会话已共享的交付或本派单可读的附件。';
    case 'E_TOOL_CONFIG_CHANGED': return '工具配置已变更，请核对设置后重新发起请求。';
    case 'E_TEXT_UTF8': return '文件不是有效的 UTF-8 文本。请选择 UTF-8 文本文件。';
    case 'E_EDIT_NOT_FOUND': return '文件中找不到指定原文。请重新读取文件并核对要替换的文字。';
    case 'E_EDIT_AMBIGUOUS': return '原文出现多次。请加入足够上下文来唯一定位要修改的位置。';
    case 'E_EDIT_CHANGED': return '文件发生变化。请重新读取并核对后再修改。';
    case 'ENOENT': return '找不到指定路径或程序。请检查路径或程序名称。';
    case 'EISDIR':
    case 'ENOTDIR': return '目标类型不匹配。请确认应传入文件还是目录。';
    case 'EACCES':
    case 'EPERM': return '权限不足。请检查此操作是否获准，以及系统是否允许访问。';
    case 'ENOSPC': return '存储空间不足。请检查文件保存位置的剩余空间。';
    case 'EROFS': return '目标位置是只读的。请检查文件或目录的写入权限。';
    case 'ETIMEDOUT': return '工具执行超时。请检查目标服务，或缩小操作范围。';
    case 'ERR_INVALID_ARG_TYPE':
    case 'ERR_INVALID_ARG_VALUE':
    case 'ERR_OUT_OF_RANGE': return '参数无效。请按工具定义检查参数类型和取值。';
    case 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER': return '命令输出过长。请缩小读取范围或限制输出。';
    default: return fallback;
  }
}

export function supportsImages(c) {
  if (!Object.hasOwn(KODAX_PROVIDER_SNAPSHOTS,c.provider)) return c.imageInput === true;
  return ['image-input','full'].includes(getModelCapabilities(c.provider,c.model)?.multimodalSupport);
}
export const acceptsTurnContext = true;
export async function runTurn(turn) {
  if(!turn.messages.some(m=>Array.isArray(m.content) && m.content.some(b=>b.type==='image' && b.bytes)))return runSdk(turn);
  if(!supportsImages(turn.connection)) throw Error('此模型未配置图片输入');
  const dir=await mkdtemp(join(tmpdir(),'kbot-vision-'));
  try {
    let index=0;
    const messages=[];
    for(const message of turn.messages){
      if(!Array.isArray(message.content)){messages.push(message);continue;}
      const content=[];
      for(const b of message.content){
        if(b.type!=='image'||!b.bytes){content.push(b);continue;}
        const path=join(dir,String(index++)+'.png');
        await writeFile(path,b.bytes,{mode:0o600,signal:turn.signal});
        content.push({type:'image',path,mediaType:'image/png'});
      }
      messages.push({...message,content});
    }
    return await runSdk({...turn,messages});
  } finally {await rm(dir,{recursive:true,force:true});}
}
async function runSdk(turn) {
  const { bot, connection, messages, signal, singleRequest } = turn;
  signal?.throwIfAborted();
  const model = connection.model?.trim();
  const provider = resolveProvider(connection, model);
  const apiKey = connection.apiKey?.trim();
  if (!model || !apiKey) throw new Error('请在此供应商的卡片中配置有效的 API Key');
  const instructions = [`你是 ${bot.name}。`, bot.role].filter(Boolean).join('\n');
  if (!singleRequest && !turn.lightweight) {
    const preset=Object.hasOwn(KODAX_PROVIDER_SNAPSHOTS,provider.name) ? KODAX_PROVIDER_SNAPSHOTS[provider.name] : null;
    const capabilities=preset && getModelCapabilities(provider.name,model);
    const route={...connection,...(preset && {
      reasoningPreset:capabilities?.reasoningProfile?.reasoningPreset,defaultEffort:capabilities?.reasoningProfile?.defaultEffort,
      imageInput:supportsImages(connection),contextWindow:capabilities?.contextWindow ?? preset.contextWindow,
      maxOutputTokens:capabilities?.maxOutputTokens ?? preset.maxOutputTokens,
    })};
    const name=connection.hostProvider ?? (preset && connection.credentialSource!=='env'
      ? 'kbot-workbench-'+createHash('sha256').update(JSON.stringify([connection.id,provider.name,model])).digest('hex')
      : provider.name);
    const recovery=provider.name==='deepseek' && ['deepseek-flash','deepseek-v4-pro'].includes(model)
      ? {name:name+'-chat',connection:{...route,protocol:'openai',baseUrl:'https://api.deepseek.com',
        ...(connection.credentialSource==='env' && {apiKeyEnv:'DEEPSEEK_API_KEY'}),
        reasoningPreset:model==='deepseek-flash'?'deepseek-v4-flash-openai':'deepseek-v4-pro-openai'}} : null;
    return runHostTurn({...turn,connection:route,recovery},name,instructions,toolFailure);
  }
  const result = await runWithProviderCredential(provider.name, apiKey, () => provider.stream(
    messages, [], instructions, undefined, {
      modelOverride: model, maxOutputTokensOverride: singleRequest ? 128 : turn.usageKind === 'compact' ? 3200 : 512,
      singleAttempt: true, env: {}, fetch: (url, init) => fetch(url, {...init, redirect:'error'}),
    }, signal
  )).catch(error => { reportUsage(error?.usage,turn.onEvent); signal?.throwIfAborted(); throw modelFailure(error); });
  reportUsage(result.usage,turn.onEvent);
  const stop = classifyStopReason(result.stopReason);
  if (singleRequest && stop === 'truncated') return '服务已响应，连接探测达到输出上限';
  if (result.toolBlocks.length) throw Error(singleRequest ? '连接测试收到意外的工具调用' : '模型返回意外的工具调用');
  if (stop !== 'end') throw Error('模型未返回完整回复');
  return result.textBlocks.map(b => b.text).join('');
}
export { discoverSkillCatalog, listSkills, prepareSkillManifest } from './skills.mjs';
export { nativeTools, initializeHost } from './native-tools.mjs';
