import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { workbench } from '../core/workbench.mjs';
import {closeDebate} from '../core/close-debate.mjs';
import { groupPlan } from '../core/group-plan.mjs';

test('群辩论在原群交替发言，收到前轮反证，最后归纳共识与保留意见', async t => {
  const root = await mkdtemp(join(tmpdir(), 'kbot-group-debate-'));
  let speakers, group, runCount = 0, cancel = false, absent = false, failClosing = false;
  let dependencyCase=false;
  const turns = [];
  const statements = ['建议全量交付', '三台还缺签收记录', '接受反证，先交已签收部分',
    '共识：先交已签收部分。待核：三台能否本周补签仍待确认。'];
  const app = workbench({root, engine:{listProviders:()=>[], runTurn: turn => {
    if (turn.lightweight) return JSON.stringify({members:speakers, discussion:true, debateRounds:2,
      ...(dependencyCase && {after:[[speakers[2],speakers[1]]]})});
    if (cancel) app.stop(group);
    turns.push(turn);
    if(dependencyCase) {
      if(++runCount===5) throw Error('前置复核中断');
      return '待交叉确认。';
    }
    if (absent && turn.bot.id===speakers[1]) throw Error('同事暂不可用');
    if (failClosing && runCount===3) throw Error('收束服务中断');
    if(runCount++===3) return JSON.stringify({result:'先交已签收部分。',agreed:[{claim:'先交已签收部分',refs:['3.1','4.1']}],disputed:[],pending:['三台尚缺签收记录'],proposed:[]});
    return statements[runCount-1];
  }}});
  t.after(async()=>{ app.close(); await rm(root,{recursive:true,force:true,maxRetries:3}); });
  app.saveConnection({name:'本地',model:'text',protocol:'openai',baseUrl:'http://localhost:19000',apiKey:'local-test'});
  speakers = ['产品经理','运营经理'].map(name => app.saveBot({name,mode:'full-access'}));
  group = app.createGroup({title:'交付群',members:speakers});
  await app.run({chat:group,text:'两位请辩论两轮，尝试取得共识，有分歧也请保留。'});
  const {messages,replyLinks} = app.snapshot(group);
  assert.deepEqual(messages.slice(1).map(m=>m.author), [...speakers,speakers[1],speakers[0]]);
  assert.deepEqual(messages.slice(1,4).map(m=>m.body),statements.slice(0,3));
  assert.match(messages.at(-1).body,/先交已签收部分/);
  for (let i=1;i<turns.length;i++) assert.ok(JSON.stringify(turns[i].messages).includes(statements[i-1]));
  assert.match(JSON.stringify(turns.at(-1).messages),/收束/);
  const closing=JSON.stringify(turns.at(-1).messages);
  for(const m of messages.slice(1,-1)) {
    const name=m.author===speakers[0]?'产品经理':'运营经理';
    assert.ok(closing.includes('[本议题发言 #'+m.seq+' · '+name+'] 【'+m.seq+'.1】 '+m.body));
  }
  assert.match(closing,/建议，待回应/);assert.match(closing,/原始条款/);
  assert.doesNotMatch(JSON.stringify(turns[0].messages),/按本议题具名发言逐项核对/);
  assert.equal(turns.some(turn=>turn.tools.some(t=>['write_file','manage_task','group_post'].includes(t.name))),false);
  const logs = replyLinks.filter(l=>l.kind==='progress').map(l=>JSON.parse(l.ref));
  assert.equal(new Set(logs.map(l=>l.id)).size,4);
  assert.deepEqual(logs.map(l=>l.route.round),[1,1,2,2]);
  assert.equal(messages.filter(m=>m.author==='user').length,1);
  cancel=true;
  await assert.rejects(app.run({chat:group,text:'再用两轮讨论交付风险'}));
  assert.equal(turns.length,5);
  cancel=false; absent=true; runCount=0;
  await app.run({chat:group,text:'重新辩论两轮'});
  assert.equal(turns.length,7);
  assert.match(app.snapshot(group).messages.at(-1).body,/不足两位.*尚未确认/);
  absent=false; failClosing=true; runCount=0;
  const result=await app.run({chat:group,text:'两位辩论两轮后请总结'});
  const last=app.snapshot(group).messages.at(-1);
  assert.equal(turns.length,11);
  assert.equal(last.author,'system');
  assert.match(last.body,/收束未完成.*已公开发言.*尚未确认共同结论/);
  assert.equal(result,last.body);
  dependencyCase=true; runCount=0;
  speakers.push(app.saveBot({name:'复核员',mode:'full-access'}));
  group=app.createGroup({title:'复核群',members:speakers,owner:speakers[2]});
  const end=await app.run({chat:group,text:'三位请讨论两轮并总结'});
  assert.equal(runCount,5);
  assert.match(app.snapshot(group).messages.at(-2).body,/前置结果/);
  assert.match(end,/收束未完成.*尚未确认共同结论/);
  assert.equal(end,app.snapshot(group).messages.at(-1).body);
});

