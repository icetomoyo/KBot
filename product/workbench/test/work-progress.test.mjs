import test from 'node:test';
import assert from 'node:assert/strict';
import { progressForReplies } from '../desktop/work-progress.js';

test('legacy folding respects chat, user-turn, linked-delivery and explicit progress boundaries', () => {
  const dm = {id:'researcher',kind:'direct'};
  const messages = ['user',dm.id,dm.id,'user',dm.id,dm.id].map((author,i)=>({seq:i+1,author}));
  const activity = {seq:6,kind:'activity',ref:JSON.stringify([{label:'读取网页',status:'已完成'}])};
  const fold = (chat,links) => progressForReplies(chat,messages,links).get(6);
  assert.deepEqual(fold(dm,[activity]),{notes:[5],legacy:true});
  assert.equal(fold({...dm,kind:'group'},[activity]),undefined);
  assert.equal(fold(dm,[activity,{seq:5,kind:'files',ref:'report.md'}]),undefined);
  assert.equal(fold(dm,[{...activity,ref:JSON.stringify([{tool:'web_fetch',label:'读取网页'}])}]),undefined);
  const explicit = {notes:[],thinking:true};
  assert.deepEqual(fold(dm,[activity,{seq:6,kind:'progress',ref:JSON.stringify(explicit)}]),explicit);
});
