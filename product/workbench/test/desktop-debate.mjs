import assert from 'node:assert/strict';

// Loopback provider only. Each answer depends on the opinions that reached the
// speaker's SDK request, so outputting four unrelated messages cannot pass.
export function debateFixture() {
  const goal='请交付协调员与现场核查员用两轮辩论决定是否全部放行，最后总结双方共识与未决事项。';
  const statements=['按进度建议全部放行。','反证：仓单记录六台，签收记录只有四台。我只同意先放行四台。',
    '我修订原主张，同意先放行四台。余下两台是否明天补签仍需核实。',
    '双方共识：先放行已签收的四台。待核事实：另两台补签日期尚未明确。'];
  let speakers;
  const calls=[];
  function reply(body,history) {
    if (!speakers) return;
    const data=JSON.stringify(history);
    if (!data.includes(goal)) return;
    if (history.some(m=>m.role==='system' && JSON.stringify(m.content).includes('为当前群'))) {
      calls.push('选人');
      return {content:JSON.stringify({members:speakers,discussion:true,debateRounds:2})};
    }
    calls.push(body.model);
    const index=body.model==='debate-delivery'
      ? (data.includes(statements[1]) ? 2 : 0)
      : (data.includes(statements[2]) ? 3 : data.includes(statements[0]) ? 1 : -1);
    if(body.model==='debate-judge') {
      const keys=[...data.matchAll(/本议题发言 #(\d+) · (现场核查员|交付协调员)/g)];
      const reference=n=>keys[n][1]+'.1';
      return {content:JSON.stringify({result:'先放行已签收的四台。',agreed:[{claim:'先放行四台',refs:[reference(3),reference(2)]}],disputed:[],pending:['另两台补签日期尚未明确'],proposed:[]})};
    }
    return {content:statements[index] || '未收到上一位同事的发言'};
  }
  async function verify(ev,until,baseUrl) {
    const call=(op,arg)=>ev('window.kbot.call('+JSON.stringify(op)+','+JSON.stringify(arg)+')');
    speakers=[];
    for(const [name,model] of [['交付协调员','debate-delivery'],['现场核查员','debate-check']]) {
      const connection=await call('saveConnection',{name:model,protocol:'openai',baseUrl,model,apiKey:'fixture-debate'});
      speakers.push(await call('saveBot',{name,model,connection,mode:'full-access'}));
    }
    const connection=await call('saveConnection',{name:'中立裁判',protocol:'openai',baseUrl,model:'debate-judge',apiKey:'fixture-debate'});
    const judge=await call('saveBot',{name:'中立裁判',connection,model:'debate-judge',mode:'ask-on-write'});
    const group=await call('createGroup',{title:'放行讨论群',members:[judge,...speakers],owner:judge});
    const button=JSON.stringify('chat-'+group);
    await until(()=>ev('!!document.getElementById('+button+')'),'群聊未出现');
    await ev('document.getElementById('+button+').click()');
    await until(()=>ev('document.querySelector("#speaker").dataset.chat === '+JSON.stringify(group)),'未打开讨论群');
    await ev('document.querySelector("#input").focus()');
    await ev.typeText(goal);
    await ev.press('Enter');
    await until(async()=> (await call('snapshot',group)).messages.length>=6,'两轮辩论及中立裁判发言未落盘');
    await until(()=>ev('document.querySelector("#thread .message:last-child .message-body")?.textContent.includes('+JSON.stringify('另两台补签日期尚未明确')+')'),'原群未显示双方的定版意见');
    const {messages,replyLinks}=await call('snapshot',group);
    assert.deepEqual(messages.map(m=>m.author),['user',...speakers,...speakers,judge]);
    assert.deepEqual(messages.slice(0,4).map(m=>m.body),[goal,...statements.slice(0,3)]);
    assert.match(messages.at(-1).body,/现场核查员「.*」；交付协调员「/);
    const routes=replyLinks.filter(r=>r.kind==='progress').map(r=>JSON.parse(r.ref).route);
    assert.deepEqual(routes.map(r=>r.round),[1,1,2,2,2]);
    assert.deepEqual(calls,['选人','debate-delivery','debate-check','debate-delivery','debate-check','debate-judge']);
    await ev.capture('debate-delivery-consensus','#thread');
    console.log(JSON.stringify({desktop:true,case:'放行讨论群',speakers:routes.map(r=>r.speaker),rounds:routes.map(r=>r.round),
      conclusion:messages.at(-1).body,interactiveLocalRequests:calls.length,paidRequests:0}));
  }
  return {reply,verify};
}
