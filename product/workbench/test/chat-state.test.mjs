import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {composerDrafts} from '../desktop/composer-drafts.js';
import {workbench} from '../core/workbench.mjs';

test('发送回执保留下一条草稿；失败恢复原附件，过期快照不会恢复已发送内容',async()=>{
  const writes=[];
  const drafts=composerDrafts(async(_,input)=>writes.push(input),assert.fail);
  const chat={id:'group',draftEpoch:3}, image={kind:'image',value:'图.png'};
  drafts.restore(chat);
  drafts.update(chat.id,['核对',image],'author');
  const first=drafts.beginSend(chat.id);
  assert.deepEqual(drafts.get(chat.id).parts,[]);
  drafts.update(chat.id,['核对第二项'],'reviewer');
  drafts.finishSend(chat.id,first,true);
  assert.deepEqual(drafts.restore(chat,first),{parts:['核对第二项'],speaker:'reviewer',epoch:4});
  const second=drafts.beginSend(chat.id);
  drafts.update(chat.id,[image],'');
  await drafts.flush();
  drafts.finishSend(chat.id,second,false);
  assert.deepEqual(drafts.get(chat.id),{parts:['核对第二项','\n',image],speaker:'reviewer',epoch:4});
  await drafts.flush();
  assert.deepEqual(writes.at(-1).parts,drafts.get(chat.id).parts);
  const cleared=drafts.beginSend(chat.id);
  drafts.forget(chat.id);
  drafts.finishSend(chat.id,cleared,false);
  assert.equal(drafts.get(chat.id),undefined);
});

