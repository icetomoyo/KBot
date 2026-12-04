import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { openStore } from '../core/store.mjs';
import { workbench } from '../core/workbench.mjs';
import * as engine from '../engines/kodax/index.mjs';

test('SDK HTTP 回包逐次核对用量，覆盖协作、职责、路由、独立裁判、压缩与格式重试',async t=>{
  const root=await mkdtemp(join(tmpdir(),'kbot-usage-'));
  const requests=[];
  let peer, retried=false, failedCompact=false;
  let now=new Date(2026,4,4,23,55).getTime();
  const server=createServer(async(req,res)=>{
    const chunks=[];
    for await (const chunk of req) chunks.push(chunk);
    const body=JSON.parse(Buffer.concat(chunks));
    const last=body.messages.at(-1);
    const input=String(last.content);
    const system=String(body.messages[0].content);
    let text='完成',tool=null,stop='stop';
    if (system.includes('为当前群选择')) text=JSON.stringify({members:['kbot'],discussion:true});
    else if (system.includes('你评估这项具体工具动作')) text='{"decision":"allow"}';
    else if (system.includes('压缩工作台对话')) {
      if (failedCompact) stop='length';
      text='当前目标：核对；已确认：已核对；文件：无；待办：无';
    } else if(last.role!=='tool' && body.model==='manager') {
      if(input.startsWith('同步核对')) tool=['delegate_to_bot',{botId:peer,goal:'核对附注'}];
      if(input.startsWith('异步核对')) tool=['manage_task',{action:'assign',botId:peer,goal:'核对表格'}];
      if(input.startsWith('试判操作')) tool=['bot_memory',{action:'save',topic:'核对',content:'完成'}];
      if(input.startsWith('纠正回合') && !retried) {
        retried=true;
        text='<｜｜DSML｜｜ calls>\n<｜｜DSML｜｜ invoke name="read">ignored</｜｜DSML｜｜ invoke>\n</｜｜DSML｜｜ calls>';
      }
    }
    requests.push(body.model);
    const delta=tool ? {tool_calls:[{index:0,id:'call-'+requests.length,type:'function',
      function:{name:tool[0],arguments:JSON.stringify(tool[1])}}]} : {content:text};
    const frame=value=>'data: '+JSON.stringify(value)+'\n\n';
    res.writeHead(200,{'content-type':'text/event-stream'});
    res.end(frame({choices:[{index:0,delta}]})+frame({choices:[{index:0,delta:{},finish_reason:tool?'tool_calls':stop}]})+
      frame({choices:[],usage:{prompt_tokens:100,completion_tokens:10,total_tokens:110,
        prompt_tokens_details:{cached_tokens:30,cache_write_tokens:5}}})+'data: [DONE]\n\n');
  });
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  // Keep Host timestamps and the workbench calendar on the same simulated clock.
  const timedEngine={...engine,runTurn:turn=>engine.runTurn({...turn,onEvent:event=>turn.onEvent?.(
    Number.isSafeInteger(event.stamp)?{...event,stamp:now+(event.stamp-Date.now())}:event)})};
  const app=workbench({root,engine:timedEngine,clock:()=>now});
  const store=openStore(root);
  t.after(async()=>{await app.close();store.db.close();server.closeAllConnections();await new Promise(done=>server.close(done));
    await rm(root,{recursive:true,force:true,maxRetries:5});});
  const conn=model=>app.saveConnection({name:model,model,protocol:'openai',apiKey:'fixture-key',
    baseUrl:'http://127.0.0.1:'+server.address().port});
  const manager=conn('manager'), specialist=conn('specialist');
  app.saveBot({id:'kbot',name:'KBot',connection:manager,mode:'full-access'});
  peer=app.saveBot({name:'同行',connection:specialist,mode:'full-access'});
  await app.run({chat:'kbot',text:'同步核对'});
  const early=requests.length;
  assert.equal(early,3,'同步委托负责人与受托人共三次请求');
  now+=600000;
  await app.run({chat:'kbot',text:'异步核对'});
  for(let i=0;i<200 && !app.snapshot(peer).messages.some(m=>m.author===peer);i++) await delay(20);
  const duty=await app.createDuty({chat:peer,bot:peer,kind:'timer',seconds:3600,goal:'职责核对'});
  await app.runDuty(duty);
  const group=app.createGroup({title:'讨论',members:['kbot',peer]});
  await app.run({chat:group,text:'讨论一次'});
  app.saveBot({id:'kbot',name:'KBot',connection:manager,mode:'auto[llm]'});

  await app.run({chat:'kbot',text:'试判操作'});
  const before=requests.length;
  await app.run({chat:'kbot',text:'纠正回合'});
  assert.equal(requests.length-before,2,'格式纠正的两次有用量回包均计费');
  await app.compactChat('kbot');
  await app.run({chat:'kbot',text:'补齐一条'});
  failedCompact=true;
  await assert.rejects(app.compactChat('kbot'));
  const rows=store.all('SELECT bot,chat,model,kind,SUM(inputTokens) AS amount FROM usage_ledger GROUP BY bot,chat,model,kind');
  for(const [bot,chat,model,kind,count] of [
    [peer,'kbot','specialist','delegation',1],[peer,peer,'specialist','assignment',1],[peer,peer,'specialist','duty',1],
    ['kbot',group,'manager','route',1],['kbot','kbot','manager','compact',2],
  ]) assert.equal(rows.find(r=>r.bot===bot && r.chat===chat && r.model===model && r.kind===kind)?.amount,100*count,kind);
  const summary=app.usageSummary({days:7});
  assert.equal(summary.inputTokens,requests.length*100);
  assert.equal(summary.outputTokens,requests.length*10);
  assert.equal(summary.cacheReadTokens,requests.length*30);
  assert.equal(summary.cacheWriteTokens,requests.length*5);
  assert.equal(summary.cacheHitRate,0.3);
  assert.ok(summary.byTool.some(t=>t.name==='delegate_to_bot' && t.calls===1));
  assert.equal(summary.byBot.find(b=>b.bot===peer).inputTokens,300);
  assert.equal(summary.byModel.find(m=>m.model==='manager').inputTokens,requests.filter(m=>m==='manager').length*100);
  assert.equal(summary.daily.length,7);
  assert.equal(summary.daily.at(-2).inputTokens,early*100);
  assert.equal(app.usageSummary({days:1}).inputTokens,(requests.length-early)*100);
});
