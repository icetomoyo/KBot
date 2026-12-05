import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdtemp,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import test from 'node:test';
import {workbench} from '../core/workbench.mjs';
import * as engine from '../engines/kodax/index.mjs';

test('供应商实际收到主私聊九个领域工具，派单与职责只携带本场景的动作',async t=>{
  const root=await mkdtemp(join(tmpdir(),'kbot-team-wire-'));
  const requests=[];
  let peer;
  const server=createServer(async(req,res)=>{
    const chunks=[];
    for await(const chunk of req) chunks.push(chunk);
    const body=JSON.parse(Buffer.concat(chunks));
    requests.push(body);
    const assign=requests.length===1;
    const delta=assign ? {tool_calls:[{index:0,id:'assignment',type:'function',
      function:{name:'manage_task',arguments:JSON.stringify({action:'assign',botId:peer,goal:'后台核验'})}}]} : {content:'已核验'};
    const frame=(delta,finish_reason=null)=>'data: '+JSON.stringify({choices:[{index:0,delta,finish_reason}]})+'\n\n';
    res.writeHead(200,{'content-type':'text/event-stream'});
    res.end(frame(delta)+frame({},assign?'tool_calls':'stop')+'data: [DONE]\n\n');
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const app=workbench({root,engine});
  t.after(async()=>{await app.close();server.closeAllConnections();await new Promise(r=>server.close(r));
    await rm(root,{recursive:true,force:true,maxRetries:5});});
  const connection=app.saveConnection({name:'loop',model:'fixture',protocol:'openai',apiKey:'test-only',
    baseUrl:'http://127.0.0.1:'+server.address().port});
  app.saveBot({id:'kbot',name:'KBot',mode:'full-access',connection});
  peer=app.saveBot({name:'核验员',mode:'ask-on-write',connection});
  await app.run({chat:'kbot',text:'派给核验员'});
  for(let n=0;n<200 && !app.snapshot(peer).messages.some(m=>m.author===peer);n++) await delay(25);
  assert.ok(app.snapshot(peer).messages.some(m=>m.author===peer),'后台同事已完成派单');
  const duty=await app.createDuty({bot:peer,chat:peer,kind:'timer',seconds:3600,goal:'检查状态'});
  await app.runDuty(duty);
  const native=new Set(engine.nativeTools({directUser:true}).map(t=>t.name));
  const offersQuestions=request=>request.tools.some(tool=>tool.function.name==='ask_user_question');
  assert.ok(offersQuestions(requests[0]));
  const custom=request=>request.tools.filter(tool=>!native.has(tool.function.name));
  const main=custom(requests[0]);
  assert.deepEqual(main.map(tool=>tool.function.name).sort(),
    ['team_roster','manage_bot','manage_group','group_post','manage_duty','delegate_to_bot','manage_task','inspect_work','bot_memory'].sort());
  const tool=name=>main.find(t=>t.function.name===name).function;
  const hints=name=>tool(name).parameters.properties;
  // Preserve the original empty-profile budget; account for the new rule schema separately.
  const bytes=Buffer.byteLength(JSON.stringify(main));
  const dutyFields=hints('manage_duty');
  const ruleBytes=['triggers','times','weekdays','at','window'].reduce((sum,key)=>
    sum+Buffer.byteLength(JSON.stringify({[key]:dutyFields[key]}))-1,0);
  assert.ok(bytes-ruleBytes<=8980*0.65,'原工具报文 '+(bytes-ruleBytes)+' 字节');
  assert.ok(ruleBytes<=1500,'多规则字段 '+ruleBytes+' 字节');
  const rule=dutyFields.triggers.items.properties;
  assert.deepEqual(rule.kind.enum.toSorted(),['once','schedule','timer','watch']);
  assert.match(rule.at.description,/epoch ms/);
  assert.match(rule.times.description,/HH:MM/);
  assert.deepEqual(rule.window.required,['start','end']);
  assert.match(hints('manage_duty').time.description,/\(create\/update\).*HH:MM/);
  assert.match(hints('manage_duty').weekday.description,/0=周日/);
  assert.match(hints('manage_duty').separate.description,/\(create\)/);
  assert.match(hints('manage_duty').choice.description,/decide_suggestion/);
  assert.match(hints('manage_group').includeSelf.description,/\(create\).*true/);
  assert.match(hints('manage_task').files.description,/\(assign\).*只读/);
  assert.match(hints('manage_task').summarize.description,/\(assign\).*汇总/);
  assert.match(tool('manage_task').description,/cancel.*taskId\/chatId\/botId/);
  assert.equal(tool('group_post').parameters.properties.summarize.type,'boolean');
  assert.match(tool('group_post').description,/notifyMembers.*只读.*manage_task/);
  assert.match(JSON.stringify(requests[0].messages[0]),/notifyMembers.*只读评审或讨论/);
  for(const [marker,names] of [['的后台派单',['inspect_work','bot_memory','request_assignment_input']],['执行长期职责',['inspect_work','bot_memory','duty_mark_quiet','duty_submit_suggestion']]]) {
    const request=requests.find(r=>String(r.messages.at(-1)?.content).includes(marker));
    assert.ok(request,marker);
    assert.equal(offersQuestions(request),false);
    const fields=custom(request).map(t=>t.function);
    assert.deepEqual(fields.map(f=>f.name).sort(),names.sort());
    assert.deepEqual(fields.find(f=>f.name==='inspect_work').parameters.properties.scope.enum,['self']);
    assert.deepEqual(fields.find(f=>f.name==='bot_memory').parameters.properties.action.enum,['list']);
    t.diagnostic(marker+' '+fields.length+' 项，'+Buffer.byteLength(JSON.stringify(custom(request)))+' 字节');
  }
  t.diagnostic('主 Bot '+main.length+' 项，'+Buffer.byteLength(JSON.stringify(main))+' 字节');
  await app.run({chat:peer,text:'核对我可以管理的群'});
  assert.ok(offersQuestions(requests.at(-1)));
  const specialist=custom(requests.at(-1)).map(t=>t.function);
  assert.deepEqual(specialist.find(t=>t.name==='manage_group').parameters.properties.action.enum,
    ['list','read_recent','create','update']);
  assert.deepEqual(specialist.find(t=>t.name==='manage_group').parameters.properties.scope.enum,['joined']);
  assert.equal(specialist.find(t=>t.name==='group_post').parameters.properties.files.items.type,'string');
});
