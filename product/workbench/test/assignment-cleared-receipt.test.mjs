import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { workbench } from '../core/workbench.mjs';

test('清空已交付专员私聊后，原委托仍收齐兄弟派单并按回执汇总一次',async t=>{
  const root=await mkdtemp(join(tmpdir(),'kbot-cleared-receipt-'));
  const privateTail='已清除的专员答复末尾';
  const summaries=[];
  let first,second,waitingId;
  const engine={listProviders:()=>[],async runTurn(turn) {
    const tools=Object.fromEntries(turn.tools.map(tool=>[tool.name,tool.execute]));
    const input=turn.messages.at(-1).content;
    if(turn.bot.id===first) return '甲已核对采购单。'+'核对行。'.repeat(140)+privateTail;
    if(turn.bot.id===second) {
      if(tools.request_assignment_input) {
        await tools.request_assignment_input({question:'缺少批次'});
        return '缺少批次';
      }
      return '乙最终确认批次七。';
    }
    if(input.includes('同事回报：')) { summaries.push(input); return '已按两份回报汇总。'; }
    if(tools.resume_assignment) {
      await tools.resume_assignment({id:waitingId,material:'批次七'});
      return '已补件';
    }
    await tools.manage_task({action:'assign',botId:first,goal:'核对采购单',summarize:true});
    waitingId=JSON.parse(await tools.manage_task({action:'assign',botId:second,goal:'检查批次'})).id;
    return '已委托';
  }};
  const open=()=>workbench({root,engine});
  let app=open();
  t.after(async()=>{app.close();await rm(root,{recursive:true,force:true,maxRetries:3});});
  app.saveConnection({name:'fixture',model:'text',protocol:'openai',baseUrl:'http://localhost:19000',apiKey:'local-key'});
  app.saveBot({id:'kbot',name:'KBot',mode:'full-access'});
  first=app.saveBot({name:'甲',mode:'full-access'});
  second=app.saveBot({name:'乙',mode:'full-access'});
  async function until(check) {
    for(let i=0;i<200;i++){if(check())return;await delay(10);}
    assert.fail('未收到预期回执');
  }
  await app.run({chat:'kbot',text:'交给两位专员，收齐后汇总'});
  await until(()=>{
    const links=app.snapshot('kbot').replyLinks;
    return links.some(l=>l.kind==='assignment') && links.some(l=>l.kind==='assignment_input');
  });
  await app.clearChat(first);
  assert.equal(app.snapshot(first).messages.length,0);
  app.close();app=open();
  await app.run({chat:'kbot',text:'补件：批次七'});
  await until(()=>app.snapshot('kbot').messages.at(-1)?.body==='已按两份回报汇总。');
  assert.equal(summaries.length,1);
  assert.ok(summaries[0].includes('甲已核对采购单。'));
  assert.ok(summaries[0].includes('原答复全文已不可用'));
  assert.ok(!summaries[0].includes(privateTail));
  assert.ok(summaries[0].includes('乙最终确认批次七。'));
});
