import { createHash,randomUUID } from 'node:crypto';
import { statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseMcpCapabilityId } from '@kodax-ai/kodax/coding';
import { createKodaXHost } from '@kodax-ai/kodax/runtime';
import pkg from '../../package.json' with { type: 'json' };

const writes = new Set(['write','edit','multi_edit','insert_after_anchor','undo']);
export const mcpTools = new Set(['mcp_search','mcp_describe','mcp_call','mcp_read_resource','mcp_get_prompt']);
export function enabledSkillName(skill) {
  if (typeof skill === 'string') return skill || null;
  return skill && !skill.disabled && !skill.disableModelInvocation ? (skill.name || null) : null;
}
export function checkCapabilities(turn,name,input) {
  if (name==='skill' || name==='run_skill_script') {
    const skillName=input?.skill ?? input?.name;
    if (turn.currentCapabilities && !turn.currentCapabilities('skill').includes(skillName)) return '该技能已停用。';
    if (turn.skills && !turn.skills.some(s=>enabledSkillName(s)===skillName))
      return '本轮未启用该技能。';
  }
  if (mcpTools.has(name) && turn.allowedMcp) {
    const now=turn.currentCapabilities?.('mcp') ?? turn.allowedMcp;
    const allowed=turn.allowedMcp.filter(n=>now.includes(n));
    const denied='本轮未启用该 MCP 服务。可用服务：'+allowed.join('、');
    if (!allowed.length) return denied;
    if (input?.server!==undefined && !allowed.includes(input.server)) return denied;
    if (name==='mcp_search') {
      if (allowed.length<turn.allowedMcp.length && (!allowed.includes(input?.server) || input?.cursor)) return denied;
    } else {
      if (input?.ids!==undefined && !Array.isArray(input.ids)) return denied;
      for (const id of [...(input?.id!==undefined ? [input.id] : []),...(input?.ids || [])]) {
        if (typeof id!=='string') return denied;
        let parsed;
        try { parsed=parseMcpCapabilityId(id); } catch { return denied; }
        if (!allowed.includes(parsed.serverId)) return denied;
      }
    }
  }
}
function checkTool(turn, {name,input,targetPath}) {
  if (!turn || turn.signal?.aborted) return '回合已结束。';
  if (!turn.tools.some(tool => tool.name===name)) return '本轮未开放该工具。';
  const denied=checkCapabilities(turn,name,input);
  if(denied)return denied;
  if (name==='bash' && (input.monitor || input.run_in_background)) return '工作台不支持跨回合监听，请在当前回合执行命令。';
  if (typeof input.path==='string' && turn.logs?.inDirectory(input.path)) {
    if (['read','grep'].includes(name) && turn.logs.allows(input.path)) return;
    return '本轮工具日志只允许按原路径只读访问。';
  }
  if (writes.has(name) || ['read','grep','glob'].includes(name)) {
    if (!turn.assertHostPath) return '本轮没有可用的文件访问范围。';
    const path=name==='undo' ? (targetPath ?? '.') : (input.path ?? '.');
    try { turn.assertHostPath(path,writes.has(name),name==='grep' || name==='glob'); }
    catch (error) { return turn.toolFailure?.(error,name,null) || '文件路径超出本轮可读或可写范围。'; }
  }
}

function checkPathRead(turn, { path, kind }) {
  if (!turn || turn.signal?.aborted) return '回合已结束。';
  if (typeof path !== 'string' || !path) return '文件路径无效。';
  if (turn.logs?.inDirectory(path)) {
    if (kind === 'file' && turn.logs.allows(path)) return;
    return '本轮工具日志只允许按原路径只读访问。';
  }
  if (!turn.assertHostPath) return '本轮没有可用的文件访问范围。';
  try {
    const recursive = kind === 'directory' || !!statSync(path, { throwIfNoEntry: false })?.isDirectory();
    turn.assertHostPath(path, false, recursive);
  } catch (error) {
    return turn.toolFailure?.(error, 'read', null) || '文件路径超出本轮可读或可写范围。';
  }
}

