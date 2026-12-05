import assert from 'node:assert/strict';
import {test} from 'node:test';
import {workReactions} from '../desktop/work-reactions.js';

test('only new committed outcomes for the visible chat and message play once',()=>{
  const reactions=workReactions();
  const snapshot={busyChats:[],pending:[],messages:[{seq:4}],duties:[]};
  const outcome={chat:'a',bot:'writer',seq:4,turnId:'r1',result:'finished'};
  const seen=[];
  const render=()=>reactions.render(snapshot,null,(...args)=>seen.push(args));
  reactions.switchTo('a');
  reactions.record(outcome);
  render();
  reactions.record(outcome);
  render();
  reactions.record({...outcome,seq:2});
  render();
  reactions.switchTo('b');
  reactions.record(outcome);
  render();
  assert.deepEqual(seen,[['writer','finished',4]]);
});
