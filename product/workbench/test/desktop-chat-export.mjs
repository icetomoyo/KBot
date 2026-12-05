import assert from 'node:assert/strict';
import {readFile,stat,writeFile} from 'node:fs/promises';
import {join} from 'node:path';

// Replace only the OS picker in the harness process. The real main/Host IPC and disk write still run.
export async function dialogFixture(root) {
  const entry=join(root,'export-dialog.cjs');
  const destination=join(root,'会话.md');
  const main=new URL('../desktop/main.mjs',import.meta.url).href;
  await writeFile(entry,`
    const {dialog}=require('electron');
    let count=0;
    dialog.showSaveDialog=async (_win,options)=>{
      require('node:assert/strict').match(options.defaultPath,/\\.md$/);
      return ++count===1 ? {canceled:true} : {canceled:false,filePath:${JSON.stringify(destination)}};
    };
    import(${JSON.stringify(main)});
  `);
  return entry;
}

export async function verify(ev,until,root) {
  const click=selector=>ev('document.querySelector('+JSON.stringify(selector)+').click()');
  const destination=join(root,'会话.md');
  const id=await ev('window.kbot.call("saveBot",{name:"会议整理员"})');
  await until(()=>ev('!!document.getElementById("chat-'+id+'")'),'同事未显示');
  await ev.screen(true);
  await click('#headerMore');
  await click('#readMenu');
  assert.ok(await ev('document.querySelector("#readingMenu:popover-open #exportChat")?.checkVisibility()'),'阅读菜单缺少导出入口');
  await click('#exportChat');
  assert.equal(await ev('document.querySelector("#modal[open] input[name=includeWorklog]").checked'),false);
  await click('#save');
  await until(()=>ev('!document.querySelector("#modal").open'),'取消保存后仍显示选项');
  assert.ok(!await ev('document.querySelector("#notice").textContent.includes("已导出")'));
  await assert.rejects(stat(destination),{code:'ENOENT'});
  await ev.screen(false);
  await ev('document.getElementById("chat-'+id+'").dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,cancelable:true}))');
  await ev('[...document.querySelectorAll("#chatListMenu:popover-open button")].find(b=>b.textContent==="导出对话（Markdown）…").click()');
  await click('input[name=includeWorklog]');
  await click('#save');
  await until(()=>ev('document.querySelector("#notice").textContent.includes('+JSON.stringify(destination)+')'),'未提示保存路径');
  assert.match(await readFile(destination,'utf8'),/^# 会议整理员\s/m);
  assert.equal(await ev('document.querySelector("#speaker").dataset.chat'),'kbot');
}
