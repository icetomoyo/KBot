import test from 'node:test';
import assert from 'node:assert/strict';
import {readItem,sessionUsage} from './host-runtime.mjs';
import {redactDiagnostics} from '../../core/diagnostics.mjs';

test('分段读取完整条目，按当前 Run 记录 Host 请求，并脱敏诊断',async()=>{
  const facts=[];
  const client={call:async(method,args)=>{
    if(method==='item.read')return args.cursor?{text:'尾部',total:4}:{text:'开头',total:4,nextCursor:'next'};
    if(method==='stats.get')return {stats:{contexts:[{target:{runId:'current'},contextWindow:100,usedTokens:20,usedRatio:0.2}]}};
    if(method==='stats.tools')return {items:[{id:'tool',name:'read',state:'completed',result:'succeeded',target:{runId:'current'}}]};
    assert.equal(method,'stats.requests');
    return args.cursor?{items:[{id:'new',target:{runId:'current'},purpose:'classifier',usage:{inputTokens:11,outputTokens:3,cacheReadTokens:2}}]}:
      {items:[{id:'old',target:{runId:'prior'},usage:{inputTokens:100}}],nextCursor:'next'};
  }};
  assert.equal(await readItem(client,'session','entry'),'开头尾部');
  assert.ok(await sessionUsage(client,'session','current',fact=>facts.push(fact),{provider:'test'}));
  assert.deepEqual(facts.map(f=>f.type),['usage','tool_usage','context_snapshot']);
  assert.equal(facts[0].requestId,'new');assert.equal(facts[0].kind,'judge');assert.equal(facts[0].cacheReadTokens,2);
  const report=redactDiagnostics({logs:[{message:'Bearer test-secret',data:{apiKey:'test-secret'}}],inputText:'private prompt',incidentId:'incident'},s=>s,'C:/test-root');
  assert.equal(report.incidentId,'incident');assert.doesNotMatch(JSON.stringify(report),/test-secret|private prompt/);
});