async function profile(t) {
  const root=await mkdtemp(join(tmpdir(),'kbot-chat-state-'));
  const key='fixture-secret-587';
  const open=()=>workbench({root,engine:{listProviders:()=>[],runTurn:async()=>'新的结果 '+key}});
  let app=open();
  app.saveConnection({name:'测试',model:'stub',protocol:'openai',baseUrl:'http://localhost',apiKey:key});
  t.after(async()=>{await app.close();await rm(root,{recursive:true,force:true});});
  return {root,key,get app(){return app;},async reopen(seed){
    await app.close();
    if(seed){
      const db=new DatabaseSync(join(root,'workbench.sqlite'));
      try{seed(db);}finally{db.close();}
    }
    app=open();
  }};
}
test('迁移仅标记当时可见的历史为已读；后台新回复、手动标记和部分已读游标跨重启保留',async t=>{
  const p=await profile(t),id=p.app.saveBot({name:'同事'});
  const row=()=>p.app.snapshot().chats.find(c=>c.id===id);
  await p.reopen(db=>{
    db.exec('DROP TABLE IF EXISTS chat_read_state');
    db.prepare("INSERT INTO messages(chat,author,body,stamp) VALUES(?,?,?,1)").run(id,id,'历史回复');
  });
  assert.equal(row().unreadCount,0);
  assert.equal(row().lastMessagePreview,'历史回复');
  await p.app.run({chat:id,text:'请给我结果'});
  const reply=p.app.snapshot(id).messages.at(-1).seq;
  assert.equal(row().unreadCount,1);
  assert.match(row().lastMessagePreview,/新的结果/);
  assert.ok(!row().lastMessagePreview.includes(p.key));
  p.app.markChatRead({chat:id,seq:reply-1});
  assert.equal(row().unreadCount,1);
  p.app.markChatRead({chat:id});
  p.app.markChatRead({chat:id,unread:true});
  await p.reopen(db=>{
    const hidden=db.prepare("INSERT INTO messages(chat,author,body,stamp) VALUES(?,?,?,?)").run(id,id,'分支中隐藏',Date.now()+10000);
    db.prepare('INSERT INTO abandoned_branch_rows VALUES(?)').run(hidden.lastInsertRowid);
  });
  assert.equal(row().unreadCount,0);
  assert.equal(row().markedUnread,true);
  assert.match(row().lastMessagePreview,/新的结果/);
  p.app.markChatRead({chat:id,seq:1});
  assert.equal(row().markedUnread,false);
  assert.equal(row().unreadCount,0);
  await p.app.run({chat:id,text:'再来一次'});
  await p.reopen();
  assert.equal(row().unreadCount,1);
});
test('草稿保留原引用和群接单人，侧栏仅给摘要；发送和清空使旧保存失效',async t=>{
  const p=await profile(t),bot=p.app.saveBot({name:'作者'});
  const chat=p.app.createGroup({title:'群',members:[bot,'kbot']});
  const file=join(p.root,'我的目录','工作.txt');
  const image={kind:'image',value:'示意图',label:'示意图',sourcePath:join(p.root,'示意图.png'),
    data:'iVBORw0KGgo=',thumb:'data:image/jpeg;base64,/9j/'};
  const parts=['请核对 '+p.key+' ',{kind:'file',label:'工作.txt',value:file},
    {kind:'bot',value:bot,label:'作者'},image];
  const row=()=>p.app.snapshot().chats.find(c=>c.id===chat);
  p.app.saveDraft({chat,parts,speaker:bot});
  await p.reopen();
  assert.equal(row().hasDraft,true);
  assert.match(row().draftPreview,/请核对/);
  assert.ok(!row().draftPreview.includes(p.root) && !row().draftPreview.includes(p.key));
  assert.equal(p.app.snapshot().drafts[chat],undefined);
  const draft=p.app.snapshot(chat).drafts[chat];
  assert.equal(draft.speaker,bot);
  assert.deepEqual(draft.parts,['请核对 [已隐藏] ',...parts.slice(1)]);
  const epoch=row().draftEpoch;
  await p.app.submit({chat,actor:bot,text:'发出'});
  p.app.saveDraft({chat,parts,speaker:bot,epoch});
  assert.equal(p.app.snapshot(chat).drafts[chat],undefined);
  while(p.app.snapshot(chat).busyChats.length) await new Promise(resolve=>setTimeout(resolve,10));
  p.app.saveDraft({chat,parts:[],speaker:bot});
  assert.equal(row().hasDraft,false);
  assert.equal(p.app.snapshot(chat).drafts[chat].speaker,bot);
  const beforeClear=row().draftEpoch;
  await p.app.clearChat(chat);
  p.app.saveDraft({chat,parts,epoch:beforeClear});
  assert.equal(p.app.snapshot(chat).drafts[chat],undefined);
  assert.equal(row().unreadCount,0);
  assert.equal(row().lastMessageAt,null);
});
test('单会话草稿图片合计有上限，重开提示被省略的图片，其他内容仍可恢复',async t=>{
  const p=await profile(t),chat='kbot';
  const image={kind:'image',value:'图',label:'图',thumb:'data:image/jpeg;base64,/9j/',
    data:'iVBORw0KGgoA'+'A'.repeat(3*1024*1024)};
  p.app.saveDraft({chat,parts:[image,'保留文字',image]});
  await p.reopen();
  const {parts,omittedImages}=p.app.snapshot().drafts.kbot;
  assert.equal(omittedImages,1);
  assert.deepEqual(parts,[image,'保留文字']);
  p.app.saveDraft({chat,parts:[{...image,data:image.data+image.data}]});
  assert.equal(p.app.snapshot().drafts.kbot.omittedImages,1);
  assert.ok(p.app.snapshot().chats.find(c=>c.id===chat).hasDraft);
  p.app.saveDraft({chat,parts:[]});
  assert.equal(p.app.snapshot().drafts.kbot,undefined);
});
test('用户直接发言一并清除旧草稿，群删除和归档同事永久删除不会留下草稿',async t=>{
  const p=await profile(t),bot=p.app.saveBot({name:'专员'});
  const room=p.app.createGroup({title:'临时组',members:[bot]});
  p.app.saveDraft({chat:room,parts:['草稿']});
  await p.app.run({chat:room,actor:bot,text:'出发'});
  assert.equal(p.app.snapshot(room).drafts[room],undefined);
  for(const chat of [room,bot])p.app.saveDraft({chat,parts:['留存']});
  await p.app.deleteGroup(room);
  await p.app.archiveBot(bot);
  await p.app.deleteBot({id:bot});
  for(const chat of [room,bot])assert.equal(p.app.snapshot(chat).drafts[chat],undefined);
});
