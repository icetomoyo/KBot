import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {readFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {basename,join,resolve} from 'node:path';

// Opt-in packaged desktop check. Only this generated bulletin is sent to the provider.
export async function verifyResearchDuty({ev,root,call,snap,into,wait,connection}) {
  const code=randomUUID().slice(0,8);
  const bulletin='以下为库存清点流水。末尾有最终核验码。\n'+
    Array.from({length:2200},(_,i)=>'记录 '+i+'：入库记录已核对，单项不构成最终验收。').join('\n')+
    '\n最终核验码：'+code+'。';
  const server=createServer((req,res)=>{res.writeHead(200,{'content-type':'text/plain; charset=utf-8'});res.end(bulletin);});
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  try {
    const bot='kbot', file='巡检报告.md', path=join(root,'bots',bot,'workspace',file);
    await call('saveBot',{id:bot,name:'巡检员',role:'核验库存公告的最终核验码。',connection,model:'deepseek-flash',mode:'ask-on-write'});
    await into(bot);
    const duty=await call('createDuty',{chat:bot,bot,kind:'timer',seconds:86400,
      goal:'核对 http://127.0.0.1:'+server.address().port+'/bulletin 公告末尾的最终核验码。用网页读取和关键词检索，首次把来源和核验码写入工作区的'+file+'，私聊简短报出核验码。若本职责已有相同核验码的交付且公告未变，则静默结束。'});
    for(const iteration of [1,2]){
      await ev('window.dutyTestResult=null;window.kbot.call("runDuty",'+JSON.stringify(duty)+').then(()=>window.dutyTestResult="完成",e=>window.dutyTestResult=e.message);0');
      await wait(async()=>{
        const s=await snap(bot);
        for(const p of s.pending) {
          const target=p.detail?.target || '';
          const allow=p.detail?.action==='写入文件' && resolve(join(root,'bots',bot,'workspace'),target)===path;
          await call('decide',{chat:bot,id:p.id,allow});
        }
        return !!await ev('window.dutyTestResult');
      },'职责执行');
      assert.equal(await ev('window.dutyTestResult'),'完成');
      const s=await snap(bot);
      const replies=s.messages.filter(m=>m.author===bot);
      assert.equal(replies.length,1);
      assert.ok(replies[0].body.includes(code) && replies[0].body.length<1200);
      assert.ok((await readFile(path,'utf8')).includes(code));
      const steps=JSON.parse(s.replyLinks.find(l=>l.kind==='activity' && l.seq===replies[0].seq).ref);
      assert.ok(steps.some(step=>step.tool==='web_fetch' && step.source?.endsWith('/bulletin')));
      assert.ok(steps.some(step=>step.tool==='write_file' && step.status==='已完成'));
      assert.ok(s.replyLinks.some(l=>l.kind==='files' && basename(l.ref)===file));
      const last=(await call('teamOverview')).recentWork.find(row=>row.origin==='duty');
      assert.equal(last.state,iteration===1?'已回复':'静默结束');
      console.log(JSON.stringify({iteration,state:last.state,sourceBytes:Buffer.byteLength(bulletin),replyChars:replies[0].body.length,
        steps:steps.map(step=>step.tool)}));
    }
  } finally {server.closeAllConnections();await new Promise(done=>server.close(done));}
}
