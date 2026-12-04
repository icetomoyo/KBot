import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { workbench } from '../core/workbench.mjs';
import { grantChoices } from '../desktop/grant-choices.mjs';

test('审批卡和总控只显示本次 Host 提供的范围，并按对应 ID 回答', async () => {
  const root=await mkdtemp(join(tmpdir(),'kbot-grant-choices-'));
  const scope=[
    {id:'session-id',kind:'session',label:'当前项目'},
    {id:'persistent-id',kind:'persistent',label:'指定工具与目录'},
  ];
  const decisions=[];
  let issued=[],ready;
  const engine={runTurn:async turn=>{
    decisions.push(await turn.requestPermission({request:{toolName:'fixture',grantSuggestions:issued}},turn.signal));
    return '结束';
  }};
  const app=workbench({root,engine,emit:e=>{if(e.type==='approval_needed') ready.resolve();}});
  try {
    const connection=app.saveConnection({name:'测试',protocol:'openai',model:'fixture',apiKey:'fixture-key',baseUrl:'http://127.0.0.1'});
    app.saveBot({id:'kbot',name:'KBot',connection,mode:'ask-on-write'});
    for (const [offers,choice,decision] of [
      [[],{allow:true},{type:'allow_once'}],
      [scope.slice(0,1),{allow:true,suggestionId:'session-id'},{type:'allow_session',suggestionId:'session-id'}],
      [scope,{allow:true,suggestionId:'persistent-id'},{type:'allow_always',suggestionId:'persistent-id'}],
      [[],{allow:false},{type:'reject'}],
    ]) {
      ready=Promise.withResolvers();
      issued=offers;
      const running=app.run({chat:'kbot',text:'测试权限'});
      await ready.promise;
      const card=app.snapshot().pending[0];
      assert.deepEqual(grantChoices(card).map(g=>g.suggestionId),offers.map(g=>g.id));
      assert.deepEqual(app.teamOverview().pending[0].grantSuggestions,offers);
      assert.throws(()=>app.decide({chat:'kbot',id:card.id,allow:true,suggestionId:'unissued'}),/授权范围/);
      app.decide({chat:'kbot',id:card.id,...choice});
      await running;
      assert.deepEqual(decisions.at(-1),decision);
    }
  } finally {
    await app.close();
    await rm(root,{recursive:true,force:true,maxRetries:5});
  }
});
