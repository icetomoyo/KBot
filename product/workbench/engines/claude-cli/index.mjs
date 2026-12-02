import { spawn, execFile } from 'node:child_process';
import { constants, mkdirSync } from 'node:fs';
import { access, stat, writeFile } from 'node:fs/promises';
import { schema, readPreview } from '../../core/local-tools.mjs';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { openTools } from './bridge.mjs';

const windows = process.platform === 'win32';
const capabilities = {providerManaged:false,supportsImages:false,reasoningEfforts:[]};
async function findBinary(override) {
  const paths = override ? [override] : [...(process.env.PATH||'').split(delimiter),join(homedir(),'.local','bin')]
    .filter(dir=>isAbsolute(dir)).map(dir=>join(dir,windows?'claude.exe':'claude'));
  for (const p of paths) {
    if (!isAbsolute(p) || /^[\\/]{2}/.test(p)) continue;
    try { await access(p,constants.X_OK); if ((await stat(p)).isFile()) return p; } catch {}
  }
}
function childEnv() {
  const allowed = /^(?:path|home|userprofile|systemroot|windir|comspec|pathext|appdata|localappdata|temp|tmp|lang|LC_ALL|CLAUDE_CONFIG_DIR|CLAUDE_CODE_OAUTH_TOKEN|ANTHROPIC_API_KEY)$/i;
  return {...Object.fromEntries(Object.entries(process.env).filter(([k])=>allowed.test(k))),CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC:'1'};
}
function killTree(child) {
  if (!child.pid) return;
  if (windows) return new Promise(done=>execFile(join(process.env.SystemRoot,'System32','taskkill.exe'),
    ['/pid',String(child.pid),'/t','/f'],{windowsHide:true},()=>{child.kill();done();}));
  try { process.kill(-child.pid,'SIGKILL'); } catch { child.kill(); }
}
function reportUsage(turn, result) {
  // modelUsage partitions the terminal receipt, including any CLI fallback model.
  const models = Object.entries(result?.modelUsage || {});
  if (!models.length && result?.usage) models.push([turn.bot.model || 'CLI 默认模型',result.usage]);
  for (const [model,u] of models) {
    const input = u.inputTokens ?? u.input_tokens, output = u.outputTokens ?? u.output_tokens;
    if (!Number.isSafeInteger(input) || !Number.isSafeInteger(output)) continue;
    const read = u.cacheReadInputTokens ?? u.cache_read_input_tokens ?? 0;
    const write = u.cacheCreationInputTokens ?? u.cache_creation_input_tokens ?? 0;
    turn.onEvent?.({type:'usage', provider:'claude-cli', model, inputTokens:input+read+write,
      outputTokens:output, cacheReadTokens:read, cacheWriteTokens:write});
  }
}
function runProcess(bin,args,input,cwd,turn) {
  return new Promise((resolve,reject)=>{
    const child=spawn(bin,args,{cwd,env:childEnv(),shell:false,windowsHide:true,detached:!windows,stdio:['pipe','pipe','pipe']});
    let killing, result, partial=false, failure;
    const abort=()=>{killing ??= killTree(child);};
    turn.signal?.addEventListener('abort',abort,{once:true});
    child.on('error',()=>{failure=Error('Claude CLI 无法启动，请检查本机安装和执行权限');});
    child.stdin.on('error',()=>{});
    child.stderr.resume();
    const lines=createInterface({input:child.stdout,crlfDelay:Infinity});
    lines.on('line',line=>{
      if (failure || turn.signal?.aborted || !line.trim()) return;
      try {
        const msg=JSON.parse(line), event=msg.event;
        if(msg.type==='stream_event' && event?.type==='content_block_delta') {
          if(event.delta?.type==='text_delta'){ partial=true;turn.onEvent?.({type:'text_delta',text:event.delta.text}); }
          if(event.delta?.type==='thinking_delta') turn.onEvent?.({type:'thinking'});
        }
        if(event?.type==='content_block_start' && event.content_block?.type==='tool_use')
          turn.onEvent?.({type:'tool_activity',name:event.content_block.name});
        if(msg.type==='assistant' && !partial)
          for(const block of msg.message?.content||[]) if(block.type==='text') turn.onEvent?.({type:'text_delta',text:block.text});
        if(msg.type==='result') result=msg;
      } catch { failure=Error('Claude CLI 返回了无效的流式 JSON');abort(); }
    });
    child.on('close',async code=>{
      turn.signal?.removeEventListener('abort',abort);
      await killing;
      reportUsage(turn,result);
      if(turn.signal?.aborted) return reject(Error('已取消 Claude CLI 回合'));
      if(failure) return reject(failure);
      if(code!==0 || result?.is_error || result?.subtype!=='success' || typeof result.result!=='string')
        return reject(Error('Claude CLI 未完成。请在本机检查 claude auth status、CLI 版本及模型权限。'));
      resolve(result);
    });
    child.stdin.end(input);
    if(turn.signal?.aborted) abort();
  });
}
export function claudeEngine({executable=process.env.KBOT_CLAUDE_BIN,prefix=[]}={}) {
  let home;
  const binding=(fn)=>{
    const db=new DatabaseSync(join(home,'sessions.sqlite'));
    try { return fn(db); } finally { db.close(); }
  };
  let probe;
  const detect=()=>probe ??= (async()=>{
    const bin=await findBinary(executable);
    if (!bin) return {available:false,detail:'未找到 Claude CLI，请安装 claude 或设置 KBOT_CLAUDE_BIN 后重开。'};
    const help=await new Promise(done=>execFile(bin,[...prefix,'--help'],{windowsHide:true,env:childEnv(),timeout:4000},(err,out)=>done(err?'':out)));
    const supported=['--restricted','--include-partial-messages','--system-prompt-snapshot','--strict-mcp-config','--resume'].every(flag=>help.includes(flag));
    return supported ? {available:true,detail:'本机 Claude CLI 已就绪，使用 CLI 自己的登录。'} :
      {available:false,detail:'本机 Claude CLI 缺少所需的流式或隔离选项，请更新后重开。'};
  })();
  return {
    id:'claude-cli',name:'Claude CLI',capabilities,detect,
    nativeTools(ctx) {
      function target(path) {
        if (typeof path !== 'string' || !path || isAbsolute(path)) throw Error('请使用同事工作目录内的相对路径');
        return ctx.assertPath(path);
      }
      return [
        { name:'read_file',effect:'read',description:'分页读取自己工作目录或会话内已获准的 UTF-8 交付文本。用返回的 next 继续。',
          inputSchema:schema({path:'工作目录相对路径或交付索引中的路径',offset:{type:'integer',minimum:0},length:{type:'integer',minimum:1,maximum:48000}},['path']),
          async execute({path,offset=0,length=48000}) {
            if(!Number.isSafeInteger(offset) || offset<0 || !Number.isSafeInteger(length) || length<=0 || length>48000) throw Error('请提供有效的文本读取范围');
            const shared=typeof path==='string' && isAbsolute(path) && ctx.sharedPath?.(path);
            return JSON.stringify(await readPreview(ctx,shared ? ctx.assertPath(path) : target(path),offset,length));
          } },
        { name:'write_file',effect:'write',description:'在自己的工作目录写入 UTF-8 文本',inputSchema:schema({path:'相对路径',content:'正文'}),
          async execute({path,content}) {const file=target(path);await writeFile(file,content,{signal:ctx.signal});return file;} },
      ];
    },
    initializeHost(root){
      home=join(root,'engine-state','claude-cli');mkdirSync(home,{recursive:true});
      binding(db=>db.exec('CREATE TABLE IF NOT EXISTS bindings(chat TEXT,bot TEXT,id TEXT,PRIMARY KEY(chat,bot))'));
      const config = process.env.CLAUDE_CONFIG_DIR || join(homedir(),'.claude');
      return [home,config,join(homedir(),'.claude.json')];
    },
    resetSession({chatId,botId}){
      binding(db=>chatId?db.prepare('DELETE FROM bindings WHERE chat=?').run(chatId):db.prepare('DELETE FROM bindings WHERE bot=?').run(botId));
    },
    async runTurn(turn){
      const bin=await findBinary(executable);
      const status=await detect();
      if(!bin || !status.available) throw Error(bin ? status.detail : '本机找不到 Claude CLI');
      turn.signal?.throwIfAborted();
      const cwd=turn.workspace || join(home,'probe');mkdirSync(cwd,{recursive:true});
      // Delegations carry private materials and have different audiences even inside the same group.
      // Group participants and allowed materials can change between turns. Only the Host's current group transcript is shared.
      const key=turn.delegated || turn.group ? null : turn.sessionKey;
      const previous=key && binding(db=>db.prepare('SELECT id FROM bindings WHERE chat=? AND bot=?').get(key.chatId,key.botId))?.id;
      const bridge=turn.tools?.length ? await openTools(turn) : null;
      try {
        // Only scoped Host capabilities can run. The Host applies the Bot and delegation chain's actual mode.
        const args=[...prefix,'-p','--output-format','stream-json','--verbose','--include-partial-messages','--restricted',
          '--disable-slash-commands','--strict-mcp-config','--tools','','--permission-mode',turn.bot.mode==='ask-on-write'?'manual':'dontAsk',
          '--system-prompt-snapshot','off','--system-prompt',turn.bot.role || turn.bot.name];
        if(bridge) args.push('--mcp-config',JSON.stringify(bridge.config),'--allowedTools','mcp__kbot__*');
        if(turn.bot.model) args.push('--model',turn.bot.model);
        if(previous) args.push('--resume',previous);
        if(!key) args.push('--no-session-persistence');
        // Other members can speak while this Bot is away. The Host transcript is authoritative for groups.
        const context=previous ? turn.messages.slice(-1) : turn.messages;
        const result=await runProcess(bin,args,JSON.stringify(context),cwd,turn);
        turn.signal?.throwIfAborted();
        if(key && /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(result.session_id))
          binding(db=>db.prepare('INSERT OR REPLACE INTO bindings VALUES(?,?,?)').run(key.chatId,key.botId,result.session_id));
        return result.result;
      } finally {bridge?.close();}
    }
  };
}
