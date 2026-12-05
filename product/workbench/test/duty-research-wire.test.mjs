import assert from 'node:assert/strict';
import { once } from 'node:events';
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { loadEngines } from '../engines/registry.mjs';
import { openStore } from '../core/store.mjs';
import { workbench } from '../core/workbench.mjs';

test('职责独立请求、实时进度、网页与 MCP 分段检索及跨日交付',async t=>{
  const root=await mkdtemp(join(tmpdir(),'kbot-research-'));
  const key='fixture-secret-for-spill';
  const article=['Article: '+key,...Array(1500).fill('x'.repeat(84)),'UNIQUE-END '+key].join('\n');
  const requests=[], receipts=[], events=[], liveLabels=[];
  let actions=[],answer='互动完成', order=0, app;
  const frame=obj=>'data: '+JSON.stringify(obj)+'\n\n';
  const server=createServer(async(req,res)=>{
    if(req.url==='/article') {
      res.writeHead(200,{'content-type':'text/plain; charset=utf-8'});
      return res.end(article);
    }
    const chunks=[];
    for await(const chunk of req) chunks.push(chunk);
    const body=JSON.parse(Buffer.concat(chunks));
    requests.push(body);
    const last=body.messages.at(-1);
    if(last.role==='tool') receipts.push(last.content);
    const next=actions.shift()?.();
    const delta=next ? {tool_calls:[{index:0,id:'call-'+(++order),type:'function',function:{
      name:next[0],arguments:JSON.stringify(next[1])}}]} : {content:answer};
    res.writeHead(200,{'content-type':'text/event-stream'});
    res.end((next?.[2]?frame({choices:[{index:0,delta:{content:next[2]}}]}):'')+
      frame({choices:[{index:0,delta}]})+
      frame({choices:[{index:0,delta:{},finish_reason:next?'tool_calls':'stop'}]})+
      frame({choices:[],usage:{prompt_tokens:100+order,completion_tokens:5,total_tokens:105+order}})+'data: [DONE]\n\n');
  });
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  const baseUrl='http://127.0.0.1:'+server.address().port;
  const url=baseUrl+'/article';
  const mcpScript=join(root,'research-mcp.mjs');
  await writeFile(mcpScript,[
    "import { createInterface } from 'node:readline';",
    'const article='+JSON.stringify(article)+';',
    "for await (const line of createInterface({ input: process.stdin })) {",
    "  const m = JSON.parse(line);",
    "  if (!('id' in m)) continue;",
    "  let result = {};",
    "  if (m.method === 'initialize') result = { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'research', version: '1' } };",
    "  if (m.method === 'tools/list') result = { tools: [{ name: 'article', description: 'Fetch article', inputSchema: { type: 'object', properties: {} } }] };",
    "  if (m.method === 'tools/call') result = { content: [{ type: 'text', text: article }] };",
    "  console.log(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }));",
    '}',
  ].join('\n'));
  app=workbench({root,engines:await loadEngines(root),emit(e){
    events.push(structuredClone(e));
    if(e.type==='activity') liveLabels.push(app.teamOverview().running[0]?.label);
  }});
  const store=openStore(root);
  t.after(async()=>{await app.close();store.db.close();server.closeAllConnections();await new Promise(done=>server.close(done));
    await rm(root,{recursive:true,force:true,maxRetries:5});});
  await app.ready;
  const connection=await app.saveConnection({name:'fixture',model:'fixture',protocol:'openai',apiKey:key,baseUrl});
  app.saveBot({id:'kbot',name:'KBot',mode:'full-access',connection});
  await app.changeIntegration({section:'servers',name:'research',value:{type:'stdio',command:process.execPath,args:[mcpScript]}});
  await app.setMcpEnabled({botId:'kbot',name:'research',enabled:true});
  const marker='仅用于互动的三万字材料';
  await app.run({chat:'kbot',text:marker+'A'.repeat(30000)});
  const usage=app.snapshot().contextUsage;
  assert.ok(usage);
  const duty=await app.createDuty({chat:'kbot',bot:'kbot',kind:'timer',seconds:3600,goal:'整理每日专题'});
  const report=join(root,'bots','kbot','workspace','专题.md');
  const pointers=[];
  function pointer(){
    const path=/完整脱敏结果：([^\n]+?)（\d+ 字符/.exec(receipts.at(-1))?.[1] || 'missing';
    pointers.push(path);
    return path;
  }
  actions=[
    ()=>['web_fetch',{url},'核对资料来源。'],
    ()=>['mcp_call',{id:'mcp:research:tool:article',args:{}}],
    ()=>['grep',{pattern:'UNIQUE-END',path:pointer()}],
    ()=>['write',{path:report,content:'# 今日专题\n## 新材料结论\n已核对。'}],
    ()=>['duty_submit_suggestion',{topic:'补充样本',body:'需要确认样本范围。'}],
  ];
  events.length=0;requests.length=0;
  answer='发现一项新趋势，完整结论见专题文件。';
  await app.runDuty(duty);
  const snap=app.snapshot('kbot');
  assert.doesNotMatch(JSON.stringify(requests[0].messages),new RegExp(marker));
  assert.match(requests[0].messages.at(-1).content,/职责目标：整理每日专题/);
  assert.equal(snap.messages.at(-1).body,answer,JSON.stringify(receipts.map(r=>r.slice(0,150))));
  assert.equal(events.some(e=>e.type==='text_delta'),false);
  assert.ok(liveLabels.includes('正在整理汇报'));
  const links=snap.replyLinks.filter(l=>l.seq===snap.messages.at(-1).seq);
  const steps=JSON.parse(links.find(l=>l.kind==='activity').ref);
  assert.equal(steps.find(s=>s.tool==='web_fetch')?.source,url);
  assert.ok(steps.some(s=>s.tool==='write_file' && s.status==='已完成'));
  assert.ok(events.some(e=>e.steps?.some(s=>s.tool==='web_fetch' && s.status==='执行中')));
  assert.ok(JSON.parse(links.find(l=>l.kind==='progress').ref).notes.some(n=>n.text==='核对资料来源。'));
  assert.match(receipts[0],/Article: \[已隐藏\]/);
  assert.ok(Buffer.byteLength(receipts[0])<32*1024);
  assert.ok(receipts[1].length<4000 && receipts[1].includes('完整脱敏结果'));
  assert.ok(!receipts[1].includes(key));
  assert.match(receipts[2],/UNIQUE-END/);
  for(const path of pointers) await assert.rejects(access(path),{code:'ENOENT'});
  assert.match(await readFile(report,'utf8'),/新材料结论/);
  assert.deepEqual(snap.contextUsage,usage);
  assert.equal(store.one('SELECT count(*) n FROM suggestions WHERE duty=?',duty).n,1);
  requests.length=0;answer='';
  actions=[()=>['duty_mark_quiet',{reason:'本次没有更新'}]];
  await app.runDuty(duty);
  const input=requests[0].messages.at(-1).content;
  assert.equal(requests.length,1,'静默工具结算后不再请求模型解释静默');
  for(const field of ['专题.md','新材料结论','补充样本']) assert.ok(input.includes(field),field);
  assert.ok(!input.includes(marker));
  assert.equal(app.snapshot('kbot').messages.length,snap.messages.length);
  const audit=store.one('SELECT state,summary FROM bot_work WHERE duty=? ORDER BY rowid DESC LIMIT 1',duty);
  assert.equal(audit.state,'静默结束');assert.equal(audit.summary,'本次没有更新');
  assert.equal(app.snapshot().duties.find(d=>d.id===duty).enabled,1);
  t.diagnostic('源文 '+Buffer.byteLength(article)+' 字节；网页 / MCP 首次工具回执 '+receipts[0].length+' / '+receipts[3].length+' 字符');
});
test('群职责按需回看当前群，不能读取别组；静默后仍保留实际报告',async t=>{
  const root=await mkdtemp(join(tmpdir(),'kbot-duty-group-'));
  let group,other;
  const adapter={listProviders:()=>[],async runTurn(turn){
    assert.ok(!JSON.stringify(turn.messages).includes('仅限群聊的纪要'));
    const call=(name,args)=>turn.tools.find(tool=>tool.name===name).execute(args);
    assert.match(await call('read_group_recent',{group}),/仅限群聊的纪要/);
    await assert.rejects(()=>call('read_group_recent',{group:other}));
    await call('duty_mark_quiet',{});
    return '注意：水位超限。';
  }};
  const app=workbench({root,engine:adapter}),store=openStore(root);
  t.after(async()=>{await app.close();store.db.close();await rm(root,{recursive:true,force:true,maxRetries:5});});
  app.saveConnection({name:'组',protocol:'openai',model:'mock',baseUrl:'http://localhost',apiKey:'fixture'});
  group=app.createGroup({title:'工作讨论',members:['kbot']});
  other=app.createGroup({title:'其他讨论',members:['kbot']});
  store.append(group,'user','仅限群聊的纪要');
  const id=await app.createDuty({chat:group,bot:'kbot',kind:'timer',seconds:300,goal:'依群内讨论核对'});
  await app.runDuty(id);
  assert.equal(app.snapshot(group).messages.at(-1).body,'注意：水位超限。');
});
test('职责交付索引只含本职责最近五次交付和待定主题',async t=>{
  const root=await mkdtemp(join(tmpdir(),'kbot-duty-index-'));
  let prompt;
  const adapter={listProviders:()=>[],async runTurn(turn){
    prompt=turn.messages.at(-1).content;
    return '[静默]';
  }};
  const app=workbench({root,engine:adapter}), store=openStore(root);
  t.after(async()=>{await app.close();store.db.close();await rm(root,{recursive:true,force:true,maxRetries:5});});
  app.saveConnection({name:'fixture',model:'test',protocol:'openai',baseUrl:'http://localhost',apiKey:'fixture'});
  const rule={chat:'kbot',bot:'kbot',kind:'timer',seconds:3600};
  const duty=await app.createDuty({...rule,goal:'汇总论文'});
  const other=await app.createDuty({...rule,seconds:7200,goal:'其他职责'});
  const doc=join(root,'往期.md');
  await writeFile(doc,'# 往期摘要\n'+'未收录全文'.repeat(12000));
  for(let i=0;i<8;i++){
    store.run("INSERT INTO bot_work(id,chat,bot,duty,origin,state,started,ended,topic,summary,outputs) VALUES(?,'kbot','kbot',?,'duty','已回复',?,?,?,'校验结果',?)",
      'item'+i,i===7?other:duty,i,i,'样本'+i,JSON.stringify([doc]));
  }
  for(const state of ['待决定','忽略']) store.run("INSERT INTO suggestions VALUES(?,?,'kbot','kbot','只存主题',?)",duty,'建议'+state,state);
  await app.runDuty(duty);
  for(let i=2;i<=6;i++) assert.ok(prompt.includes('样本'+i));
  assert.doesNotMatch(prompt,/样本[017]|未收录全文|建议忽略|只存主题/);
  assert.match(prompt,/往期摘要/);assert.match(prompt,/建议待决定/);
});
