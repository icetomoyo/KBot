import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { workbench } from '../core/workbench.mjs';
import { fixtureTools } from './fixture-tools.mjs';

async function office(t,runTurn) {
  const root=await mkdtemp(join(tmpdir(),'kbot-coordination-'));
  const open=()=>workbench({root,engine:{listProviders:()=>[],nativeTools:fixtureTools,runTurn}});
  let app=open();
  t.after(async()=>{app.close();await rm(root,{recursive:true,force:true,maxRetries:3});});
  app.saveConnection({name:'fixture',model:'text',protocol:'openai',baseUrl:'http://localhost:19000',apiKey:'local-key'});
  app.saveBot({id:'kbot',name:'KBot',mode:'full-access'});
  const bot=name=>app.saveBot({name,mode:'full-access'});
  const author=bot('产品经理'),reviewer=bot('审阅员');
  const chat=app.createGroup({title:'群审阅',members:[author,reviewer]});
  return {app,chat,author,reviewer,reopen(){app.close();app=open();return app;}};
}

test('自动、@、下拉共享意图和工具范围，点名不能被路由换人',async t=>{
  let latest, plan, routed=0;
  const {app,chat,author,reviewer}=await office(t,turn=>{
    if(turn.lightweight){routed++;return JSON.stringify(plan);}
    assert.equal(turn.bot.id,author);
    latest=turn.tools.map(x=>x.name);
    return '完成';
  });
  for(const [entry,req] of [['自动选人',{}],['群内点名',{}],['指定成员',{actor:author}]]){
    const prefix=entry==='群内点名'?'@产品经理 ':'';
    for(const [text,discussion,write] of [['介绍上次的报告',true,false],['不要只讨论，请实际核实并修订报告',false,true]]){
      plan={members:[entry==='自动选人'?author:reviewer],discussion,noTools:false};
      await app.run({chat,...req,text:prefix+text});
      assert.ok(latest.includes('read_file'));
      assert.equal(latest.includes('write_file'),write);
      const route=JSON.parse(app.snapshot(chat).replyLinks.filter(l=>l.kind==='progress').at(-1).ref).route;
      assert.equal(route.entry,entry);
    }
  }
  await app.run({chat,text:'@产品经理 先别开工'});
  assert.deepEqual(latest,[]);assert.equal(routed,6);
});

test('独立发言继续，依赖失败成果的成员等待，主动停止终止整轮',async t=>{
  const calls=[];
  let after=[],stop=false;
  const {app,chat,author,reviewer}=await office(t,turn=>{
    if(turn.lightweight) return JSON.stringify({members:[author,reviewer],discussion:true,after});
    calls.push(turn.bot.id);
    if(turn.bot.id===author){
      if(stop) app.stop(chat);
      turn.signal.throwIfAborted();
      throw Object.assign(Error('测试协议错误'),{code:'E_TOOL_FORMAT'});
    }
    return '独立意见';
  });
  await app.run({chat,text:'分别发表意见'});
  assert.deepEqual(calls,[author,reviewer]);
  const snapshot=app.snapshot(chat),error=snapshot.messages.find(m=>m.body.includes('测试协议错误'));
  assert.equal(JSON.parse(snapshot.replyLinks.find(l=>l.seq===error.seq&&l.kind==='progress').ref).route.stage,'模型工具调用格式');
  after=[[reviewer,author]];calls.length=0;
  await app.run({chat,text:'作者完成后审阅员复核'});
  assert.deepEqual(calls,[author]);assert.match(app.snapshot(chat).messages.at(-1).body,/等待.*前置/);
  stop=true;after=[];calls.length=0;
  await assert.rejects(app.run({chat,text:'停止中的独立任务'}));
  assert.deepEqual(calls,[author]);
});

test('后台两份回报由原接单人只汇总一次，包含缺项，无额外用户输入或派单',async t=>{
  const release=Promise.withResolvers();
  let summaries=0;
  const {app,author,reviewer,reopen}=await office(t,async turn=>{
    if(turn.bot.id===author) return '甲项已核实 17 台';
    if(turn.bot.id===reviewer){await release.promise;throw Error('乙项材料缺失');}
    if(!turn.tools.length){
      const prompt=turn.messages.at(-1).content;
      assert.match(prompt,/保留未核实项/);assert.match(prompt,/甲项已核实 17 台/);assert.match(prompt,/审阅员.*未完成/);
      summaries++;return '汇总：甲项 17 台，乙项待核。';
    }
    const assign=turn.tools.find(t=>t.name==='manage_task');
    for(const id of [author,reviewer]) await assign.execute({action:'assign',botId:id,goal:'分别核对',summarize:true});
    return '已分工';
  });
  await app.run({chat:'kbot',text:'两人分别核对，回来由你汇总\n保留未核实项'});
  assert.equal(summaries,0);release.resolve();
  for(let i=0;i<150 && !summaries;i++) await delay(10);
  const {messages}=app.snapshot('kbot');
  assert.equal(summaries,1);assert.equal(messages.filter(m=>m.author==='user').length,1);
  assert.equal(messages.at(-1).author,'kbot');assert.match(messages.at(-1).body,/乙项待核/);
  const reopened=reopen();await delay(25);
  assert.deepEqual(reopened.snapshot('kbot').messages,messages);
  assert.equal(reopened.snapshot('kbot').queue.length,0);assert.equal(summaries,1);
});
