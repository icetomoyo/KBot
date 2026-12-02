import {appendFileSync,existsSync,readFileSync} from 'node:fs';
import {basename} from 'node:path';
import {createHash} from 'node:crypto';

// Opt-in only, in the actual Node Host. Do not retain request bodies or keys.
if(process.env.KBOT_TEAM_METER && basename(process.argv[1] || '')==='host.mjs') {
  const file=process.env.KBOT_TEAM_METER, original=globalThis.fetch;
  const closing=['closing','exhibit'].includes(process.env.KBOT_LIVE_CASE);
  const teamSuite=process.env.KBOT_LIVE_CASE==='team-operations';
  const maxRequests=closing ? 12 : teamSuite && !process.env.KBOT_TEAM_CASE ? 100 : 40;
  const previous=existsSync(file)?readFileSync(file,'utf8').trim().split('\n').filter(Boolean).map(JSON.parse):[];
  let count=previous.filter(r=>r.event==='request').length, start=previous[0]?.at;
  const log=record=>appendFileSync(file,JSON.stringify({at:Date.now(),...record})+'\n');
  if(teamSuite) {
    if(!process.permission || process.permission.has('child') || process.permission.has('fs.read',process.env.KBOT_TEAM_BLOCKED_DIR))
      throw Error('实测 Host 缺少档案与命令隔离');
    log({event:'host_ready',restricted:true});
  }
  globalThis.fetch=async(url,init)=>{
    if(new URL(url).origin!=='https://api.deepseek.com') throw Error('本次验收仅连接指定模型服务');
    start??=Date.now();
    const left=start+(closing?5:12)*60_000-Date.now();
    if(count>=maxRequests || left<=0) throw Error('本次桌面实测已到上限');
    const body=JSON.parse(init.body), id=++count;
    const history=JSON.stringify(body.messages);
    log({event:'request',id,model:body.model,hash:createHash('sha256').update(history).digest('hex'),
      ...(process.env.KBOT_LIVE_CASE==='assignment-scope' && {privateDraftInContext:history.includes('Q7K9-private')}),
      hasOriginalSheet:history.includes('HT-A38'),hasLoadSheet:history.includes('HT-B51'),hasSiteNotice:history.includes('HT-C79')});
    const signal=AbortSignal.any([init.signal,AbortSignal.timeout(left)].filter(Boolean));
    const response=await original(url,{...init,signal});
    log({event:'response',id,status:response.status});return response;
  };
}
