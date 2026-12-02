import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { workbench } from '../core/workbench.mjs';
import { fixtureTools } from './fixture-tools.mjs';

test('原私聊补件续接同一专员，冷重开保留归属，汇总读到长回报末尾的异议',async t=>{
  const root=await mkdtemp(join(tmpdir(),'kbot-supplement-'));
  const selected=join(root,'用户选择的签收明细.txt'), elsewhere=join(root,'其他会话文件.txt');
  await writeFile(selected,'签收单 C19');await writeFile(elsewhere,'无关材料');
  let app,worker,other,owner,id,supplement,visits=0,summaries=0;
  const objection='独立意见：第三份回执缺少签字，仍不能确认。';
  const call=(turn,name,args)=>turn.tools.find(tool=>tool.name===name).execute(args);
  const open=()=>workbench({root,engine:{listProviders:()=>[],nativeTools:fixtureTools,async runTurn(turn) {
    const input=turn.messages.at(-1).content;
    if(turn.bot.id===worker){
      if(++visits===1){
        await call(turn,'request_assignment_input',{question:'请补充出库批次。'});
        return '待补充出库批次。';
      }
      assert.match(input,/原始编号 AB/);assert.match(input,/出库批次/);assert.match(input,/批次 C19/);
      assert.ok(!turn.tools.some(tool=>tool.name==='request_assignment_input'));
      assert.match(input,/仍有缺项时明确写出异议/);
      assert.equal(JSON.parse(await call(turn,'read_file',{path:supplement})).text,'批次 C19');
      assert.equal(JSON.parse(await call(turn,'read_file',{path:selected})).text,'签收单 C19');
      await assert.rejects(call(turn,'write_file',{path:selected,content:'不应覆盖原件'}));
      await assert.rejects(call(turn,'write_file',{path:supplement,content:'不应覆盖原件'}));
      return '逐条核实的资料。'.repeat(150)+objection;
    }
    if(turn.bot.id===other){
      assert.ok(!turn.tools.some(tool=>tool.name==='resume_assignment'));
      return '与这份派单无关。';
    }
    if(!turn.tools.length){
      assert.ok(input.includes(objection));summaries++;return '核对后保留'+objection;
    }
    if(!id){
      supplement=await call(turn,'write_file',{path:'待核批次.txt',content:'批次 C19'});
      id=JSON.parse(await call(turn,'manage_task',{action:'assign',botId:worker,goal:'检查原始编号 AB',summarize:true})).id;
      return '已交原专员处理。';
    }
    if(input.includes('随便聊聊')) return '普通聊天。';
    await assert.rejects(call(turn,'resume_assignment',{id,files:[elsewhere]}));
    const resumed=JSON.parse(await call(turn,'resume_assignment',{id,material:'请核验批次 C19',files:[supplement,selected]}));
    await assert.rejects(call(turn,'resume_assignment',{id,material:'重复补件'}));
    assert.equal(resumed.id,id);return '原专员继续核对。';
  }}});
  app=open();t.after(async()=>{app.close();await rm(root,{recursive:true,force:true,maxRetries:3});});
  app.saveConnection({name:'fixture',model:'text',protocol:'openai',baseUrl:'http://localhost:19000',apiKey:'local-key'});
  worker=app.saveBot({name:'核对专员',mode:'full-access'});other=app.saveBot({name:'第三方',mode:'full-access'});
  owner=app.saveBot({name:'轮值负责人',mode:'ask-on-write'});
  async function until(check){for(let i=0;i<200;i++){if(check())return;await delay(10);}assert.fail('未达到派单检查点');}
  const initial=app.run({chat:owner,text:'委托同事核对，最后向我汇总'});
  for(let i=0;i<2;i++){
    await until(()=>app.snapshot(owner).pending.length);
    app.decide({chat:owner,id:app.snapshot(owner).pending[0].id,allow:true});
  }
  await initial;
  await until(()=>app.snapshot(owner).messages.some(m=>m.author===owner&&m.body.includes('请补充出库批次')));
  assert.equal(summaries,0);
  app.close();app=open();
  app.submit({chat:other,parts:['是否有待补件？',{kind:'file',value:elsewhere}]});
  await until(()=>app.snapshot(other).messages.at(-1)?.author===other);
  await app.run({chat:owner,text:'随便聊聊'});assert.equal(visits,1);
  app.submit({chat:owner,parts:['批次 C19，附签收单',{kind:'file',value:selected}]});
  await until(()=>app.snapshot(owner).messages.at(-1).body.includes(objection));
  assert.equal(summaries,1);assert.equal(visits,2);
  assert.equal(app.snapshot(owner).replyLinks.filter(l=>l.kind==='assignment'&&l.ref===id).length,1);
  app.close();app=open();await delay(20);assert.equal(summaries,1);assert.equal(visits,2);
});

test('短回报的汇总只读本派单附件，可翻到末页核对异议',async t=>{
  const root=await mkdtemp(join(tmpdir(),'kbot-synthesis-'));
  const objection='尾页异议：南门样本尚未复核。';
  let worker,report,unrelated,checked=0;
  const app=workbench({root,engine:{listProviders:()=>[],nativeTools:fixtureTools,async runTurn(turn) {
    const tools=Object.fromEntries(turn.tools.map(tool=>[tool.name,tool.execute]));
    const input=turn.messages.at(-1).content;
    if(turn.bot.id===worker){
      report=await tools.write_file({path:'复核报告.md',content:'逐项原始核对数据。'.repeat(6500)+objection});
      return '详见附件。';
    }
    if(input.includes('同事回报：')){
      assert.deepEqual(Object.keys(tools),['read_file']);
      assert.ok(input.includes(report));assert.ok(!input.includes(objection));
      await assert.rejects(tools.read_file({path:unrelated}));
      const page=JSON.parse(await tools.read_file({path:report}));
      assert.ok(page.next);assert.ok(!page.text.includes(objection));
      assert.ok(JSON.parse(await tools.read_file({path:report,offset:page.next})).text.includes(objection));
      checked++;return objection;
    }
    unrelated=await tools.write_file({path:'同一私聊的无关文件.txt',content:'与本单无关'});
    await tools.manage_task({action:'assign',botId:worker,goal:'撰写复核报告',summarize:true});return '已派单';
  }}});
  t.after(async()=>{app.close();await rm(root,{recursive:true,force:true,maxRetries:3});});
  app.saveConnection({name:'fixture',model:'text',protocol:'openai',baseUrl:'http://localhost:19000',apiKey:'local-key'});
  app.saveBot({id:'kbot',name:'KBot',mode:'full-access'});
  worker=app.saveBot({name:'编审',mode:'full-access'});
  await app.run({chat:'kbot',text:'请编审出具文件，你回来汇总'});
  for(let i=0;i<200&&!checked;i++)await delay(10);
  assert.equal(checked,1,app.snapshot('kbot').messages.at(-1).body);
  assert.equal(app.snapshot('kbot').messages.at(-1).body,objection);
});
