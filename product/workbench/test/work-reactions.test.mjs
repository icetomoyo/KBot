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

test('忙碌时完成的同一目标在空闲后展示一次，切走会取消',()=>{
  const reactions=workReactions(), seen=[];
  const active={duties:[],pending:[],messages:[],busyChats:['a'],longGoal:{id:'g',status:'active'}};
  const done={...active,longGoal:{id:'g',status:'complete'}};
  const idle={...done,busyChats:[]};
  const show=(...args)=>seen.push(args);
  reactions.switchTo('a');
  reactions.render(done,active,show);
  assert.deepEqual(seen,[]);
  reactions.render(idle,done,show);
  reactions.render(idle,idle,show);
  assert.deepEqual(seen,[['a','celebrating']]);
});


test('旧快照不能消费刚提交的结案，多个派单允许乱序抵达',()=>{
  const reactions=workReactions(), shown=[];
  reactions.switchTo('a');
  const snapshot={duties:[],pending:[],busyChats:['a'],live:[{turnId:'r'}],messages:[]};
  const event={chat:'a',bot:'writer',seq:12,turnId:'r',result:'finished'};
  const show=(_bot,pose,seq)=>shown.push([seq,pose]);
  reactions.record(event);
  reactions.render(snapshot,null,show);
  reactions.record({...event,seq:10,result:'receiving'});
  reactions.render({...snapshot,busyChats:[],live:[],messages:[{seq:10},{seq:12}]},null,show);
  assert.deepEqual(shown,[[12,'finished'],[10,'receiving']]);
});
