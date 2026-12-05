import assert from 'node:assert/strict';

export async function verify(ev,until,baseUrl,release) {
  const api=(op,arg)=>ev('window.kbot.call('+JSON.stringify(op)+','+JSON.stringify(arg)+')');
  const connection=await api('saveConnection',{name:'本地',protocol:'openai',baseUrl,model:'fixture',apiKey:'isolated-key'});
  await api('saveBot',{id:'kbot',name:'KBot',connection});
  await api('submit',{chat:'kbot',text:'请整理这次排版验收的结果。'});
  await until(()=>ev('document.querySelector("#delta")?.innerText.includes("工作台阅读体验")'),'未开始生成');
  await ev('document.querySelector("#stop").click()');
  await until(()=>ev('document.querySelector("#thread .message.system")?.innerText.includes("已取消")'),'停止后未显示回执');
  const retry='[...document.querySelectorAll("#thread .message.mine button")].find(b=>b.textContent==="重试")';
  assert.ok(await ev('!!('+retry+')?.getClientRects().length'),'中断的用户消息缺少重试按钮');
  release();
  assert.equal(await ev('(()=>{const b='+retry+';b.click();return b.disabled;})()'),true);
  await until(()=>ev('document.querySelector("#thread .message[data-actor=kbot] .message-body")?.innerText.includes("本次在桌面窗口核对")'),'重试未完成');
  assert.equal(await ev('document.querySelectorAll("#thread .message.mine").length'),1);
  assert.equal(await ev('!!document.querySelector("#thread .message.system")'),false);
  assert.equal(await ev('!!('+retry+')'),false);
}
