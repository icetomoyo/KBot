import assert from 'node:assert/strict';

const prompt='请用答题卡确认本次巡检范围。';
const question='本次先做哪一步？';
const scope='是否指定额外范围？';

export function questionReply(latest, user, tool) {
  if(typeof user==='string' && user.includes('职责目标：桌面标签巡检')){
    return latest.role==='tool'?{content:'巡检结束，规则建议已登记。'}:tool('duty_submit_suggestion',{
      topic:'巡检规则',body:'有两处仓库只有未跟踪文件。',question:'下一轮使用哪条巡检规则？',
      options:[{label:'起草新规则',value:'draft',effect:'continue'},{label:'维持现状',value:'keep',effect:'close'}],
    });
  }
  if(typeof user!=='string' || !user.endsWith(prompt))return;
  if(latest.role==='tool'){
    if(!latest.content.startsWith('{'))return {content:'问答工具未完成：'+latest.content};
    const result=JSON.parse(latest.content);
    return {content:result.answers?.[question]==='verify-tags' && result.unanswered?.includes(scope)
      ? '已收到核对标签的选择，范围未指定。' : '收到的答案与选择不符。'};
  }
  return tool('ask_user_question',{questions:[
    {question,header:'巡检步骤',options:[{label:'先核对标签',value:'verify-tags'},{label:'跳过本次巡检',value:'skip-run'}],allow_custom_input:false},
    {question:scope,header:'额外范围',options:[{label:'只查当前分支',value:'current'}],allow_custom_input:true},
  ]});
}

export async function verifyQuestions(ev,until,baseUrl) {
  const api=(op,args)=>ev('window.kbot.call('+JSON.stringify(op)+','+JSON.stringify(args)+')');
  const connection=await api('saveConnection',{name:'桌面问答回环',protocol:'openai',baseUrl,model:'question-fixture',apiKey:'fixture-ask-key'});
  const bot=await api('saveBot',{name:'问答验收员',model:'question-fixture',connection});
  const open=async id=>until(()=>ev('(()=>{const e=document.getElementById('+JSON.stringify(id)+');if(!e?.getClientRects().length)return false;e.click();return true})()'),'无法打开 '+id);
  const button=async label=>until(()=>ev('(()=>{const b=[...document.querySelectorAll("#userQuestions button")].find(e=>e.textContent.includes('+JSON.stringify(label)+')&&!e.disabled&&e.getClientRects().length);if(!b)return false;b.click();return true})()'),'找不到可用的「'+label+'」');
  await open('chat-'+bot);
  const duty=await api('createDuty',{bot,chat:bot,kind:'timer',seconds:3600,goal:'桌面标签巡检'});
  await api('runDuty',duty);
  await api('submit',{chat:bot,text:prompt});
  await until(()=>ev('document.querySelectorAll("#userQuestions nav button").length===2'),'前台问题与后台建议未并存').catch(async error=>{
    const s=await api('snapshot',bot);
    throw Error(error.message+JSON.stringify({questions:s.questions.length,forms:s.suggestions.filter(p=>p.form).length,
      pending:s.pending.map(p=>p.label),dock:await ev('document.querySelector("#userQuestions").innerText'),last:s.messages.at(-1)?.body}));
  });
  await button('巡检步骤');
  await until(()=>ev('document.querySelector("#userQuestions")?.innerText.includes('+JSON.stringify(question)+')'),'私聊未收到原生题组');
  const first=(await api('snapshot',bot)).questions[0];
  assert.ok(first.runId && first.sessionId);
  await ev.capture('ask-user-private');
  assert.equal(await ev('document.querySelectorAll("#userQuestions input:checked").length'),0);
  await ev('document.querySelector("#userQuestions input[type=radio]").click()');
  await button('下一题');
  await until(()=>ev('document.querySelector("#userQuestions").innerText.includes('+JSON.stringify(scope)+')'),'第二题未显示');
  await button('巡检规则');
  await ev('document.querySelectorAll("#userQuestions input[type=radio]")[1].click()');
  await button('提交决定');
  await until(async()=>{
    const s=await api('snapshot',bot);
    return s.questions[0]?.id===first.id && !s.suggestions.some(p=>p.duty===duty) && !s.queue.length;
  },'结案影响了另一道待答题或启动了续办');
  await open('openTeamCenter');
  await until(()=>ev('(()=>{const button=document.querySelector("#teamCenter [data-kind=question] [data-action=answer]");if(!button?.getClientRects().length)return false;button.click();return true})()'),'总控无法定位原题');
  await until(()=>ev('document.querySelector("#userQuestions").getClientRects().length && document.querySelector("#userQuestions").innerText.includes('+JSON.stringify(scope)+')'),'返回后没有保留题号');
  await button('上一题');
  assert.equal(await ev('document.querySelector("#userQuestions input[type=radio]").checked'),true);
  await button('下一题');
  // Explicitly skip the last question when the dock offers a separate skip step.
  await ev('(()=>{const skip=[...document.querySelectorAll("#userQuestions button")].find(b=>b.textContent==="跳过此题");skip?.click()})()');
  await button('提交已答项');
  await until(async()=>{
    const snapshot=await api('snapshot',bot);
    return !snapshot.questions.length && snapshot.messages.some(m=>m.body==='已收到核对标签的选择，范围未指定。');
  },'原 Run 没有收到具体选项和未答项');
  const snapshot=await api('snapshot',bot);
  assert.ok(snapshot.messages.some(m=>m.author==='system' && m.body.includes('先核对标签')));
}
