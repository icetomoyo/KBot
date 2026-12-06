import assert from 'node:assert/strict';

export async function verify(ev,until,{baseUrl,notes,restart}) {
  const api=(op,arg)=>ev('window.kbot.call('+JSON.stringify(op)+','+JSON.stringify(arg)+')');
  const connection=await api('saveConnection',{name:'本地',protocol:'openai',baseUrl,model:'fixture',apiKey:'isolated-key'});
  const bot=await api('saveBot',{name:'值班同事',connection});
  const chat=await api('createGroup',{title:'工作组',members:['kbot',bot]});
  const row=id=>'document.getElementById('+JSON.stringify('chat-'+id)+')';
  const click=id=>ev('document.getElementById('+JSON.stringify(id)+').click()');
  const open=async id=>{
    await click(id==='kbot'?'primaryBot':'chat-'+id);
    await until(()=>ev('document.querySelector("#speaker").dataset.chat==='+JSON.stringify(id)),'未打开会话');
  };
  await until(()=>ev('!!'+row(chat)),'未显示群聊');
  await open('kbot');
  await ev(`(() => {
    const input=document.querySelector('#input'), data=new DataTransfer();
    const png=document.createElement('canvas').toDataURL().split(',')[1];
    data.items.add(new File([Uint8Array.from(atob(png),c=>c.charCodeAt(0))],'async.png',{type:'image/png'}));
    const decode=window.createImageBitmap;
    window.createImageBitmap=async blob=>{
      await new Promise(done=>window.finishPaste=done);
      window.createImageBitmap=decode;
      return decode.call(window,blob);
    };
    input.focus();
    input.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}));
  })()`);
  await until(()=>ev('typeof window.finishPaste==="function"'),'未进入图片解码');
  await open(bot);
  await ev('document.querySelector("#input").focus()');
  await ev.typeText('另一会话的草稿');
  assert.equal(await ev('document.querySelector("#send").disabled'),false,'其他会话的图片加载不应阻止发送');
  await ev('window.finishPaste();true');
  await open('kbot');
  await until(()=>ev('!!document.querySelector("#input .ref-image")'),'切换会话后图片没有归还原草稿')
    .catch(async error=>{throw Error(error.message+await ev('document.querySelector("#notice").textContent'));});
  await ev('document.querySelector("#input").replaceChildren();document.querySelector("#input").dispatchEvent(new Event("input"))');
  assert.equal(await ev('document.querySelector("#send").disabled'),true,'空白草稿显示可发送');
  await api('submit',{chat:bot,text:'预算 $500'});
  await until(()=>ev(row(bot)+'.querySelector(".chat-unread")?.textContent==="1"'),'后台回复未显示未读计数');
  assert.ok(await ev(row(bot)+'.querySelector(".chat-preview").textContent'));
  await open(bot);
  await until(()=>ev('!'+row(bot)+'.querySelector(".chat-unread:not([hidden])")'),'进入会话未自动已读');
  await ev(row(bot)+'.dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,cancelable:true}))');
  await ev('[...document.querySelectorAll("#chatListMenu button")].find(b=>b.textContent==="标为未读").click()');
  await until(()=>ev('!!'+row(bot)+'.querySelector(".chat-unread:not([hidden])")'),'手动未读未保留');
  await click('openTeamCenter');
  await until(()=>ev('document.querySelector("#workspace").hidden'),'总控未打开');
  await api('submit',{chat:bot,text:'Phase 4 edit'});
  await until(()=>ev(row(bot)+'.querySelector(".chat-unread")?.textContent==="1"'),'当前会话在总控后台时应保留未读');
  await click('returnFromTeam');
  await until(()=>ev(row(bot)+'.querySelector(".chat-unread").hidden'),'回到会话未清除未读');
  await ev('window.kbot.call("saveDraft",{chat:'+JSON.stringify(chat)+',parts:[{kind:"image",value:"图",data:"a".repeat(4194305),thumb:""}]})');
  await open(chat);
  assert.match(await ev('document.querySelector("#notice").textContent'),/4 MB/);
  await ev('const s=document.querySelector("#speaker");s.value='+JSON.stringify(bot)+';s.dispatchEvent(new Event("change"));');
  await ev('document.querySelector("#input").focus()');
  await ev.typeText('稍后提交');
  await ev.dropFiles([notes]);
  await until(()=>ev('!!document.querySelector("#input .ref-file")'),'未插入引用');
  await open('kbot');
  await until(()=>ev(row(chat)+'.querySelector(".chat-preview").textContent.includes("[草稿]")'),'侧栏未出现草稿');
  await open(chat);
  assert.equal(await ev('document.querySelector("#speaker").value'),bot);
  assert.ok(await ev('!!document.querySelector("#input .ref-file")'));
  // Quit in the same renderer task as the edit, before the input debounce fires.
  await ev('document.querySelector("#input").append("临时补充");document.querySelector("#input").dispatchEvent(new Event("input"));window.kbot.call("quit")');
  ev=await restart();
  await open(chat);
  assert.equal(await ev('document.querySelector("#speaker").value'),bot);
  assert.equal(await ev('document.querySelector("#input .ref-file").dataset.reference'),notes);
  assert.match(await ev('document.querySelector("#input").textContent'),/临时补充/);
  await click('send');
  await until(async()=>!(await api('snapshot',chat)).drafts[chat],'已发送的草稿未清除');
  await until(()=>ev('!document.querySelector("#input").textContent'),'输入框仍保留已发送内容');
  await open('kbot');
  await ev('document.querySelector("#input").focus()');
  await ev.typeText('即将清空');
  await ev('document.querySelector("#primaryBot").dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,cancelable:true}))');
  await ev('[...document.querySelectorAll("#chatListMenu button")].find(b=>b.textContent==="清空当前对话").click()');
  await click('save');
  await until(()=>ev('!document.querySelector("#input").textContent'),'清空对话后输入框仍有草稿');
  await open(bot);await open('kbot');
  assert.equal((await api('snapshot','kbot')).drafts.kbot,undefined);
}
