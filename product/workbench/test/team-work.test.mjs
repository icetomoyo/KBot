import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {workbench} from '../core/workbench.mjs';
import {fixtureTools} from './fixture-tools.mjs';

const call=(turn,name,args={})=>turn.tools.find(t=>t.name===name).execute(args);
async function fixture(t,runTurn) {
  const root=await mkdtemp(join(tmpdir(),'kbot-team-work-'));
  const app=workbench({root,engine:{nativeTools:fixtureTools,listProviders:()=>[],runTurn}});
  t.after(()=>app.close());
  app.saveConnection({name:'fixture',model:'text',protocol:'openai',baseUrl:'http://localhost:19000',apiKey:'fixture-secret'});
  return {root,app};
}

test('私聊交付由本人记住，主 Bot 可查名册并请教本人，群发言沿用本人工作索引',async t=>{
  let stage='write',pm,report;
  const {root,app}=await fixture(t,async turn=>{
    if(stage==='write'){
      await call(turn,'write_file',{path:report,content:'核验结果'});
      return '内部结论：两个版本时间截点不同';
    }
    if(turn.bot.id===pm){
      assert.match(JSON.stringify(turn.messages.at(-1)),/本人近期工作索引.*?report\.md/s);
      const own=JSON.parse(await call(turn,'read_my_work',{query:'内部结论'}));
      assert.match(JSON.stringify(own),/两个版本时间截点不同/);
      return '按本次委托反馈：两个版本截点不同';
    }
    const row=JSON.parse(await call(turn,'list_bots')).find(b=>b.id===pm);
    assert.ok(row.lastActiveAt && !row.busy && row.dutyCount===0);
    assert.ok(row.recentWork.some(w=>w.deliverables.includes('report.md')));
    assert.equal(row.recentDeliveries[0].path,report);
    assert.doesNotMatch(JSON.stringify(row),/内部结论|私聊指令/);
    const own=await call(turn,'read_my_work',{chatId:pm,query:'内部结论'});
    assert.deepEqual(JSON.parse(own),{records:[],excerpts:[]});
    return call(turn,'delegate_to_bot',{botId:pm,goal:'核对这份调研的结论'});
  });
  pm=app.saveBot({name:'产品经理',mode:'full-access'});
  report=join(root,'report.md');
  await app.run({chat:pm,text:'私聊指令：做调研'});
  assert.equal(await readFile(report,'utf8'),'核验结果');
  stage='check';
  assert.match(await app.run({chat:'kbot',text:'它最近交付了什么？'}),/截点不同/);
  const group=app.createGroup({title:'评审',members:['kbot',pm]});
  assert.match(await app.run({chat:group,actor:pm,text:'请回顾调研'}),/截点不同/);
});
