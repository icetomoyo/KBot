import {realpath} from 'node:fs/promises';
import {checkCapabilities} from './host.mjs';
import { replyText } from './reply-text.mjs';
// The Host snapshots extension registrations at the start of each Run. Keep the
// short registration window exclusive; tool execution and model calls can overlap.
export function hostTools() {
  let api, turns, nextRegistration=Promise.resolve();
  function activate(extension,contexts) {
    api=extension;
    turns=contexts;
    api.hook('tool:before',async call=>{
      const turn=turns.get(call.sessionId);
      if (!turn?.entries) return;
      const tool=turn.entries.get(call.name);
      if (!tool) return false;
      turn.registered();
      // The Host supplies the authoritative goal context to its own builtin handlers.
      if(call.name==='get_goal' || call.name==='update_goal')return;
      await turn.syncView?.();
      const input=call.input;
      if(call.name==='skill'){
        const name=input.skill ?? input.name;
        const entry=turn.skills?.find(s=>typeof s==='object' && s && s.name===name && !s.disabled && !s.disableModelInvocation);
        if(entry?.entryPath && turn.assertHostPath) turn.assertHostPath(entry.entryPath,false);
        if(entry?.path && turn.readSkill){
          const {skill}=await turn.readSkill(name);
          const resolved=skill?.path && await realpath(skill.path).catch(()=>null);
          const expected=await realpath(entry.path).catch(()=>null);
          if(!resolved || !expected || resolved!==expected)return '技能目录已改变，请刷新后重试。';
        }
      }
      if(tool.allowedActions && !tool.allowedActions.includes(input.action))return '本次恢复只可查询。';
      if (['todo_create','todo_update'].includes(call.name) && (input.evaluator || input.items?.some(item=>item.evaluator)))
        return '请通过命令工具执行检查。';
      turn.attemptedTool=true;
      if (tool.effect!=='read' && !tool.readonlyActions?.includes(input.action)) turn.replayUnsafe=true;
      let ask;
      try {
        const receipt=tool.admit
          ? await tool.admit(input,undefined,false,{ask:(label,detail,step)=>{ask={label,detail,step};}})
          : {perform:()=>tool.execute(input)};
        if (!receipt) return '用户或授权策略拒绝了此动作。';
        turn.receipts.set(call.toolId,{receipt,ask,targetPath:call.targetPath});
      } catch (error) {
        turn.signal?.throwIfAborted();
        return turn.redact(turn.toolFailure(error,tool.name));
      }
      if (ask) return {decision:'ask',reason:ask.label};
    });
  }
  function registration(tool) {
    const builtin=tool.native && api.getBuiltinTool(tool.name);
    if (tool.native && !builtin) throw Error('Host 未提供工具 '+tool.name);
    const definition=builtin || {
      name:tool.name,description:tool.description,input_schema:tool.inputSchema,
      sideEffect:tool.effect==='external'?'mutates-network':
        ['read','internal'].includes(tool.effect)?'readonly':'mutates-state',
    };
    return api.registerTool({...definition,handler:async(input,ctx)=>{
      const turn=turns.get(ctx.sessionId);
      const admission=turn?.receipts.get(ctx.toolCallId);
      if (!admission || turn.signal?.aborted) return '[Error] 本轮未获授权。';
      turn.receipts.delete(ctx.toolCallId);
      const {receipt,ask,targetPath}=admission;
      const denied=checkCapabilities(turn,tool.name,input);
      if (denied) {receipt.failed?.(Error(denied),denied);return '[Error] '+denied;}
      if (ask) ask.step.approved=true;
      try {
        if (!builtin) {
          const raw=await receipt.perform();
          if (turn.finishWithoutReply?.()) turn.stop();
          const text=typeof raw==='string'?raw:JSON.stringify(raw);
          if (turn.recovery && (tool.effect==='read' || tool.readonlyActions?.includes(input.action))) {
            turn.readEvidence ??= [];
            turn.readEvidence.push({tool:tool.name,result:turn.redact(text).slice(0,4000)});
            if (turn.readEvidence.length>3) turn.readEvidence.shift();
          }
          return tool.name==='mcp_call'?await turn.logs.mcpResult(text):turn.redact(text);
        }
        const restoredPath=tool.name==='undo' ? targetPath : undefined;
        if (restoredPath) turn.assertHostPath(restoredPath,true);
        let manifest;
        const context={...ctx,reportToolProgress:undefined,recordToolResultArtifact:undefined};
        if (tool.name==='bash') context.recordToolResultArtifact=(id,path)=>{if(id===ctx.toolCallId)manifest=path;};
        const rawResult=await builtin.handler(input,context);
        const isStructured=rawResult && typeof rawResult==='object' && !Array.isArray(rawResult) && typeof rawResult.content==='string';
        const result=isStructured ? rawResult.content : rawResult;
        if (tool.name==='bash') {
          const outputPath=manifest ?? rawResult?.metadata?.outputPath;
          const log=await turn.logs.describe({input},{content:result,isError:rawResult?.isError,metadata:{outputPath,truncated:!!outputPath}});
          if (log.failed) receipt.failed?.(Error('命令未完成'),log.detail);
          else receipt.completed?.(log.content,undefined,undefined,log.detail);
          return log.content;
        }
        const text=turn.redact(typeof result==='string'?result:JSON.stringify(result));
        if (/^\[(?:Tool )?Error\]/i.test(text)) receipt.failed?.(Error('工具未完成'));
        else {
          const source=tool.name==='web_fetch' && /^Summary: Fetched (https?:\/\/\S+) \(2\d\d\)\.$/m.exec(text)?.[1];
          receipt.completed?.(text,restoredPath,source);
        }
        return tool.name==='mcp_call' ? turn.logs.mcpResult(text) : text;
      } catch(error) {
        if (builtin) receipt.failed?.(error);
        return '[Error] '+turn.redact(turn.toolFailure(error,tool.name));
      }
    }});
  }
  async function withTools(turn,run) {
    turn.segment='';
    turn.resetOutput=()=>{turn.output=replyText(text=>{
      turn.segment+=text;
      turn.onEvent?.({type:'text_delta',text});
    });};
    turn.resetOutput();
    const previous=nextRegistration;
    const gate=Promise.withResolvers();
    nextRegistration=gate.promise;
    await previous;
    const disposers=[];
    turn.registered=()=>gate.resolve();
    try {
      turn.signal?.throwIfAborted();
      for (const tool of turn.entries.values()) {
        if(tool.name!=='get_goal' && tool.name!=='update_goal')disposers.push(registration(tool));
      }
      return await run();
    } finally {
      for (const dispose of disposers.reverse()) dispose();
      gate.resolve();
    }
  }
  return {activate,withTools};
}