test('非辩手群主最后单独裁判，证据只需覆盖对立双方',async t=>{
  const root=await mkdtemp(join(tmpdir(),'kbot-neutral-'));
  let chat,peers;
  const calls=[];
  const app=workbench({root,engine:{listProviders:()=>[],runTurn:turn=>{
    if(turn.lightweight)return JSON.stringify({members:peers,discussion:true,debateRounds:2,synthesize:true});
    calls.push(turn.bot.id);
    if(turn.bot.id!=='kbot')return '同意先试行。';
    assert.equal(app.snapshot(chat).live[0].queuePlan.at(-1).role,'closer');
    return JSON.stringify({result:'结论',agreed:[{claim:'先试行',refs:['4.1','5.1']}],disputed:[],pending:[],proposed:[]});
  }}});
  t.after(async()=>{app.close();await rm(root,{recursive:true,force:true,maxRetries:3});});
  app.saveConnection({name:'本地',model:'text',protocol:'openai',baseUrl:'http://localhost:19000',apiKey:'fixture'});
  peers=['甲','乙'].map(name=>app.saveBot({name}));
  chat=app.createGroup({title:'裁判验收',members:['kbot',...peers]});
  const result=await app.run({chat,text:'请两人辩论两轮'});
  assert.deepEqual(calls,[...peers,...peers,'kbot']);
  assert.match(result,/甲「同意先试行。」；乙「同意先试行。」/);
});

test('普通群聊默认单轮，执行和单人回应均不放大，辩论轮次有界', async () => {
  const make=(extra, fixed=[])=>groupPlan({fixed,roster:[{id:'a',name:'甲'},{id:'b',name:'乙'}],
    address:'讨论交付风险',hasImages:false,messages:[],
    classify:()=>JSON.stringify({members:['a','b'],discussion:true,...extra})});
  assert.equal((await make({})).debateRounds,1);
  assert.equal((await make({debateRounds:3,discussion:false})).debateRounds,1);
  assert.equal((await make({debateRounds:3},['a'])).debateRounds,1);
  assert.equal((await make({debateRounds:100})).debateRounds,3);
  assert.equal(await make({members:[]}),null);
  assert.equal(await make({members:[],notificationOnly:true,silenceQuote:'不用回复'}),null);
  assert.deepEqual((await groupPlan({fixed:[],roster:[{id:'a',name:'甲'}],address:'仅通知，不用回复',messages:[],
    classify:()=>JSON.stringify({members:[],discussion:true,notificationOnly:true,silenceQuote:'不用回复'})})).members,[]);
  assert.deepEqual((await groupPlan({fixed:[],roster:[{id:'a',name:'甲'}],address:'请群外资料员办理',messages:[],
    classify:()=>JSON.stringify({members:[],discussion:false})})).members,['a']);
});

test('收束仅采信本议题各方的原话，缺引文的条件、伪造引文和缺席方不计入共识',()=>{
  const rows=[{seq:31,author:'a',name:'甲',body:'同意先试行，收费仍待查。'},{seq:34,author:'b',name:'乙',body:'同意先试行，等报价。'}];
  const evidence=['31.1','34.1'];
  const data={result:'报价未提供。',agreed:[{claim:'先试行',refs:evidence},{claim:'新增周五期限',refs:[evidence[0],'34.7']}],disputed:[],pending:['收费'],proposed:['先索取书面报价']};
  const result=closeDebate(JSON.stringify(data),rows,['a','b']);
  const consensus=result.split('### 仍有分歧')[0];
  assert.match(consensus,/甲「同意先试行，收费仍待查。」；乙「同意先试行，等报价。」/);assert.doesNotMatch(consensus,/新增周五期限/);
  assert.match(result,/建议或待回应[\s\S]*新增周五期限/);
  assert.match(closeDebate(JSON.stringify(data),rows,['a','b','c']),/暂无具备各方发言依据/);
  const changed=[...rows,{seq:35,author:'a',name:'甲',body:'我撤回试行建议。'}];
  assert.match(closeDebate(JSON.stringify(data),changed,['a','b']),/暂无具备各方发言依据/);
  const opposite={...data,disputed:[{claim:'是否试行',refs:['35.1',evidence[1]]}]};
  assert.match(closeDebate(JSON.stringify(opposite),changed,['a','b']),/仍有分歧\s+- 是否试行/);
  assert.match(closeDebate('意外格式',rows,['a','b']),/共识尚待确认/);
});
