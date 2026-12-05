import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {workbench} from '../core/workbench.mjs';

async function profile(t) {
  const root=await mkdtemp(join(tmpdir(),'kbot-pins-'));
  let app;
  const open=()=>app=workbench({root,engine:{listProviders:()=>[],runTurn:async()=>'收到'}});
  t.after(async()=>{await app?.close();await rm(root,{recursive:true,force:true});});
  return {root,open,pins:()=>app.snapshot().chats.filter(chat=>chat.pinned).map(chat=>chat.id)};
}

test('升级旧置顶列表保留最近可见消息和创建顺序，后续活动与重开不改变顺序',async t=>{
  const {root,open,pins}=await profile(t);
  let app=open();
  const first=app.saveBot({name:'甲'}),second=app.saveBot({name:'乙'}),third=app.saveBot({name:'丙'});
  await app.close();
  const db=new DatabaseSync(join(root,'workbench.sqlite'));
  try {
    db.exec('DROP TABLE pinned_chats; CREATE TABLE pinned_chats(chat TEXT PRIMARY KEY REFERENCES chats(id) ON DELETE CASCADE)');
    for(const id of [second,first,third]) db.prepare('INSERT INTO pinned_chats(chat) VALUES(?)').run(id);
    db.prepare("INSERT INTO messages(chat,author,body,stamp) VALUES(?,'user','已有记录',1)").run(first);
  } finally {db.close();}
  app=open();
  assert.deepEqual(pins(),[first,third,second]);
  await app.clearChat(first);
  assert.deepEqual(pins(),[first,third,second]);
  await app.close();app=open();
  assert.deepEqual(pins(),[first,third,second]);
});

test('置顶默认在首位，定点置顶、取消与手工排序可在重开后保留',async t=>{
  const {open,pins}=await profile(t);
  let app=open();
  const a=app.saveBot({name:'甲'}),b=app.saveBot({name:'乙'}),g=app.createGroup({title:'群',members:[a,b]});
  for(const id of [b,a]) app.setChatPinned({id,pinned:true});
  app.setChatPinned({id:g,pinned:true,index:1});
  app.setChatPinned({id:b,pinned:true});
  assert.deepEqual(pins(),[a,g,b]);
  app.reorderPinnedChats([g,b,a]);
  app.setChatPinned({id:b,pinned:false});
  await app.close();app=open();
  assert.deepEqual(pins(),[g,a]);
});

test('拒绝非法插入位和不完整、重复、过期的重排序，保留现有置顶项',async t=>{
  const {open,pins}=await profile(t);
  const app=open();
  const a=app.saveBot({name:'甲'}),b=app.saveBot({name:'乙'}),c=app.saveBot({name:'丙'}),d=app.saveBot({name:'丁'});
  for(const id of [b,a,d]) app.setChatPinned({id,pinned:true});
  await app.archiveBot(d);
  for(const ids of [[a],[a,a],[a,c],[b,'kbot'],[b,'失效'],[a,d],null])
    assert.throws(()=>app.reorderPinnedChats(ids),/置顶/);
  for(const index of [-1,3,1.5]) assert.throws(()=>app.setChatPinned({id:c,pinned:true,index}),/位置/);
  for(const id of ['kbot',d,'失效']) assert.throws(()=>app.setChatPinned({id,pinned:true}));
  assert.deepEqual(pins(),[a,b]);
});
