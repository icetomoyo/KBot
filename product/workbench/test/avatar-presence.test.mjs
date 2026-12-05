import test from 'node:test';
import assert from 'node:assert/strict';
import {avatarPresence} from '../desktop/avatar-presence.js';

function scene(t, random = () => 0.9) {
  t.mock.timers.enable({apis:['setTimeout','Date']});
  const face = {pose:'idle', playing:true, setExpression(pose){this.pose=pose;},
    clearExpression(){this.pose='idle';}, update({playing}){this.playing=playing;}};
  const presence = avatarPresence({random});
  presence.bind(face);
  return {face,presence,tick:ms=>t.mock.timers.tick(ms)};
}
test('私聊输入和中文合成期间持续倾听，工作开始抢占反馈', t=>{
  const {face,presence,tick}=scene(t);
  presence.input(true); tick(3500); assert.equal(face.pose,'listening');
  presence.input(false); tick(2001); assert.equal(face.pose,'idle');
  presence.input(false); presence.bind(null); assert.equal(face.pose,'idle');
  presence.input(false); assert.equal(face.pose,'idle');
});

test('拖入后取消、成功接收与切会话分别收尾',t=>{
  const {face,presence,tick}=scene(t);
  presence.drag(true);assert.equal(face.pose,'uploading');
  presence.drag(false);assert.equal(face.pose,'idle');
  presence.drag(true);presence.received();tick(300);assert.equal(face.pose,'receiving');
  presence.bind(null);tick(2000);assert.equal(face.pose,'idle');
});
test('静置、犯困、睡眠可复现，输入唤醒，离开后停止调度',t=>{
  const {face,presence,tick}=scene(t,()=>0);
  tick(30000);assert.equal(face.playing,false);
  tick(150000);assert.equal(face.pose,'drowsy');
  tick(120000);assert.equal(face.pose,'sleeping');
  presence.input(false);assert.equal(face.playing,true);assert.equal(face.pose,'waking');
  tick(350);assert.equal(face.pose,'listening');
  presence.bind(null);tick(600000);assert.equal(face.pose,'idle');assert.equal(face.playing,true);
});

test('悬停反馈让位给中文合成和文件拖入',t=>{
  const {presence,face}=scene(t);
  presence.input(true);
  presence.attention('curious');
  assert.equal(face.pose,'listening');
  presence.drag(true);
  presence.attention('happy');
  assert.equal(face.pose,'uploading');
  presence.drag(false);
  presence.input(false);
  presence.reset();
  presence.attention('happy');
  assert.equal(face.pose,'happy');
});
