import assert from 'node:assert/strict';
import {workbench} from '../core/workbench.mjs';

export async function seed(root) {
  const app=workbench({root,engine:{listProviders:()=>[],runTurn:async turn=>turn.lightweight
    ? JSON.stringify({members:JSON.parse(turn.messages[0].content).fixed,discussion:false}) : '校对完成'}});
  try {
    await app.ready;
    app.saveConnection({name:'测试',protocol:'openai',baseUrl:'http://localhost',model:'stub',apiKey:'fixture'});
    const id=app.saveBot({name:'校对员',role:'校对稿件',mode:'full-access'});
    const group=app.createGroup({title:'编务',members:[id,'kbot'],owner:id,charter:'请校对员核对群公告'});
    await app.createDuty({bot:id,chat:group,goal:'校对'});
    await app.run({chat:id,text:'旧稿'});
    await app.run({chat:group,actor:id,text:'请检查'});
    await app.archiveBot(id);
    return {id,group};
  } finally {await app.close();}
}

export async function verify(ev,until,{id,group}) {
  const click=selector=>ev('document.querySelector('+JSON.stringify(selector)+').click()');
  const visible=selector=>ev('!!document.querySelector('+JSON.stringify(selector)+')?.getClientRects().length');
  const button=label=>'[...document.querySelectorAll("#panel button")].find(b=>b.textContent.includes('+JSON.stringify(label)+'))';
  const openArchive=async()=>{
    await until(()=>visible('#restore'),'归档入口未显示');
    await click('#restore');
    await until(()=>ev(button('查看记录')+'?.getClientRects().length'),'归档面板缺少查看记录');
  };
  await openArchive();
  const panel=await ev('document.querySelector("#panel").innerText');
  for(const expected of ['校对稿件','归档','2 条','工作区']) assert.ok(panel.includes(expected),panel);
  await ev(button('查看记录')+'.click()');
  await until(()=>visible('#archivedChatHint'),'缺少只读提示');
  assert.equal(await visible('#composer'),false);
  assert.match(await ev('document.querySelector("#thread").innerText'),/旧稿/);
  await click('#restoreCurrentBot');
  await until(()=>visible('#modal[open]'),'恢复后缺少提示');
  const receipt=await ev('document.querySelector("#modal").innerText');
  assert.match(receipt,/1 项长期职责/);
  assert.match(receipt,/编务/);
  await click('#save');
  await until(()=>visible('#composer'),'恢复后未打开可输入的私聊');
  await ev('window.kbot.call("archiveBot",'+JSON.stringify(id)+')');
  await openArchive();
  await ev(button('永久删除')+'.click()');
  assert.equal(await ev('document.querySelector("#modal input[type=checkbox]").checked'),false);
  await click('#closeDialog');
  await ev(button('永久删除')+'.click()');
  await click('#save');
  await until(async()=>!(await visible('#restore')) && !(await visible('#modal[open]')),'永久删除后没有关闭空归档面板');
  await click('#chat-'+group);
  await until(()=>ev('document.querySelector("#thread").innerText.includes("校对完成")'),'群历史缺失');
  const author=JSON.stringify('#thread [data-actor="'+id+'"] small');
  assert.match(await ev('document.querySelector('+author+').innerText'),/校对员/);
  assert.match(await ev('document.querySelector("#thread .message.system:last-child").innerText'),/校对员.*KBot/);
  assert.match(await ev('document.querySelector("#head .group-charter").textContent'),/校对员/);
}
