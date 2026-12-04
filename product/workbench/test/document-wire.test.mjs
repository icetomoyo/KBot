import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdtemp,writeFile,rm,link,unlink} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import test from 'node:test';
import {workbench} from '../core/workbench.mjs';
import * as engine from '../engines/kodax/index.mjs';
import {fixtureDocx,fixturePdf} from './document-fixtures.mjs';

test('真实供应商报文按会话挂载办公文档读取，原生误读可纠正，历史引用复验后可预览', async t=>{
  const root=await mkdtemp(join(tmpdir(),'kbot-document-wire-'));
  const doc=join(root,'核查单.docx'),pdf=join(root,'appendix.pdf');
  const secret='fixture-office-credential';
  await writeFile(doc,await fixtureDocx('参考号 DW-674；内部校验 '+secret));
  await writeFile(pdf,await fixturePdf(['Appendix PW-289']));
  const requests=[];
  let calls=[],expected='';
  const server=createServer(async(req,res)=>{
    const chunks=[]; for await (const chunk of req) chunks.push(chunk);
    const body=JSON.parse(Buffer.concat(chunks)); requests.push(body);
    const call=calls.shift();
    const answer=expected && JSON.stringify(body.messages.at(-1)).includes(expected) ? expected : '无引用';
    const delta=call?{tool_calls:[{index:0,id:'office-'+requests.length,type:'function',
      function:{name:call[0],arguments:JSON.stringify(call[1])}}]}:{content:answer};
    const frame=(delta,finish_reason)=>'data: '+JSON.stringify({choices:[{index:0,delta,finish_reason}]})+'\n\n';
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    res.end(frame(delta,null)+frame({},call?'tool_calls':'stop')+'data: [DONE]\n\n');
  });
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  const app=workbench({root,engine});
  t.after(async()=>{ await app.close(); server.closeAllConnections(); await new Promise(done=>server.close(done)); await rm(root,{recursive:true,force:true,maxRetries:5}); });
  const connection=app.saveConnection({name:'本地',protocol:'openai',model:'fixture',apiKey:secret,baseUrl:'http://127.0.0.1:'+server.address().port});
  app.saveBot({id:'kbot',name:'主同事',connection,mode:'ask-on-write'});
  const offered=r=>r.tools.some(t=>t.function.name==='read_document');
  await app.run({chat:'kbot',text:'你好'});
  assert.equal(offered(requests[0]),false);
  for (const [path,code] of [[doc,'DW-674'],[pdf,'PW-289']]) {
    const start=requests.length, last=app.snapshot().messages.at(-1).seq;
    expected=code;
    calls=[['read',{path}],['read_document',{path}]];
    app.submit({chat:'kbot',parts:['核对参考号',{kind:'file',value:path}]});
    let reply;
    for (let i=0;i<300 && !reply;i++) {
      await delay(20);
      reply=app.snapshot().messages.find(m=>m.seq>last && m.author!=='user');
    }
    assert.equal(reply?.body,code);
    assert.ok(offered(requests[start]));
    assert.match(JSON.stringify(requests[start+1].messages.at(-1)),/read_document/);
    assert.ok(!JSON.stringify(requests.slice(start)).includes(secret));
    assert.match((await app.previewDelivery({chat:'kbot',path})).text,new RegExp(code));
    assert.throws(()=>app.validatedFile({chat:'another',path}));
  }
  await app.run({chat:'kbot',text:'再核对一下'});
  assert.ok(offered(requests.at(-1)), '后续未重新引用文档的回合应继续提供相同的工具');
  await unlink(doc); await link(join(root,'auth.json'),doc);
  await assert.rejects(app.previewDelivery({chat:'kbot',path:doc}));
});
