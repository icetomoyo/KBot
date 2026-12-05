import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {questionDock} from '../desktop/questions.js';

const single={question:'先做哪一步？',options:[{label:'核对'}],allowCustomInput:false};
const free={question:'补充范围',type:'text',options:[]};
const item=(id,...questions)=>({id,revision:'v1',chat:'a',bot:'a',questions});
function setup(call=async()=>({status:'answered'})){
  const dom=new JSDOM('<section></section>',{url:'https://workbench.local'});
  const root=dom.window.document.querySelector('section'), messages=[];
  const mount=()=>questionDock(root,{call,notice:text=>messages.push(text),schedule(){},botName:()=> '巡检员'});
  const click=text=>{
    const b=[...root.querySelectorAll('button')].find(b=>b.textContent.includes(text) && !b.hidden && !b.disabled);
    assert.ok(b,'缺少可用按钮 '+text);b.click();
  };
  return {dom,root,mount,click,messages};
}
const tick=()=>new Promise(r=>setImmediate(r));

test('新问题不抢输入焦点；切换请求、重新加载后草稿保留，后到的请求可以先交',async()=>{
  const sent=[],{root,mount,click,dom}=setup(async(op,data)=>{sent.push({op,data});return {status:'answered'};});
  const a=item('first',free),b=item('second',single);
  let dock=mount();dock.update('a',[a],[]);
  const field=root.querySelector('textarea');field.focus();field.value='保留输入';field.dispatchEvent(new dom.window.Event('input'));
  dock.update('a',[a,b],[]);
  assert.equal(root.ownerDocument.activeElement,field);
  dock.locate('a','second');dock.update('a',[a,b],[]);
  root.querySelector('input[type=radio]').click();click('提交回答');await tick();
  assert.deepEqual(sent[0],{op:'answerQuestion',data:{id:'second',chat:'a',revision:'v1',answers:[{options:[0]}]}});
  dock=mount();dock.update('a',[a],[]);
  assert.equal(root.querySelector('textarea').value,'保留输入');
  const composition=new dom.window.KeyboardEvent('keydown',{key:'Enter',ctrlKey:true,isComposing:true,bubbles:true});
  root.querySelector('textarea').dispatchEvent(composition);
  assert.equal(sent.length,1);
  click('收起');assert.equal(sent.length,1);click('展开');
  click('提交回答');await tick();assert.equal(sent[1].data.answers[0].text,'保留输入');
});

test('提交失败只影响当前项，允许用原答案重试',async()=>{
  let n=0;
  const {root,mount,click}=setup(async()=>{if(++n===1)throw Error('连接中断');return {status:'answered'};});
  const dock=mount();dock.update('a',[item('q',single)],[]);
  root.querySelector('input').click();click('提交回答');await tick();
  assert.equal(root.querySelector('input').checked,true);
  assert.match(root.textContent,/连接中断/);
  click('提交回答');await tick();assert.equal(n,2);
});

test('多选校验、零项决定和其他答复使用各自的协议值',async()=>{
  const received=[];
  const {root,mount,click,dom}=setup(async(op,data)=>{received.push(data);return {status:'answered'};});
  const dock=mount(),q={...single,multiSelect:true,minSelections:2,maxSelections:2,allowCustomInput:true,options:[{label:'甲'},{label:'乙'}]};
  dock.update('a',[item('multi',q)],[]);
  const inputs=root.querySelectorAll('input');
  inputs[0].click();assert.ok(root.querySelector('button.primary').disabled);
  inputs[2].click();const text=root.querySelector('textarea');text.value='其他范围';
  text.dispatchEvent(new dom.window.Event('input'));click('提交回答');await tick();
  assert.deepEqual(received[0].answers,[{options:[0],text:'其他范围'}]);
  dock.update('a',[item('zero',{...q,minSelections:0})],[]);
  click('明确选择零项');click('提交回答');await tick();
  assert.deepEqual(received[1].answers,[{options:[]}]);
});

test('结构化职责决定与前台问题共存，提交后台卡保留前台草稿',async()=>{
  const sent=[];
  const {root,mount,click,dom}=setup(async(op,data)=>{sent.push({op,data});return {status:'recorded'};});
  const dock=mount(),a={...item('q',free),createdAt:2};
  const suggestion={duty:'d',topic:'规则',chat:'a',bot:'a',createdAt:1,body:'本次依据',form:{question:'下一次怎么做？',allowCustomInput:false,options:[{label:'保持现状'}]}};
  dock.update('a',[a],[suggestion]);
  assert.equal(root.querySelector('legend').textContent,suggestion.form.question);
  click('补充范围');
  const input=root.querySelector('textarea');input.value='未完成的范围';input.dispatchEvent(new dom.window.Event('input'));
  click('规则');root.querySelector('input').click();click('提交决定');await tick();
  assert.deepEqual(sent,[{op:'suggestion',data:{chat:'a',duty:'d',topic:'规则',choice:'回答',answer:{option:0}}}]);
  assert.equal(root.querySelector('textarea').value,'未完成的范围');
});

test('回执丢失、修改草稿、重载窗口后仍能精确重发原文',async()=>{
  const sent=[];
  const {root,mount,click,dom}=setup(async(op,data)=>{
    sent.push(data);if(sent.length===1)throw Error('连接已断开');return {status:'answered'};
  });
  const row=item('retry',free);
  mount().update('a',[row],[]);
  const type=text=>{const field=root.querySelector('textarea');field.value=text;field.dispatchEvent(new dom.window.Event('input'));};
  type('原文\n保留换行');click('提交回答');await tick();type('编辑后的内容');
  mount().update('a',[row],[]);
  assert.equal(root.querySelector('textarea').value,'编辑后的内容');
  click('重试刚才的回答');await tick();assert.deepEqual(sent[1],sent[0]);
});

test('旧卡提交遇题目修订时保留待答入口，停止后给出确切状态',async()=>{
  const {root,mount,click,messages}=setup(async()=>({status:'stale'}));
  const dock=mount(),row=item('same',single);
  dock.update('a',[row],[]);root.querySelector('input').click();click('提交回答');await tick();
  dock.update('a',[{...row,revision:'v2'}],[]);
  assert.equal(root.hidden,false);assert.equal(root.querySelector('input').checked,false);
  dock.update('a',[],[],[{id:'same',status:'stopped'}]);assert.match(messages.at(-1),/停止/);
});
