import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { nativeTools, runTurn } from './index.mjs';
import { managedTurn } from './managed.mjs';
import { createCustomProvider } from '@kodax-ai/kodax/llm';

test('嵌入式团队使用真实权限提示、单次命令审批及跨工作区文本写入授权', async t => {
  const root = await mkdtemp(join(tmpdir(), 'kbot-embedded-permission-'));
  const workspace = join(root, 'workspace');
  await mkdir(workspace);
  let request, headers, result, approved;
  const requests=[];
  const hidden=/\b(?:schedule|schedules|list_sessions|send_session_message|background_shells)\b|Delegation is unavailable/i;
  const provider = createServer(async (req,res) => {
    const bytes = [];
    for await (const chunk of req) bytes.push(chunk);
    const body = JSON.parse(Buffer.concat(bytes));
    requests.push(body);
    const message = body.messages.at(-1);
    const done = message.role === 'tool';
    if (done) result = message.content;
    else headers = body.messages.filter(m=>m.role==='system').map(m=>m.content).join('\n');
    const frame = (delta,finish_reason=null) => 'data: '+JSON.stringify({choices:[{delta,finish_reason,index:0}]})+'\n\n';
    res.writeHead(200,{'content-type':'text/event-stream'});
    const call = {index:0,id:'op',type:'function',function:{name:request.name,arguments:JSON.stringify(request.args)}};
    res.end(frame(done ? {content:'done'} : {tool_calls:[call]}) + frame({},done?'stop':'tool_calls')+'data: [DONE]\n\n');
  });
  provider.listen(0,'127.0.0.1');
  await once(provider,'listening');
  t.after(async()=>{
    provider.closeAllConnections();
    await new Promise(done=>provider.close(done));
    await rm(root,{recursive:true,force:true,maxRetries:5});
  });
  const connection = {id:'embedded-policy',protocol:'openai',baseUrl:'http://127.0.0.1:'+provider.address().port,
    model:'fixture',apiKey:'fixture-only'};
  const run = async (mode,name,args,allow,admissions=1) => {
    request={name,args}; approved=0;requests.length=0;
    await runTurn({bot:{id:'writer',name:'专员',mode},workspace,engineHome:join(root,'state'),connection,
      tools:nativeTools().map(tool=>({...tool,admit:async()=>{
        approved++;
        return allow?{completed(){},failed(){}}:null;
      }})),messages:[{role:'user',content:'检查授权样例'}],signal:AbortSignal.timeout(20000)});
    assert.equal(approved,admissions);
    for (const body of requests) {
      assert.doesNotMatch(JSON.stringify(body.messages.filter(m=>m.role==='system')),hidden);
      assert.doesNotMatch(JSON.stringify(body.tools),hidden);
    }
    assert.ok(headers.length);
    assert.doesNotMatch(headers,/Delegation is unavailable|AGENT COLLABORATION|REPO INTELLIGENCE TOOLS/);
    if(mode!=='full-access') assert.doesNotMatch(headers,/Current permission mode:\s*full-access/i);
    return result;
  };
  const file = join(root,'outside.txt');
  assert.match(await run('ask-on-write','write',{path:file,content:'blocked'},false), /拒绝/);
  await assert.rejects(readFile(file),{code:'ENOENT'});
  await run('ask-on-write','write',{path:file,content:'approved'},true);
  assert.equal(await readFile(file,'utf8'),'approved');
  await run('auto[llm]','edit',{path:file,old_string:'approved',new_string:'judged'},true);
  assert.equal(await readFile(file,'utf8'),'judged');
  for (const mode of ['ask-on-write','auto[llm]','full-access']) {
    const output=await run(mode,'bash',{command:'echo shell-approved'},true);
    assert.match(output,/Exit: 0\s+shell-approved/i);
  }
  assert.match(await run('full-access','bash',{command:'echo monitor-probe',monitor:true},true,0),/不支持跨回合监听/);
});

test('格式纠正只重放已核实的读动作，聚合工具的写动作不能随读动作获准', async t => {
  const root = await mkdtemp(join(tmpdir(), 'kbot-embedded-recovery-'));
  const requests=[], executions=[];
  const server=createServer(async(req,res)=>{
    const chunks=[];
    for await (const chunk of req) chunks.push(chunk);
    requests.push(JSON.parse(Buffer.concat(chunks)));
    const n=requests.length;
    const call=action=>({tool_calls:[{index:0,id:'op'+n,type:'function',
      function:{name:'bot_memory',arguments:JSON.stringify({action})}}]});
    const delta=n===1?call('list'):n===2?{content:'<｜｜DSML｜｜ calls>broken</｜｜DSML｜｜ calls>'}
      :n===3?call('save'):{content:'已根据原有记忆核实。'};
    const frame=(delta,finish_reason=null)=>'data: '+JSON.stringify({choices:[{delta,finish_reason,index:0}]})+'\n\n';
    res.writeHead(200,{'content-type':'text/event-stream'});
    res.end(frame(delta)+frame({},delta.tool_calls?'tool_calls':'stop')+'data: [DONE]\n\n');
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(async()=>{server.closeAllConnections();await new Promise(done=>server.close(done));
    await rm(root,{recursive:true,force:true,maxRetries:4});});
  const connection={model:'fixture',apiKey:'fixture-only'};
  const provider=createCustomProvider({name:'kbot-workbench-recovery-fixture',model:'fixture',protocol:'openai',
    baseUrl:'http://127.0.0.1:'+server.address().port,apiKeyEnv:'KBOT_FIXTURE'});
  const answer=await managedTurn({bot:{id:'fixture',name:'专员',mode:'ask-on-write'},connection,workspace:root,
    engineHome:root,signal:AbortSignal.timeout(20000),messages:[{role:'user',content:'核对本人的记忆'}],
    tools:[{name:'memory',description:'同事记忆',effect:'write',readonlyActions:['list'],
      inputSchema:{type:'object',properties:{action:{type:'string',enum:['list','save','delete']}},required:['action']},
      execute:async ({action})=>{executions.push(action);return '已核实的记忆';}}]},
    provider,'使用团队工具',e=>e.message,e=>e,()=>provider);
  assert.deepEqual(executions,['list']);
  assert.equal(requests.length,4);
  assert.deepEqual(requests[0].tools.find(t=>t.function.name==='bot_memory').function.parameters.properties.action.enum,['list','save','delete']);
  assert.deepEqual(requests[2].tools.find(t=>t.function.name==='bot_memory').function.parameters.properties.action.enum,['list']);
  assert.match(requests[2].messages.at(-1).content,/已核实的记忆/);
  assert.match(answer,/已根据原有记忆核实/);
});