/** One owner connection and one private Host home for this workbench profile. */
export async function openWorkbenchHost(root, activate) {
  const turns = new Map();
  const busy = new Set();
  let onToolCall;
  const host = await createKodaXHost({
    home: join(resolve(root),'kodax-host'),
    extensions: [api => {
      api.hook('path:read', call => checkPathRead(turns.get(call.sessionId), call));
      api.hook('goal:before-continue',({sessionId})=>{
        const hold=turns.get(sessionId)?.goalHold;
        if(!hold || hold().length)return false;
      });
      api.hook('tool:before',call => {
        const turn=turns.get(call.sessionId),denied=checkTool(turn,call);
        if(denied)return denied;
        if(call.name==='update_goal' && call.input?.status==='complete'){
          const waiting=turn.goalHold?.();
          if(waiting?.length)return '尚有团队工作未验收：'+waiting.join('、');
          return turn.goalCompletionBlock?.();
        }
      });
      onToolCall = activate?.(api, turns);
    }],
    permissionTimeoutMs: 0,
    userInputTimeoutMs: 0,
  });
  let client;
  try {
    client = await host.connect({client:{name:'kbot-workbench',version:pkg.version,instanceId:createHash('sha256').update(resolve(root)).digest('hex')}});
    if (typeof onToolCall === 'function') client.answerToolCalls(onToolCall);
  } catch (error) {
    await host.close();
    throw error;
  }
  const call=async(method,params)=>{
    try{return await client.call(method,params);}
    catch(error){
      if(error.kodaxCode==='internal' && error.incidentId)throw Object.assign(Error(error.message+'（事件编号 '+error.incidentId+'）',{cause:error}),{kodaxCode:error.kodaxCode,incidentId:error.incidentId});
      throw error;
    }
  };
  const command=(method,params)=>call(method,{...params,requestId:randomUUID()});

  async function useSession(turn, policy, run) {
    const binding = turn.sessionBinding;
    let sessionId = binding?.get();
    if (sessionId) {
      try {
        await command('session.policy.update',{sessionId,policy});
      } catch (error) {
        if (error.kodaxCode !== 'not_found') throw error;
        binding.forget(sessionId);
        sessionId = undefined;
      }
    }
    const resumed = Boolean(sessionId);
    if (!resumed) {
      const {session} = await command('session.create',{
        title:turn.bot.name,projectRoot:turn.workspace,policy,...(!binding && {temporary:true}),
      });
      sessionId = session.id;
      try { binding?.save(sessionId); }
      catch (error) {
        await command('session.delete',{sessionId});
        throw error;
      }
    }
    turns.set(sessionId,turn);
    let observation;
    const questions = new Map();
    const answers = new Set();
    const failure = Promise.withResolvers();
    let interrupted = false;
    try {
      if (turn.requestPermission) {
        observation=await client.observeSession(sessionId,{onView(view) {
          const open = new Set(view.interactions.map(item=>item.id));
          for (const [id,controller] of questions) {
            if (!open.has(id)) controller.abort();
          }
          for (const item of view.interactions) {
            if (item.kind!=='permission' || questions.has(item.id)) continue;
            const controller=new AbortController();
            questions.set(item.id,controller);
            const signal=turn.signal ? AbortSignal.any([turn.signal,controller.signal]) : controller.signal;
            const callId=item.request.toolCallId;
            const admission=callId ? turn.receipts?.get(callId) : undefined;
            const answer=Promise.resolve().then(()=>turn.requestPermission(item,signal,admission?.ask))
              .then(decision=>{
                if (signal.aborted) return;
                if (decision?.type==='reject') {
                  if (callId) turn.receipts?.delete(callId);
                  if (admission?.ask) admission.ask.step.approved=false;
                  return command('interaction.respond',{interactionId:item.id,response:{kind:'permission',decision}});
                }
                const denied=admission && checkCapabilities(turn,item.request.toolName,admission.input);
                if (denied) {
                  if (callId) turn.receipts?.delete(callId);
                  admission.receipt?.failed?.(Error(denied),denied);
                  return command('interaction.respond',{interactionId:item.id,response:{kind:'permission',decision:{type:'reject',reason:denied}}});
                }
                if (admission) {
                  admission.pendingAsk=false;
                  if (admission.ask) admission.ask.step.approved=true;
                }
                return command('interaction.respond',{interactionId:item.id,response:{kind:'permission',decision}});
              }).catch(error=>{if (!signal.aborted) failure.reject(error);});
            answers.add(answer);
            answer.finally(()=>answers.delete(answer));
          }
        }});
      }
      return await Promise.race([failure.promise,run({client,command,sessionId,resumed})]);
    } catch (error) {
      interrupted = true;
      try {
        const {runId}=await client.call('session.get',{sessionId});
        if (runId) {
          await command('run.stop',{runId});
          await waitForRun(client,runId);
        }
      } catch (cleanup) {
        if (cleanup.kodaxCode!=='not_found') throw new AggregateError([error,cleanup],error.message,{cause:error});
      }
      throw error;
    } finally {
      observation?.close();
      for (const controller of questions.values()) controller.abort();
      await Promise.allSettled(answers);
      turns.delete(sessionId);
      if (!binding) {
        try { await command('session.delete',{sessionId}); }
        catch (error) { if (!interrupted && error.kodaxCode!=='not_found') throw error; }
      }
    }
  }
  async function withSession(turn, policy, run) {
    if (!turn.sessionBinding) return useSession(turn,policy,run);
    const id=turn.side ? turn.sessionBinding.get() : turn.bot.id;
    if (busy.has(id)) throw Error('这位同事的私聊已有回合正在运行');
    busy.add(id);
    try { return await useSession(turn,policy,run); }
    finally { busy.delete(id); }
  }
  return {client,call,command,withSession,
    resolveTurn:params=>call('history.resolveTurn',params),lineageGet:params=>call('session.lineage.get',params),
    historyRead:params=>call('history.read',params),
    forkSession:params=>command('session.fork',params),rewindSession:params=>command('session.rewind',params),
    selectBranch:params=>command('session.branch.select',params),openSideChat:params=>command('session.side.open',params),
    goalCharge:params=>command('session.goal.charge',params),goalGet:params=>call('session.goal.get',params),goalCreate:params=>command('session.goal.create',params),
    goalPause:params=>command('session.goal.pause',params),goalResume:params=>command('session.goal.resume',params),goalClear:params=>command('session.goal.clear',params),
    close:async() => {client.close(); await host.close();}};
}

export async function waitForRun(client,runId) {
  for (;;) {
    try { return (await client.call('run.wait',{runId,timeoutMs:60000})).run; }
    catch (error) { if (error.kodaxCode!=='timeout') throw error; }
  }
}
