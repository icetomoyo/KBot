import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {workbench} from '../core/workbench.mjs';

test('导出当前会话的完整可见历史、话题边界、引用和已删除同事的署名',async t=>{
  const root=await mkdtemp(join(tmpdir(),'kbot-export-'));
  const key='fixture-api-13579',token='fixture-mcp-24680';
  const engine={listProviders:()=>[],runTurn:({onEvent,lightweight})=>{
    if(lightweight)return JSON.stringify({members:[bot],discussion:true});
    onEvent({type:'tool_preamble',text:'正在核对附件'});
    return '审阅结果。';
  }};
  const app=workbench({root,sharedSkillsDir:join(root,'skills'),engine});
  t.after(async()=>{await app.close();await rm(root,{recursive:true,force:true});});
  app.saveConnection({name:'测试',model:'stub',protocol:'openai',baseUrl:'http://localhost',apiKey:key,imageInput:true});
  await app.changeIntegration({section:'servers',name:'目录',value:{type:'http',url:'http://localhost/mcp',headers:{Authorization:'Bearer '+token}}});
  const bot=app.saveBot({name:'审阅员'}),chat=app.createGroup({title:'总结 '+key,members:['kbot',bot]});
  await app.setMcpEnabled({botId:bot,name:'目录',enabled:true});
  const privateFile=join(root,'个人资料','报告.md'),photo=join(root,'私人照片','示意图.png');
  await app.submit({chat,actor:bot,parts:['请审阅 ',{kind:'file',value:privateFile},
    {kind:'folder',value:join(root,'资料集')},{kind:'bot',value:bot},{kind:'mcp',value:'目录'},
    {kind:'image',value:'示意图.png',sourcePath:photo,data:'iVBORw0KGgo=',thumb:'data:image/jpeg;base64,YQ=='}]});
  while(app.snapshot(chat).busyChats.includes(chat))await new Promise(done=>setTimeout(done,5));
  await app.startNewTopic(chat);
  const long='完整正文'.repeat(600);
  await app.run({chat,actor:bot,text:'下一项 '+long+' token='+token+' 路径：'+privateFile+'，结尾保留。'});
  await app.run({chat:'kbot',text:'其他私聊专属内容'});
  await app.archiveBot(bot);
  await app.deleteBot({id:bot});
  const {suggestedName,markdown}=await app.exportChat({chat});
  assert.match(suggestedName,/^总结 \[已隐藏\]-\d{4}-\d{2}-\d{2}\.md$/);
  assert.match(markdown,/^# 总结/m);
  for(const text of ['群聊','成员','导出时间','请审阅','报告.md','资料集','@审阅员','MCP','目录','图片','示意图.png',long,'结尾保留。'])
    assert.ok(markdown.includes(text),text);
  assert.match(markdown,/审阅员[^\n]*\n+审阅结果。/);
  assert.match(markdown,/审阅结果。[\s\S]*---[\s\S]*新话题[\s\S]*下一项/);
  for(const value of [root,'个人资料','私人照片',key,token,'其他私聊专属内容','iVBOR','base64','工作过程'])
    assert.ok(!markdown.includes(value),value);
  assert.ok(!suggestedName.includes(key));
  const withLog=await app.exportChat({chat,includeWorklog:true});
  assert.match(withLog.markdown,/工作过程[^\n]*进度说明/);
  assert.ok(!withLog.markdown.includes(token));
  assert.throws(()=>app.exportChat({chat:'missing'}),/对话/);
});

test('旧档案导出保留已交付消息、隐藏已替换提示与旧分支，工作过程只保留摘要',async t=>{
  const root=await mkdtemp(join(tmpdir(),'kbot-legacy-export-'));
  const open=()=>workbench({root,sharedSkillsDir:join(root,'skills'),engine:{listProviders:()=>[],runTurn:()=>'完成'}});
  await open().close();
  const db=new DatabaseSync(join(root,'workbench.sqlite'));
  try {
    db.exec("INSERT INTO messages(seq,chat,author,body,stamp) VALUES (1,'kbot','user','核对',1),(2,'kbot','system','被替换的错误',2),(3,'kbot','kbot','单独交付',3),(4,'kbot','kbot','最终交付',4),(5,'kbot','kbot','旧分支',5)");
    db.exec("INSERT INTO retry_notices VALUES(2,1,NULL,1); INSERT INTO abandoned_branch_rows VALUES(5)");
    db.prepare("INSERT INTO reply_links VALUES(3,'files',?)").run(join(root,'bots','kbot','workspace','out','report.md'));
    db.prepare("INSERT INTO reply_links VALUES(4,'activity',?)").run(JSON.stringify([{label:'读取网页',status:'已完成'}]));
    db.prepare('INSERT INTO message_parts VALUES(1,?)').run(JSON.stringify(['按 ',{kind:'skill',value:'整理资料'},' 核对']));
  } finally {db.close();}
  const app=open();
  t.after(async()=>{await app.close();await rm(root,{recursive:true,force:true});});
  const {markdown}=app.exportChat({chat:'kbot',includeWorklog:true});
  assert.match(markdown,/整理资料[\s\S]*单独交付[\s\S]*最终交付/);
  assert.match(markdown,/读网页 1 次/);
  assert.match(markdown,/out\/report\.md/);
  assert.ok(!markdown.includes(root));
  assert.doesNotMatch(markdown,/被替换的错误|旧分支/);
});

test('导出分享隐藏含空格的本机路径与凭据，保留周围文字及普通网页链接',async t=>{
  const root=await mkdtemp(join(tmpdir(),'kbot-export privacy-'));
  const app=workbench({root,sharedSkillsDir:join(root,'skills'),engine:{listProviders:()=>[],runTurn:()=>'完成'}});
  t.after(async()=>{await app.close();await rm(root,{recursive:true,force:true});});
  app.saveConnection({name:'测试',model:'stub',protocol:'openai',baseUrl:'http://localhost',apiKey:'fixture-api-key'});
  const paths=[
    ['签核 C:\\Teams\\Legal [项目红杉]\\NDA.pdf，留存。','签核 [本机路径]，留存。'],
    ...['；','，','。','：','、','（内部）','〔内部〕'].map(mark=>
      ['签核 C:\\Teams\\Alpha'+mark+'Beta\\Case\\NDA.pdf'+mark+'请确认。','签核 [本机路径]'+mark+'请确认。']),
    ['对照 C:\\Docs\\one.md，另见 /tmp/two.md；请确认。','对照 [本机路径]，另见 [本机路径]；请确认。'],
    ['交付 C:\\Teams\\Legal; 内部\\披露;草案 [终版].pdf，留存。','交付 [本机路径]，留存。'],
    ['附件 C:\\Teams\\legal.pdf;restricted.txt，留存。','附件 [本机路径]，留存。'],
    ['附件 C:\\Teams\\draft.v2 [项目红杉].md，留存。','附件 [本机路径]，留存。'],
    ['目录 C:\\Teams\\Legal [项目红杉]，留存。','目录 [本机路径]，留存。'],
    ['See C:\\Docs and then send the approval.md comment tomorrow.','See [本机路径] and then send the approval.md comment tomorrow.'],
  ];
  const text=[
    '查看 "C:\\Users\\Private Person\\客户 会议\\notes.txt" 后请保留结论。',
    '附件 C:\\Users\\First Last\\内部项目\\本周 进度.pdf 后保留文字。',
    '见/home/alice/private.txt，收到后回复。',
    '签核 C:\\Review (internal)\\Draft (v2).pdf 已完成。',
    ...paths.map(([line])=>line),
    '打开 "C:\\Teams\\Minutes and then follow up.md" 待确认。',
    'See C:\\Docs and then send the approval tomorrow.',
    '路径 file:///Users/Test%20One/private-team/chart.png，完成。',
    '凭据目录 '+join(root,'mcp-cache','sensitive-cache-name')+'，后续意见。',
    '[网页](https://example.org/wiki/Guide) 和 https://reader:privatepass@example.org/test?api_key=privatequery&view=ok',
    '请求头 Authorization: Bearer headersecret',
    '旧密钥 sk-unregisteredFixture123 与 password="not a public password"',
  ].join('\n');
  for(const [line,expected] of paths){
    app.saveDraft({chat:'kbot',parts:[line]});
    const preview=app.snapshot().chats.find(c=>c.id==='kbot').draftPreview;
    assert.equal(preview,expected);
  }
  await app.run({chat:'kbot',text});
  const {markdown}=app.exportChat({chat:'kbot'});
  for(const secret of ['客户','Private Person','内部项目','进度.pdf','private-team','sensitive-cache-name','privatepass','privatequery','headersecret','unregisteredFixture','public password','/home/alice','private.txt','internal','Draft (v2)',root])
    assert.ok(!markdown.includes(secret),secret);
  for(const expected of ['后请保留结论。','后保留文字。','后续意见。','见[本机路径]，收到后回复。','签核 [本机路径] 已完成。','See [本机路径] and then send the approval tomorrow.','[网页](https://example.org/wiki/Guide)','view=ok'])
    assert.ok(markdown.includes(expected),expected);
  assert.doesNotMatch(markdown,/项目红杉|NDA\.pdf|披露;草案|终版|Minutes|restricted\.txt/);
  for(const [,expected] of paths)assert.ok(markdown.includes(expected),expected);
});

test('草稿预览与分享 Markdown 对临时签名和行内 token 使用同一脱敏规则',async t=>{
  const root=await mkdtemp(join(tmpdir(),'kbot-signed-'));
  const app=workbench({root,engine:{listProviders:()=>[],runTurn:()=>'完成'}});
  t.after(async()=>{await app.close();await rm(root,{recursive:true,force:true});});
  app.saveConnection({name:'测试',model:'stub',protocol:'openai',baseUrl:'http://localhost',apiKey:'fixture'});
  const chat=app.createGroup({title:'资料 token=title-private',members:['kbot']});
  const signed='https://s.test/f?X-Amz-Signature=signed-private&view=ok';
  const ordinary='https://example.org/guide?q=hello';
  const ordinaryMarkup='[指南](https://example.org/guide?q=hello&amp;view=2)';
  const links=[
    '<a href="https://s.test/f?v=1&amp;X-Amz-Signature=html-private&amp;view=2">文件</a>',
    '[附件](https://s.test/f?v=1&#38;X-Amz-Signature=decimal-private)',
    '<a href="https://s.test/f?v=1&#38X-Amz-Signature=html-private">附件</a>',
    'https://s.test/f?v=1&#x26;X-Amz-%53ignature=hex%2Fprivate',
    'https://s.test/f?v=1&amp;X-Amz-Signat&#117;re&#61;entity-private',
  ];
  const parts=[signed+' token=body-private '+ordinary+' '+ordinaryMarkup+' '+links.join(' '),{kind:'file',value:join(root,'token=chip-private')}];
  for(const link of links){
    app.saveDraft({chat,parts:[link]});
    const state=app.snapshot(chat);
    assert.doesNotMatch(state.drafts[chat].parts[0],/html-private|decimal-private|hex%2Fprivate|entity-private/);
    assert.match(state.chats.find(c=>c.id===chat).draftPreview,/\[已隐藏\]/);
  }
  app.saveDraft({chat,parts});
  const preview=app.snapshot(chat).chats.find(c=>c.id===chat).draftPreview;
  assert.ok(preview.includes('X-Amz-Signature=[已隐藏]') && !preview.includes('signed-private'),preview);
  await app.submit({chat,actor:'kbot',parts});
  while(app.snapshot(chat).busyChats.includes(chat))await new Promise(resolve=>setTimeout(resolve,5));
  const {markdown,suggestedName}=app.exportChat({chat});
  assert.doesNotMatch(markdown+suggestedName,/signed-private|title-private|body-private|chip-private/);
  assert.ok(markdown.includes(ordinary) && markdown.includes('view=ok'));
  assert.doesNotMatch(markdown,/html-private|decimal-private|hex%2Fprivate|entity-private/);
  assert.ok(markdown.includes(ordinaryMarkup));
  assert.match(markdown,/X-Amz-Signature=\[已隐藏\]&amp;view=2/);
});
