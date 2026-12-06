import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {workbench} from '../core/workbench.mjs';
import {openStore} from '../core/store.mjs';
import {loadEngines} from '../engines/registry.mjs';

test('自动压缩偏好跨重启保存，私聊可恢复跟随，群聊不接受覆盖',async t=>{
  const root=await mkdtemp(join(tmpdir(),'kbot-compaction-settings-'));
  const options={root,engine:{runTurn(){}}};
  let app=workbench(options);
  t.after(async()=>{await app.close();await rm(root,{recursive:true,force:true,maxRetries:4});});
  const peer=app.saveBot({name:'同事'});
  const group=app.createGroup({title:'团队',members:['kbot',peer]});
  const custom={percent:45,tokens:25000},global={percent:85,tokens:0};
  assert.deepEqual(app.snapshot(peer).chatCompaction,{percent:75,tokens:0,inherited:true});
  app.setCompaction({scope:'chat',chat:peer,policy:custom});
  app.setCompaction({scope:'global',policy:global});
  for(const policy of [{percent:91,tokens:0},{percent:14,tokens:0},{percent:60,tokens:-1}]){
    assert.throws(()=>app.setCompaction({scope:'global',policy}));
  }
  assert.equal(app.snapshot(group).chatCompaction,null);
  assert.throws(()=>app.setCompaction({scope:'chat',chat:group,policy:custom}));
  await app.close();app=workbench(options);
  assert.deepEqual(app.snapshot(peer).chatCompaction,{...custom,inherited:false});
  assert.deepEqual(app.snapshot('kbot').chatCompaction,{...global,inherited:true});
  app.setCompaction({scope:'chat',chat:peer,policy:null});
  assert.deepEqual(app.snapshot(peer).chatCompaction,{...global,inherited:true});
});

test('真实 Host 超长回复可翻页，私聊手动压缩保留会话且记录请求用量',async t=>{
  const root=await mkdtemp(join(tmpdir(),'kbot-native-history-'));
  const long='Fixture output for paging.\n'.repeat(3200)+'FINAL-LINE';
  let compression=false,summaries=0;
  const server=createServer(async(req,res)=>{
    const chunks=[];for await(const chunk of req)chunks.push(chunk);
    const body=JSON.parse(Buffer.concat(chunks));
    const answer=compression?'The first request verified that every page of the long assistant reply could be read in order. The last page ended with FINAL-LINE. The second request acknowledged completion. Preserve the session binding for the next turn.':body.messages.at(-1)?.content?.endsWith('large')?long:'已核对';
    if(compression)summaries++;
    const frame=o=>'data: '+JSON.stringify(o)+'\n\n';
    res.writeHead(200,{'Content-Type':'text/event-stream'}).end(frame({choices:[{index:0,delta:{content:answer}}]})+
      frame({choices:[{index:0,delta:{},finish_reason:'stop'}]})+frame({choices:[],usage:{prompt_tokens:10,completion_tokens:5,total_tokens:15}})+'data: [DONE]\n\n');
  }).listen(0,'127.0.0.1');await once(server,'listening');
  const engines=await loadEngines(root),app=workbench({root,engines});await app.ready;
  const store=openStore(root);
  t.after(async()=>{await app.close();store.db.close();server.closeAllConnections();await new Promise(done=>server.close(done));await rm(root,{recursive:true,force:true,maxRetries:5});});
  const connection=await app.saveConnection({name:'fixture',model:'fixture',protocol:'openai',baseUrl:'http://127.0.0.1:'+server.address().port,apiKey:'fixture-history-key'});
  app.saveBot({id:'kbot',name:'KBot',connection,mode:'full-access'});
  app.setCompaction({scope:'global',policy:{percent:70,tokens:0}});
  app.setCompaction({scope:'chat',chat:'kbot',policy:{percent:65,tokens:190000}});
  const answer=await app.run({chat:'kbot',text:'large'});
  assert.ok(answer.endsWith('FINAL-LINE'),'最终答复应包含最后一行');
  const items=await app.longItems('kbot');
  const item=items.find(i=>i.label==='assistant');
  assert.ok(item,'Host 应报告截断条目');
  let text='',cursor;
  do{const page=await app.itemPage({chat:'kbot',itemId:item.id,part:'text',cursor});text+=page.text;cursor=page.nextCursor;}while(cursor);
  assert.equal(text,long);
  const binding=store.sessionBinding('kbot','kbot');
  const sessionId=binding.get();
  const settings=async()=>(await engines.get('kodax').hostSettings.query('session.settings.get',{sessionId})).settings;
  const custom=await settings();
  assert.equal(custom.compactionTriggerPercent,65);
  assert.equal(custom.compactionTriggerTokens,190000);
  app.setCompaction({scope:'chat',chat:'kbot',policy:null});
  await app.run({chat:'kbot',text:'next'});
  const inherited=await settings();
  assert.equal(inherited.compactionTriggerPercent,70);
  assert.equal(inherited.compactionTriggerTokens,undefined);
  await engines.get('kodax').hostSettings.command('session.settings.update',{sessionId,patch:{compactionTriggerTokens:6000}});
  compression=true;
  assert.ok(await app.compactChat('kbot'));
  assert.equal(binding.get(),sessionId);
  assert.ok(summaries>0,'Host 应请求实际摘要');
  assert.ok(app.snapshot('kbot').checkpoints.some(c=>c.title==='Host 压缩'));
  assert.ok(store.one("SELECT 1 FROM usage_ledger WHERE kind='compact' AND hostRequest IS NOT NULL"),'Host 压缩须入账');
  const diagnostics=await app.diagnostics({chat:'kbot'});
  assert.ok(diagnostics.session);assert.ok(Array.isArray(diagnostics.tools));
  assert.ok(!JSON.stringify(diagnostics).includes('fixture-history-key'));
});
