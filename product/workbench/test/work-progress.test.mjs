import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { appendProgressNotes, foldedNoteIds, parallelHeading, processSummary, progressForReplies } from '../desktop/work-progress.js';
import { visibleSteps } from '../desktop/work-progress.js';
import { showPlan } from '../desktop/work-plan.js';

test('工作计划只消费真实清单，折叠操作保留，未完成步骤不会随回复自动打勾',()=>{
  const dom=new JSDOM('<article><div id="anchor"></div></article>');
  const doc=dom.window.document, anchor=doc.querySelector('#anchor'), choices=new Map();
  const items=['completed','pending','failed','in_progress','skipped','cancelled'].map((status,i)=>({subject:'步骤 <b>'+i,status}));
  const progress={id:'turn',plan:{items}};
  showPlan(anchor,{},choices);
  assert.equal(doc.querySelector('details'),null);
  showPlan(anchor,progress,choices,{live:true});
  const card=doc.querySelector('details');
  assert.equal(card.open,true);
  assert.equal(card.querySelectorAll('li').length,3);
  card.querySelector('button').click();
  assert.equal(card.querySelectorAll('li').length,6);
  assert.equal(card.querySelector('b'),null);
  card.querySelector('summary').click();
  showPlan(anchor,{...progress,plan:{items:[...items]}},choices,{live:true});
  assert.equal(card.open,false);
  showPlan(anchor,{...progress,plan:{items,end:'已停止'}},choices);
  assert.match(card.textContent,/已停止 · 1\/6 已完成/);
  showPlan(anchor,{...progress,plan:{items:items.map(i=>({...i,status:'completed'}))}},choices);
  assert.equal(card.open,false);
  showPlan(anchor,{},choices);
  assert.equal(doc.querySelector('details'),null);
  dom.window.close();
});

test('职责过程区分变更、重复查询及旧档案缺失的详情，保留真实调用总数',()=>{
  const list={tool:'list_duties',actorId:'a',label:'查看长期职责',status:'已完成'};
  const manage={...list,tool:'manage_duty',label:'管理长期职责'};
  const old=[list,list,manage,manage,list];
  assert.deepEqual(visibleSteps(old).map(s=>s.count||1),[2,2,1]);
  const first={...list,target:'2 条职责，2 条启用'};
  const edit={...manage,label:'编辑长期职责',target:'论文观察员 · 五项推荐'};
  const steps=[first,{...first,sameResult:true},first,edit,{...manage,label:'删除长期职责',target:'论文观察员 · 旧日报'},list];
  assert.deepEqual(visibleSteps(steps).map(s=>s.count||1),[2,1,1,1,1]);
  assert.equal(processSummary(null,steps),'长期职责 6 次');
  for(const next of [{actorId:'b'},{status:'失败'},{status:'执行中'}])
    assert.equal(visibleSteps([list,{...list,...next}]).length,2);
  assert.equal(old[0].count,undefined);
});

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

test('展开过程按原顺序显示新条目和旧 seq，只有旧消息需要从正文气泡折叠', () => {
  const doc = new JSDOM().window.document;
  const progress = {notes:[3,{text:'新的 <b>进度</b>',stamp:120},9],legacy:true};
  assert.deepEqual([...foldedNoteIds([undefined,progress])],[3,9]);
  const render = text => doc.createTextNode(text);
  appendProgressNotes(doc.body,progress,[{seq:3,body:'原来的说明'}],render);
  assert.deepEqual([...doc.body.children].map(el=>el.textContent),['原来的说明','新的 <b>进度</b>']);
  assert.ok(doc.querySelector('.legacy-note'));
  assert.equal(doc.querySelector('b'),null);
  doc.body.replaceChildren();
  appendProgressNotes(doc.body,{notes:[4]},[{seq:4,body:'按序号保存'}],render);
  assert.equal(doc.body.querySelector('p').textContent,'按序号保存');
  doc.defaultView.close();
});

test('摘要按工具分类，标题只计算仍在执行的工具', () => {
  const step = (tool,status='执行中') => ({tool,status});
  const search = [step('web_search'),step('web_fetch'),step('list_files','已完成')];
  assert.equal(parallelHeading(search),'联网调研 · 2 项工具待返回');
  const mixed = [...search,step('run_command'),step('delegate_to_bot'),step('call_mcp','失败')];
  assert.equal(parallelHeading(mixed),'正在并行处理 · 4 项工具待返回');
  assert.equal(parallelHeading([step('list_files'),step('web_fetch','失败')]),'');
  assert.equal(processSummary(null,mixed),'搜索 1 次 · 读网页 1 次 · 文件操作 1 次 · 命令执行 1 次 · 请教同事 1 次 · 扩展与技能 1 次 · 1 项失败');
});
