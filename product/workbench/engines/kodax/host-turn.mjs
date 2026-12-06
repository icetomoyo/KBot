import { createHash } from 'node:crypto';
import { containsToolEnvelope } from './reply-text.mjs';
import { mkdir,mkdtemp,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { enabledSkillName,mcpTools,openWorkbenchHost,waitForRun } from './host.mjs';
import { hostTools } from './host-tools.mjs';
import { observeQuestions } from './questions.mjs';
import { shellEnvironment } from './native-tools.mjs';
import { shellOutput } from './shell-output.mjs';
import {readItem,sessionUsage} from './host-runtime.mjs';
import { reportUsage } from './token-usage.mjs';

const profiles=new Map();
let transientRoot,transientUsers=0;
let closing=Promise.resolve();
export async function profile(root) {
  if (!profiles.has(root)) {
    const tools=hostTools();
    const opened=closing.then(()=>openWorkbenchHost(root,tools.activate)).then(host=>({...host,...tools}));
    profiles.set(root,opened);
    opened.catch(()=>{if(profiles.get(root)===opened)profiles.delete(root);});
  }
  return profiles.get(root);
}
export async function resetSession({root,sessionId}) {
  if (!sessionId) return;
  const host=await profile(root);
  try {
    const {runId}=await host.client.call('session.get',{sessionId});
    if (runId) {
      await host.command('run.stop',{runId});
      await waitForRun(host.client,runId);
    }
    await host.command('session.delete',{sessionId});
  } catch(error) { if(error.kodaxCode!=='not_found') throw error; }
}
export function closeHost(root) {
  const opened=profiles.get(root);
  if (!opened) return closing;
  profiles.delete(root);
  const ending=opened.then(host=>host.close());
  closing=ending.catch(()=>{});
  return ending;
}

function imageBytes(part) {
  if (Buffer.isBuffer(part?.bytes)) return part.bytes;
  if (ArrayBuffer.isView(part?.bytes)) return Buffer.from(part.bytes.buffer, part.bytes.byteOffset, part.bytes.byteLength);
  if (part?.bytes instanceof ArrayBuffer) return Buffer.from(part.bytes);
  if (typeof part?.base64 === 'string') return Buffer.from(part.base64, 'base64');
  if (typeof part?.data === 'string') return Buffer.from(part.data, 'base64');
  throw Error('图片附件缺少有效数据');
}

async function uploadImages(parts, { client, command, sessionId, signal }) {
  if (!parts.length) return [];
  const limits = client.handshake?.limits;
  const blobChunk = limits?.blobChunkBytes ?? 512 * 1024;
  const frameLimit = limits?.maxFrameBytes ? Math.floor((limits.maxFrameBytes - 4096) * 3 / 4) : blobChunk;
  const chunkSize = Math.max(1, Math.min(blobChunk, frameLimit));
  const attachments = [];
  for (const part of parts) {
    signal?.throwIfAborted();
    const bytes = imageBytes(part);
    const mediaType = typeof part.mediaType === 'string' && part.mediaType.trim() ? part.mediaType.trim() : 'image/png';
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const { blobId, received } = await command('blob.begin', {
      sessionId,
      mediaType,
      byteLength: bytes.length,
      sha256,
    });
    let offset = received;
    while (offset < bytes.length) {
      signal?.throwIfAborted();
      const end = Math.min(offset + chunkSize, bytes.length);
      const { received: next } = await command('blob.write', {
        sessionId,
        blobId,
        offset,
        data: bytes.subarray(offset, end).toString('base64'),
      });
      if (next <= offset) throw Error('图片分块上传未推进');
      offset = next;
    }
    await command('blob.commit', { sessionId, blobId });
    const name = typeof part.name === 'string' && part.name.trim() ? part.name.trim().slice(0, 256) : undefined;
    attachments.push({ blobId, ...(name && { name }) });
  }
  return attachments;
}

function inputFor(messages,resumed,guidedRetry,sessionId,carryImages=false) {
  // This Host session already has the original input, attachments and delivered guidance.
  if(resumed && guidedRetry?.session===sessionId)return {text:'请按上一轮原始请求和已送达的补充引导重新完成回复。',images:[]};
  const last=messages.at(-1).content;
  let text=typeof last==='string'?last:last.filter(part=>part.type==='text').map(part=>part.text).join('\n');
  // Group turns and conversations first opened after upgrading have no Host history.
  if (!resumed && messages.length>1) {
    const history=messages.slice(0,-1).map(({role,content})=>({role,content:typeof content==='string'
      ?content:content.filter(part=>part.type==='text').map(part=>part.text).join('\n')}));
    text='[工作台历史记录]\n'+JSON.stringify(history)+'\n\n'+text;
  }
  const attachmentContent=guidedRetry?.hasImages || (!resumed && carryImages)
    ? messages.findLast(m=>Array.isArray(m.content) && m.content.some(p=>p.type==='image'))?.content
    : last;
  const images=Array.isArray(attachmentContent)?attachmentContent.filter(part=>part.type==='image'):[];
  return {text,images};
}

async function execute(host,turn,instructions) {
  const {bot,connection,entries}=turn;
  const provider=turn.providerName;
  if (provider!==connection.hostProvider) {
    if (provider!==connection.provider) {
      await host.command('provider.custom.upsert',{provider:{
        name:provider,model:connection.model,protocol:connection.protocol,baseUrl:connection.baseUrl.replace(/\/+$/,''),
        ...(connection.apiKeyEnv && {apiKeyEnv:connection.apiKeyEnv}),
        imageInput:!!connection.imageInput,
        ...(connection.contextWindow && {contextWindow:connection.contextWindow}),
        ...(connection.maxOutputTokens && {maxOutputTokens:connection.maxOutputTokens}),
        ...(connection.reasoningPreset ? {reasoningPreset:connection.reasoningPreset} : {reasoning:connection.reasoning?{efforts:['off','low','medium','high'],default:'medium'}:'none'}),
      }});
    }
    if (connection.credentialSource!=='env') await host.command('provider.key.set',{provider,key:connection.apiKey});
  }
  const hasMcpTool=[...mcpTools].some(name=>entries.has(name));
  const mcpServers=hasMcpTool ? [...new Set((turn.allowedMcp || []).filter(Boolean))].sort() : [];
  const skills=entries.has('skill')
    ? [...new Set((turn.skills || []).map(enabledSkillName).filter(Boolean))].sort()
    : [];
  const policy={tools:[...entries.keys()],mcpServers,skills,skillExecution:{dynamicContext:false,hooks:false},
    interactions:'wait',prompt:{kodaxGuidance:'omit'},
    agentProfile:{id:bot.id,name:bot.name,surface:'kbot',version:'1',instructions}};
  return host.withTools(turn,host.command,leaseId=>host.withSession(turn,policy,async ({client,command,sessionId,resumed})=>{
    const patch={provider,model:connection.model,workMode:turn.side?'coding':'agent',
      ...(turn.sessionBinding && turn.compactionTriggerPercent!=null && {compactionTriggerPercent:turn.compactionTriggerPercent}),
      ...(turn.sessionBinding && turn.compactionTriggerTokens!=null && {compactionTriggerTokens:turn.compactionTriggerTokens}),
      autoModeClassifierModel:turn.classifierModel ?? null,permissionMode:
      bot.mode==='auto[llm]'?'auto':bot.mode==='full-access'?'full-access':'accept-edits',
      effort:!bot.effort || bot.effort==='default'?(connection.defaultEffort ?? (connection.reasoning?'medium':null)):bot.effort,
      shellExecution:{version:1,shell:{kind:process.platform==='win32'?'cmd':'bash',profile:'none'},environment:shellEnvironment()}};
    await command('session.settings.update',{sessionId,patch});
    turn.signal?.throwIfAborted();
    const prompt=turn.turnContext && {context:[{key:'kbot.turn',kind:'reference',text:turn.turnContext}]};
    const track = turn.onHostTurn && turn.sessionBinding;
    const boundary = track && (await host.lineageGet({sessionId,limit:1})).activeEntryId;
    const {text,images}=inputFor(turn.messages,resumed,turn.guidedRetry,sessionId,turn.carryImages);
    if(images.length)turn.hadImages=true;
    const attachments=await uploadImages(images,{client,command,sessionId,signal:turn.signal});
    const {input}=await command('input.submit',{sessionId,text,...(attachments.length && {attachments}),
      ...(prompt && {prompt}),...(leaseId && {leases:{hostTools:leaseId}})});
    const runId=input.runId;
    if (!runId) throw Error('Host 未启动本轮请求');
    const guidance=turn.bindSteer?.({
      session:sessionId,run:runId,
      submit:async(requestId,text,images=[])=>{
        const attachments=await uploadImages(images,{client,command,sessionId,signal:turn.signal});
        return (await client.call('input.submit',{sessionId,requestId,text,delivery:'steer',targetRunId:runId,
          ...(attachments.length && {attachments}),...(leaseId && {leases:{hostTools:leaseId}})})).input;
      },
      read:async(sessionId,inputId)=>(await client.call('input.get',{sessionId,inputId})).input,
    });
    const stop=()=>{void command('run.stop',{runId}).catch(()=>{});};
    turn.stop=stop;
    turn.signal?.addEventListener('abort',stop,{once:true});
    if (turn.signal?.aborted) stop();
    let observation;
    const questions=observeQuestions(turn,client,sessionId,runId);
    try {
      let plan='',outputLimit=false;
      const seen=new Map(),truncated=new Map();
      let lastAssistantId;
      const started=new Set();
      const render=view=>{
        questions?.sync(view.interactions);
        for (const item of view.items) {
          if (item.type==='user' && guidance) {
            for (const inputId of item.inputIds ?? []) guidance.delivered(inputId);
          }
          if (item.runId!==runId) continue;
          if (!outputLimit && item.notice?.code==='output_limit') {
            outputLimit=true;
            stop();
          }
          if(item.type==='assistant')lastAssistantId=item.id;
          if(item.textTotal>item.text.length){truncated.set(item.id,item);continue;}
          if (item.type==='assistant' || item.type==='thinking') {
            const previous=seen.get(item.id) ?? '';
            if (item.text===previous) continue;
            seen.set(item.id,item.text);
            if (item.type==='thinking') turn.onEvent?.({type:'thinking'});
            else if (item.text.startsWith(previous)) {
              turn.inTools=false;
              turn.output.push(item.text.slice(previous.length));
            }
          } else if (item.type==='tool' && !started.has(item.id)) {
            started.add(item.id);
            if (!turn.inTools) {
              turn.output.finish();
              turn.onEvent?.({type:'tool_preamble',text:turn.segment});
              turn.segment='';
              turn.resetOutput();
              turn.inTools=true;
            }
          }
        }
        const todos=view.activity?.todos;
        if (todos && JSON.stringify(todos)!==plan) {
          plan=JSON.stringify(todos);
          turn.onEvent?.({type:'plan_update',items:todos});
        }
        const budget=view.contextBudget ?? view.activity?.contextBudget;
        const used=view.activity?.context?.tokenCount,limit=budget?.contextWindow;
        if (used>0 && limit>0) turn.onEvent?.({type:'context_snapshot',used,limit,ratio:used/limit});
      };
      turn.syncView=async()=>{(await client.observeSession(sessionId,{onView:render})).close();};
      observation=await client.observeSession(sessionId,{onView:render});
      const {outcome}=await waitForRun(client,runId);
      await turn.syncView();
      let recorded=false;
      try{recorded=await sessionUsage(client,sessionId,runId,turn.onEvent,{...connection,hostProvider:provider});}
      catch{turn.onEvent?.({type:'stats_unavailable'});}
      if(!recorded)reportUsage(outcome?.usage,turn.onEvent);
      if (outputLimit) throw Error('模型达到输出上限，回复未完成');
      turn.signal?.throwIfAborted();
      if (turn.finishWithoutReply?.()) return '';
      if (outcome?.status!=='completed' || outcome.limitReached)
        throw Error(turn.redact(outcome?.failure?.safeMessage || outcome?.message || 'Host 回合未完成'));
      let finalText=outcome.finalText ?? '';
      if(lastAssistantId && (outcome.finalTextTruncated || truncated.has(lastAssistantId))){
        finalText=await readItem(client,sessionId,lastAssistantId);
        const previous=seen.get(lastAssistantId) || '';
        if(finalText.startsWith(previous))turn.output.push(finalText.slice(previous.length));
      }
      turn.output.finish();
      if(track) {
        const {activeEntryId:head}=await host.lineageGet({sessionId,limit:1});
        turn.onHostTurn({sessionId,boundary,head});
      }
      return turn.redact(finalText);
    } finally {
      observation?.close();
      await questions?.close();
      turn.signal?.removeEventListener('abort',stop);
      await guidance?.close();
    }
  }));
}

export async function runHostTurn(input,providerName,instructions,toolFailure) {
  const transient=!input.workbenchRoot;
  if (transient) {
    transientUsers++;
    transientRoot ??= mkdtemp(join(tmpdir(),'kbot-host-turn-'));
  }
  const root=input.workbenchRoot ?? await transientRoot;
  let spill;
  try {
    const host=await profile(root);
    const privateDir=join(root,'kodax-host','run-output');
    await mkdir(privateDir,{recursive:true});
    spill=await mkdtemp(join(privateDir,'run-'));
    const tools=(input.tools||[]).map(t=>t.name==='memory'?{...t,name:'bot_memory'}:t);
    const turn={...input,workspace:input.workspace || root,tools,entries:new Map(tools.map(t=>[t.name,t])),receipts:new Map(),
      assertHostPath:input.assertHostPath ?? input.assertPath,
      readSkill:name=>host.client.call('skill.get',{name,projectRoot:input.workspace || root}),
      providerName,toolFailure,redact:input.redact || (text=>String(text).replaceAll(input.connection.apiKey,'[已隐藏]'))};
    turn.logs=shellOutput(spill,turn.redact,input.signal);
    let result=await execute(host,turn,instructions);
    if (!containsToolEnvelope(result) && !turn.output.malformed) return result;
    const formatError=()=>Object.assign(Error('模型返回的工具调用格式有误，本轮未形成答复。'),{code:'E_TOOL_FORMAT'});
    if (turn.replayUnsafe || (turn.attemptedTool && !turn.recovery)) throw formatError();
    const retryTools=turn.attemptedTool ? tools.flatMap(tool=>{
      if(tool.effect==='read')return [tool];
      if(!tool.readonlyActions?.length)return [];
      const schema=tool.inputSchema,action=schema.properties.action;
      if(!action)return [];
      return [{...tool,effect:'read',allowedActions:tool.readonlyActions,inputSchema:{...schema,
        properties:{...schema.properties,action:{...action,enum:tool.readonlyActions}}}}];
    }) : tools;
    const correction='上一次将工具调用写成了正文。请使用结构化工具调用，已有足够依据时直接回答。';
    const retry={...turn,guidedRetry:undefined,carryImages:Boolean(turn.hadImages),entries:new Map(retryTools.map(t=>[t.name,t])),tools:retryTools,receipts:new Map(),
      messages:[...turn.messages,{role:'user',content:correction+(turn.readEvidence?.length?'\n本轮已取得的只读回执：'+JSON.stringify(turn.readEvidence):'')}],
      connection:turn.recovery?.connection ?? turn.connection,providerName:turn.recovery?.name ?? turn.providerName};
    result=await execute(host,retry,instructions);
    if (containsToolEnvelope(result) || retry.output.malformed) throw formatError();
    return result;
  } finally {
    if (spill) await rm(spill,{recursive:true,force:true,maxRetries:5});
    if (transient && --transientUsers===0) {
      transientRoot=undefined;
      await closeHost(root);
      await rm(root,{recursive:true,force:true,maxRetries:5});
    }
  }
}
