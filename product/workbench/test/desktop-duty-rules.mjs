import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';

export async function verify(ev, until, {restart,baseUrl,notes}) {
  const query = selector => 'document.querySelector('+JSON.stringify(selector)+')';
  const click = selector => ev(query(selector)+'.click()');
  const read = (selector, property) => ev(query(selector)+'?.'+property);
  const button = (selector, label) => until(() => ev(`(() => {
    const b = [...document.querySelectorAll(${JSON.stringify(selector)})].find(b => b.textContent.includes(${JSON.stringify(label)}));
    if (!b || b.disabled) return false;
    b.click(); return true;
  })()`), '找不到按钮 '+label);
  const fill = (selector, value) => ev(`{
    const input = ${query(selector)};
    input.value = ${JSON.stringify(value)};
    input.dispatchEvent(new Event('input',{bubbles:true}));
    input.dispatchEvent(new Event('change',{bubbles:true}));
  }`);
  const profile = async () => {
    await click('#profile');
    await button('#panel nav button','长期职责');
  };
  const save = async () => {
    await click('#save');
    await until(async () => !await read('#modal','open'), '职责未保存').catch(async e=>{
      throw Error(e.message+' '+await read('#formError','textContent'));
    });
  };
  const rule = index => '#dutyRules > fieldset:nth-child('+index+')';
  const set = (index, name, value) => fill(rule(index)+' [name='+name+']',value);
  const api = (op,arg) => ev('window.kbot.call('+JSON.stringify(op)+','+JSON.stringify(arg)+')');
  const duties = async () => (await api('snapshot','kbot')).duties;
  const connection=await api('saveConnection',{name:'桌面本机模拟',protocol:'openai',baseUrl,model:'duty-preview',apiKey:'fixture-key'});
  await api('saveBot',{id:'kbot',name:'KBot',connection});
  await profile();
  await button('#panel button','新增职责');
  assert.equal(await read(rule(1)+' [data-remove-rule]','disabled'),true,'须保留最后一条规则');
  await fill('[name=goal]','多时段桌面巡检');
  await set(1,'kind','schedule');
  await set(1,'frequency','weekly');
  for (const day of [1,3,5]) await click(rule(1)+' [name=weekday][value="'+day+'"]');
  await set(1,'time','14:00');
  await button(rule(1)+' button','添加时间');
  await click('#addDutyRule');
  await set(2,'kind','schedule');
  await set(2,'frequency','weekly');
  for (const day of [1,3,5]) await click(rule(2)+' [name=weekday][value="'+day+'"]');
  const summary = await read('#dutySummary','textContent');
  assert.match(summary,/每周一、三、五 09:00、14:00/);
  assert.match(summary,/；每周一、三、五 09:00（本机时间）/);
  const previews=await ev('[...document.querySelectorAll("#dutySummary time")].map(t=>Date.parse(t.dateTime))');
  const expected=[];
  const now=new Date();
  for(let i=0;expected.length<3;i++) {
    for(const hour of [9,14]) {
      const slot=new Date(now.getFullYear(),now.getMonth(),now.getDate()+i,hour);
      if(slot>now && [1,3,5].includes(slot.getDay())) expected.push(+slot);
    }
  }
  assert.deepEqual(previews,expected.slice(0,3));
  for(let i=2;i<10;i++) await click('#addDutyRule');
  assert.equal(await read('#addDutyRule','disabled'),true);
  for(let i=10;i>2;i--) await click(rule(i)+' [data-remove-rule]');
  await save();
  const rows=await duties();
  assert.equal(rows.length,1);
  assert.equal(rows[0].triggers.length,2);
  const card='#panel .config-card';
  await until(async()=> (await read(card,'innerText'))?.includes('下次执行'),'资料页缺少下次执行');
  assert.match(await read(card,'innerText'),/每周一、三、五 09:00、14:00/);
  assert.match(await read(card,'innerText'),/；每周一、三、五 09:00（本机时间）/);
  assert.equal(await ev('document.querySelectorAll('+JSON.stringify(card)+').length'),1);
  await click('#configClose');
  ev=await restart();
  await click('#openTeamCenter');
  const team='#team-section-duties [data-kind=duty]';
  await until(async()=> (await read(team,'innerText'))?.includes('；每周一、三、五 09:00（本机时间）'),'重启后总控缺少第二条规则');
  assert.equal(await ev('document.querySelectorAll('+JSON.stringify(team)+').length'),1);
  assert.match(await read(team,'innerText'),/每周一、三、五 09:00、14:00/);
  await button(team+' [data-action=edit]','编辑职责');
  assert.equal(await read(rule(1)+' [name=weekday][value="3"]','checked'),true);
  await button(rule(1)+' button','14:00');
  await save();
  const [updated]=await duties();
  assert.deepEqual(updated.triggers.map(t=>t.id),rows[0].triggers.map(t=>t.id));
  assert.deepEqual(updated.triggers[0].times,['09:00']);
  await button(team+' [data-action=edit]','编辑职责');
  await click('#addDutyRule');
  await set(3,'interval','2');
  await click(rule(3)+' [name=limitWindow]');
  await set(3,'start','22:00');
  await set(3,'end','06:00');
  await click(rule(3)+' [name=weekday][value="5"]');
  await click('#addDutyRule');
  await set(4,'kind','once');
  const nextYear=new Date().getFullYear()+1;
  await set(4,'at',nextYear+'-08-01T15:30');
  await click('#addDutyRule');
  await set(5,'kind','watch');
  const watched=notes+'.fixture-key';
  await set(5,'path',watched);
  await save();
  await until(async()=> (await read(team,'innerText'))?.includes('22:00–06:00 每 2 小时'),'总控缺少活跃时段');
  assert.match(await read(team,'innerText'),/一次性.*15:30/);
  assert.match(await read(team,'innerText'),/文件或目录变化时/);
  await button(team+' [data-action=edit]','编辑职责');
  assert.equal(await read(rule(3)+' [name=limitWindow]','checked'),true);
  assert.equal(await read(rule(3)+' [name=start]','value'),'22:00');
  assert.equal(await read(rule(3)+' [name=weekday][value="5"]','checked'),true);
  assert.equal(await read(rule(4)+' [name=at]','value'),nextYear+'-08-01T15:30');
  assert.equal(await read(rule(5)+' [name=path]','value'),notes+'.[已隐藏]');
  await fill('[name=goal]','多时段文件巡检');
  await save();
  const marker=(await duties())[0].triggers[4].marker;
  await writeFile(watched,'新的巡检记录');
  await until(async()=>{
    const [d]=await duties();
    return d.state==='就绪' && d.triggers[4].marker!==marker;
  },'保存后没有继续监听原来的脱敏路径');
  await api('deleteDuty',updated.id);

  // Let a real scheduler tick consume the reminder and advance its companion timer.
  const firstAt=Date.now()+1200;
  const id=await api('createDuty',{chat:'kbot',bot:'kbot',goal:'核对定时提醒',
    triggers:[{kind:'once',at:firstAt},{kind:'timer',seconds:86400,firstAt}]});
  const getDuty=async()=>(await duties()).find(d=>d.id===id);
  const consumed=await until(async()=>{
    const d=await getDuty();
    return d.state==='就绪' && d.triggers[0].firedAt && d;
  },'模拟模型未完成到期提醒');
  await until(async()=> (await read(team,'innerText'))?.includes('已完成（原定'),'卡片未标明已消费提醒');
  await button(team+' [data-action=edit]','编辑职责');
  const atInput=await read(rule(1)+' [name=at]','value');
  assert.equal(Date.parse(atInput),firstAt,'单次提醒回填 '+JSON.stringify(atInput));
  assert.equal(Date.parse(await read(rule(2)+' [name=firstAt]','value')),firstAt);
  assert.match(await read('#dutySummary','textContent'),/已完成（原定/);
  assert.equal(await ev('Date.parse(document.querySelector("#dutySummary time").dateTime)'),consumed.triggers[1].due);
  await fill('[name=goal]','复查提醒');
  await save();
  assert.deepEqual((await getDuty()).triggers,consumed.triggers);
  await button(team+' [data-action=edit]','编辑职责');
  await set(2,'interval','2');
  const next=firstAt+2*86400000;
  assert.equal(await ev('Date.parse(document.querySelector("#dutySummary time").dateTime)'),next);
  await save();
  assert.equal((await getDuty()).due,next);
  await button(team+' [data-action=edit]','编辑职责');
  await click(rule(2)+' [data-remove-rule]');
  const reminder=new Date(Date.now()+1500);
  await set(1,'at',new Date(+reminder-reminder.getTimezoneOffset()*60000).toISOString().slice(0,-1));
  await save();
  await until(async()=> (await getDuty()).state==='已完成','最后一条单次提醒执行后应显示完成态');
  await until(async()=> (await read(team+' [data-action=toggle]','disabled'))!==false && (await read(team+' [data-action=run]','disabled'))===false,'已完成职责应可试跑且不能直接启用');
  assert.doesNotMatch(await read(team,'innerText'),/下次执行/);
  ev=await restart();
  await profile();
  await until(async()=> (await read(card,'innerText'))?.includes('已完成（原定'),'重启后资料卡未标明已消费');
  assert.ok(await ev(`!Array.from(${query(card)}.querySelectorAll('button')).some(b=>b.textContent==='恢复' && !b.disabled)`));
  const replies=async()=>(await api('snapshot','kbot')).messages.filter(m=>m.body?.includes('桌面提醒已处理')).length;
  const before=await replies();
  await button(card+' button','立即试跑');
  await until(async()=> await replies()>before,'已完成职责无法试跑');
  await button(card+' button','编辑职责');
  await set(1,'at',nextYear+'-08-01T16:00');
  await save();
  const reset=await getDuty();
  assert.equal(reset.state,'就绪');
  assert.equal(reset.triggers[0].id,consumed.triggers[0].id);
  assert.equal(reset.triggers[0].firedAt,undefined);

  await click('#configClose');
  const other=await api('saveBot',{name:'档案员',connection});
  const future=Date.now()+86400000;
  const goals=['归档日报附件','核对日报数据','归档每周纪要','校验日报交付目录','归档会议记录',
    '整理客户回访','整理月度汇总','核对会议待办','季末复核'];
  for(const [n,goal] of goals.entries()){
    const bot=n%2?'kbot':other;
    await api('createDuty',{chat:bot,bot,goal,triggers:[{kind:'once',at:future+n*60000}]});
  }
  const mixed=await api('createDuty',{chat:other,bot:other,goal:'同步资料库',triggers:[
    {kind:'timer',seconds:86400},{kind:'watch',path:notes}]});
  await api('toggleDuty',{id:mixed,enabled:false});
  await click('#openTeamCenter');
  const directory='#team-section-duties', find=directory+' input[type=search]';
  const select=label=>directory+' select[aria-label="'+label+'"]';
  const ids=()=>ev('[...document.querySelectorAll('+JSON.stringify(team)+')].map(el=>el.dataset.id)');
  await until(async()=> (await ids()).length===8,'职责首页没有按页加载');
  assert.equal(await ev('document.querySelectorAll("#team-section-duties h3").length'),2);
  await click(directory+' footer button:last-child');
  assert.equal((await ids()).length,3);
  await fill(find,'季末复核');
  assert.equal((await ids()).length,1,'搜索应覆盖全部页面');
  await fill(find,'');
  await click(directory+' [aria-controls="team-duty-filters"]');
  await fill(select('负责 Bot'),other);
  await fill(select('职责状态'),'暂停');
  await fill(select('触发方式'),'watch');
  assert.deepEqual(await ids(),[mixed],'组合筛选漏掉非首个触发规则');
  await fill(find,'不可能命中');
  assert.equal((await ids()).length,0);
  assert.equal(await read(directory+' .team-empty','hidden'),false);
  await click(directory+' .duty-toolbar button:last-child');
  await fill(select('职责排序'),'time');
  await fill(select('触发方式'),'once');
  assert.deepEqual(await ev('[...document.querySelectorAll("#team-section-duties article > div > strong:first-of-type")].map(e=>e.textContent)'),
    goals.slice(0,8));
  await fill(select('职责排序'),'owner');
  await fill(find,'日报');
  await fill(select('负责 Bot'),other);
  await click('#returnFromTeam');
  await click('#openTeamCenter');
  await until(async()=> (await ids()).length===1,'返回总控未恢复搜索与负责人筛选');
  assert.equal(await read(find,'value'),'日报');
  assert.equal(await read(select('负责 Bot'),'value'),other);
  await ev.screen(true);
  assert.ok(await ev('document.querySelector("#teamCenterContent").scrollWidth<=document.querySelector("#teamCenterContent").clientWidth+1'),'窄窗口的职责目录出现横向溢出');
  await ev.screen(false);
  await fill(select('负责 Bot'),'');
  await ev.capture('team-duty-directory');
}
