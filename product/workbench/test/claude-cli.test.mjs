import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import * as kodax from '../engines/kodax/index.mjs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { claudeEngine } from '../engines/claude-cli/index.mjs';
import { engineRegistry } from '../engines/registry.mjs';
import { workbench } from '../core/workbench.mjs';

test('external Claude process streams, resumes per colleague, delegates both ways and stops its descendants', async t => {
  const root = await mkdtemp(join(tmpdir(),'kbot-claude-'));

  const script = join(root,'stub.mjs');
  await writeFile(script, `
    import { spawn } from 'node:child_process';
    import { writeFileSync } from 'node:fs';
    const args=process.argv.slice(2), arg=k=>args[args.indexOf(k)+1];
    if(args.includes('--help')) {console.log('--restricted --include-partial-messages --system-prompt-snapshot --strict-mcp-config --resume');process.exit(0);}
    const emit=o=>console.log(JSON.stringify(o));
    const chunks=[]; for await(const x of process.stdin) chunks.push(x);
    const input=Buffer.concat(chunks).toString();
    writeFileSync('last-input.json', JSON.stringify({messages:JSON.parse(input), resume:args.includes('--resume') ? arg('--resume') : null}));
    if(process.env.KBOT_WORKBENCH_HOME || process.env.GITHUB_TOKEN || !args.includes('--restricted') || arg('--tools')!=='') process.exit(3);
    const sid=arg('--resume');
    let answer=args.includes('--resume')?'续办 '+sid:'新办';
    if(input.includes('请找同事')) {
      const {url,headers}=JSON.parse(arg('--mcp-config')).mcpServers.kbot;
      const rpc=async(method,params={})=>(await(await fetch(url,{method:'POST',headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})})).json()).result;
      await rpc('initialize',{protocolVersion:'2025-06-18'});
      if(!(await rpc('tools/list')).tools.some(x=>x.name==='delegate_to_bot')) process.exit(4);
      answer=(await rpc('tools/call',{name:'delegate_to_bot',arguments:{botId:'kbot',goal:'核对'}})).content[0].text;
    }
    if(input.includes('请写文件')){
      const {url,headers}=JSON.parse(arg('--mcp-config')).mcpServers.kbot;
      const response=await fetch(url,{method:'POST',headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:7,method:'tools/call',params:{name:'write_file',arguments:{path:'交付.txt',content:'已核对'}}})});
      answer=(await response.json()).result.content[0].text;
    }
    if(arg('--system-prompt')?.startsWith('为当前群')) answer='{"members":[],"discussion":true}';
    if(input.includes('等待取消')){
      const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});
      writeFileSync('pids',process.pid+' '+child.pid);setInterval(()=>{},1000);
    } else {
      emit({type:'stream_event',event:{type:'content_block_delta',delta:{type:'text_delta',text:answer}}});
      emit({type:'result',subtype:'success',result:answer,session_id:'00000000-0000-4000-8000-000000000001',
        usage:{input_tokens:7,output_tokens:5,cache_read_input_tokens:11,cache_creation_input_tokens:2}});
    }
  `);
  const engine=claudeEngine({ executable:process.execPath, prefix:[script] });
  const server=createServer(async(req,res)=>{
    const chunks=[]; for await(const c of req) chunks.push(c);
    const last=JSON.parse(Buffer.concat(chunks)).messages.at(-1);
    const delegate = last.role==='user' && last.content.includes('咨询外部');
    const delta=delegate ? {tool_calls:[{index:0,type:'function',id:'delegate',function:{name:'delegate_to_bot',arguments:JSON.stringify({botId:id,goal:'帮忙'})}}]} :
      {content:last.role==='tool'?last.content:'同事已核对'};
    const frame=(delta,finish_reason)=>'data: '+JSON.stringify({choices:[{index:0,delta,finish_reason}]})+'\n\n';
    res.writeHead(200,{'Content-Type':'text/event-stream'}).end(frame(delta,null)+frame({},delegate?'tool_calls':'stop')+'data: [DONE]\n\n');
  });
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  let now = Date.UTC(2026, 11, 1);
  const opts={root,engines:engineRegistry([engine,kodax]),clock:()=>now};
  engine.initializeHost(root);
  const events=[]; let app=workbench({...opts,emit:e=>events.push(e)});
  t.after(async()=>{ await app.close(); await rm(root,{recursive:true,force:true,maxRetries:5}); });
  const id=app.saveBot({name:'CLI同事',role:'处理工作',engine:'claude-cli',mode:'full-access',model:'sonnet'});
  const run=(chat,text)=>app.run({chat,text});
  assert.equal(await run(id,'第一次'),'新办');
  const usage = app.usageSummary({days:1});
  assert.equal(usage.inputTokens,20);
  assert.equal(usage.outputTokens,5);
  assert.equal(usage.cacheReadTokens,11);
  assert.ok(events.some(e=>e.type==='text_delta' && e.bot===id));
  await app.close(); app=workbench(opts);
  const lastInput = async () => JSON.parse(await readFile(join(root,'bots',id,'workspace','last-input.json'),'utf8'));
  now += 90_000;
  app.saveMemory({bot:id,topic:'回复格式',content:'先报日期'});
  assert.match(await run(id,'第二次'),/^续办 0000/);
  const resumed = await lastInput();
  assert.ok(resumed.resume);
  assert.equal(resumed.messages.length,1);
  assert.ok(resumed.messages[0].content.includes(new Date(now).toString()));
  assert.match(resumed.messages[0].content,/回复格式：先报日期/);
  await app.saveBot({id,name:'CLI同事',engine:'kodax',mode:'full-access'});
  await app.saveBot({id,name:'CLI同事',engine:'claude-cli',mode:'full-access',model:'sonnet'});
  assert.equal(await run(id,'切回'), '新办');
  const fresh = await lastInput();
  assert.equal(fresh.resume,null);
  assert.deepEqual(fresh.messages.slice(0,3).map(m=>m.content), ['第一次','新办','第二次']);
  await app.clearChat(id);
  assert.equal(await run(id,'清空后'),'新办');
  app.saveConnection({name:'test',protocol:'openai',baseUrl:'http://127.0.0.1:'+server.address().port,model:'fixture',apiKey:'fixture'});
  app.saveBot({id,name:'CLI同事',mode:'ask-on-write'});
  const writing=run(id,'请写文件');
  for(let i=0;i<200 && !app.snapshot(id).pending.length;i++) await new Promise(r=>setTimeout(r,10));
  const card=app.snapshot(id).pending[0]; assert.ok(card); app.decide({chat:id,id:card.id,allow:true});
  await writing;
  assert.equal(await readFile(join(root,'bots',id,'workspace','交付.txt'),'utf8'),'已核对');
  assert.match(await run(id,'请找同事'),/同事已核对/);
  assert.match(await run('kbot','咨询外部'),/新办/);
  const group=app.createGroup({title:'协作',members:['kbot',id]});
  assert.equal(await run(group,'@CLI同事 看一下'),'新办');
  const task=run(id,'等待取消'); task.catch(()=>{});
  const path=join(root,'bots',id,'workspace','pids');
  let pids;
  for(let i=0;i<120 && !pids;i++){try{pids=await readFile(path,'utf8')}catch{await new Promise(r=>setTimeout(r,25))}}
  assert.ok(pids); app.stop(id); await assert.rejects(task);
  for(const pid of pids.split(' ')) assert.throws(()=>process.kill(Number(pid),0));
});
