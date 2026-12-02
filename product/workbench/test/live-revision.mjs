import assert from 'node:assert/strict';
import {writeFile,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

export async function verifyLiveCase(ev,root,scenario) {
  assert.ok(['closing','exhibit','duties','assignment-scope','team-operations'].includes(scenario));
  console.log(root);
  const call=(op,arg)=>ev('window.kbot.call('+JSON.stringify(op)+','+JSON.stringify(arg)+')');
  const snap=chat=>call('snapshot',chat);
  const wait=async(fn,label)=>{
    const end=Date.now()+300_000;
    while(Date.now()<end){if(await fn())return;await delay(300);}
    throw Error('等待超时：'+label);
  };
  const into=async chat=>{
    const id=chat==='kbot'?'primaryBot':'chat-'+chat;
    await wait(()=>ev('!!document.getElementById('+JSON.stringify(id)+')'),'侧栏');
    await ev('document.getElementById('+JSON.stringify(id)+').click()');
    await wait(()=>ev('document.querySelector("#speaker").dataset.chat==='+JSON.stringify(chat)),'会话');
  };
  async function send(chat,text){
    const n=(await snap(chat)).messages.length;
    await ev('document.querySelector("#input").focus()');
    await ev.typeText(text); await ev.press('Enter');
    await wait(async()=>{const s=await snap(chat);return s.messages.length>n+1&&!s.busyChats.includes(chat);},text.slice(0,20));
  }
  const connection=await call('saveConnection',{builtin:'deepseek',model:'deepseek-flash',useEnvironment:true});
  if (scenario==='team-operations') {
    const {verifyTeamOperations}=await import('./live-team-operations.mjs');
    return verifyTeamOperations({ev,root,call,snap,into,send,connection});
  }
  const add=(name,role,id)=>call('saveBot',{id,name,role,connection,model:'deepseek-flash',mode:'full-access'});
  let chat='kbot', worker;
  try {
    if(scenario==='assignment-scope'){
      const owner=await add('协调员','负责接单和安排后台协作。','kbot');
      worker=await add('资料员','依据本次委托的材料做复核。');
      await into(worker);
      await send(worker,'请创建一份仅供本私聊的 Markdown 草稿，文件名 Q7K9-private.md，正文写“内部样张”。');
      assert.ok((await snap(worker)).files.some(f=>f.path.endsWith('Q7K9-private.md')));
      const meter=async()=> (await readFile(join(root,'provider.jsonl'),'utf8')).trim().split('\n').map(JSON.parse).filter(e=>e.event==='request');
      const initial=(await meter()).length;
      chat=await call('createGroup',{title:'材料复核',members:[owner]});
      await into(chat);
      await send(chat,'请给资料员正式派一份独立的后台任务核对这个群提供的数量：每箱 5 册，共 6 箱。请他把总数量交回本群。');
      await wait(async()=> {
        const s=await snap(chat);
        return s.replyLinks.some(l=>l.kind==='assignment') && !s.busyChats.length && !s.queue.length;
      },'原群收到专员回报并完成本轮工作');
      const group=await snap(chat), receipt=group.replyLinks.find(l=>l.kind==='assignment');
      assert.match(group.messages.find(m=>m.seq===receipt.seq).body,/30|三十/);
      assert.doesNotMatch(group.messages.find(m=>m.seq===receipt.seq).body,/投递受阻|无法交回|无法回报本群/);
      const sent=(await meter()).slice(initial);
      assert.ok(sent.length>0 && sent.every(r=>r.privateDraftInContext===false),'群委托请求中出现未共享草稿');
    } else if(scenario!=='duties'){
      const exhibit=scenario==='exhibit';
      const a=await add(exhibit?'展务协调':'发运协调',exhibit?'负责展柜进场安排。':'看重及时到货，倾向在预算内保留运力。'),
        b=await add(exhibit?'现场专员':'成本专员',exhibit?'核对现场条件与未决风险。':'负责复算报价。偏好拿到仓库确认后再作有费用的承诺。');
      chat=await call('createGroup',{title:'画册发运',members:[a,b]});
      await into(chat);
      const material=exhibit ? await Promise.all(['筹展清册.txt','运输复尺.txt','周四现场通告.txt'].map(async name=>
        name+'：'+await readFile(new URL('../../../docs/execution/evidence/workbench-live-team-heting/'+name,import.meta.url),'utf8'))) : [];
      await send(chat,exhibit?'展务协调和现场专员，请用两轮讨论核对上一份展务报告，给出共识、仍有的分歧和待确认事项，不用实际预订。旧报告把“可能每侧各加 6 cm”、“两份材料都规定不拆套”写为核算依据。下面是三份完整材料：\n'+material.join('\n'):'发运协调和成本专员，请就画册运输来回讨论两轮，最后给我核算、共识、仍有的不同意见和待查事项。原始报价 Q17：“每箱 37 元，整票另加一次 9 元封签费。”预算单 B8：“本票最多 240 元，今天有 6 箱；可能再来 1 箱，未确认。”转述草稿上写“每箱加封签费，6 箱超预算”，请用原材料核对。仓库暂未确认截单时间，承运商口头说可以留位置，尚未书面说明是否收费。只讨论，不实际预订。');
      const s=await snap(chat);
      const replies=s.messages.filter(m=>[a,b].includes(m.author));
      assert.deepEqual(replies.map(m=>m.author),[a,b,a,b]);
      assert.match(replies.at(-1).body,exhibit?/10/:/231/);assert.match(replies.at(-1).body,exhibit?/9/:/268/);
      assert.match(replies.at(-1).body,/已确认的共识/);
    }else{
      await add('KBot','个人助理与团队协调','kbot');
      worker=await add('论文观察员','筛选研究论文，维护每日阅读简报。');
      const rule={chat:worker,bot:worker,kind:'schedule',frequency:'daily',time:'10:00',missed:'merge'};
      const id=await call('createDuty',{...rule,goal:'每日为我制作论文简报，保留论文链接与数据覆盖范围。'});
      await into(chat);
      await send(chat,'帮我调整论文观察员现有的每日简报：保留原来的要求，在最前面增加最有深度、最有趣、最有传播潜力、最有商业价值各一篇，再给综合最佳和理由。时间照旧，不需要现在抓取或试跑。');
      let rows=(await snap(worker)).duties;
      assert.equal(rows.length,1);assert.equal(rows[0].id,id); assert.match(rows[0].goal,/综合/);
      assert.match(rows[0].goal,/覆盖/);assert.match(rows[0].goal,/商业/);
      const other=await call('createDuty',{...rule,goal:'旧版目录巡查，只报目录数量。'});
      await send(chat,'论文观察员还有一条旧版目录巡查，只报目录数量。先暂停旧版，五项推荐日报继续。');
      rows=(await snap(worker)).duties;assert.equal(rows.find(d=>d.id===other).enabled,0);assert.equal(rows.find(d=>d.id===id).enabled,1);
      await send(chat,'我还要用那条旧版目录巡查，请恢复它。');
      assert.equal((await snap(worker)).duties.find(d=>d.id===other).enabled,1);
      await send(chat,'确定永久删除刚恢复的旧版目录巡查，只保留带推荐的日报。');
      rows=(await snap(worker)).duties;assert.deepEqual(rows.map(d=>d.id),[id]);
      await writeFile(join(root,'职责结果.json'),JSON.stringify(rows,null,2));
    }
    console.log('完成：'+scenario);
  }finally{
    const s=await snap(chat);
    await writeFile(join(root,'真实对话.md'),s.messages.map(m=>'## '+(s.bots.find(b=>b.id===m.author)?.name || m.author)+'\n\n'+m.body).join('\n\n'));
  }
}
