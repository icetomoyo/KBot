import assert from 'node:assert/strict';

export const reportRequest = '生成本周的开源论文对照表';
export const report = [
  '### 社区热度与开放资源',
  '| 论文 | HF 日榜 | 赞 | 开放资源 | Fork | 许可 |',
  '|---|---:|---:|---|---:|---|',
  '| TMin | #5 | 21 | `joykirat18/Tmin` | 0 | Apache-2.0 |',
  '| ABot-World | #35 | 12 | 训练代码和演示页面 | 3 | MIT |',
  '| SpecWAM · 面向真实环境的世界模型。' +
    '这项工作将视频预测和动作规划放在同一个模型中比较，关注机器人连续执行多步任务时的误差累积。作者还分别报告了不同相机视角、遮挡条件和预测时长下的结果，可对照附录里的任务分组阅读。' +
    ' | #44 | 18 | 项目已公开数据说明和推理示例。' +
    '仓库包含环境配置、演示视频与评测入口。复现实验时需分别核对模型版本、显存需求和权重许可；项目页另列出了尚未发布的训练脚本，以及与论文评测设置的差异。' +
    ' [实验附录](https://example.org/results) | 7 | 未标注 |',
  '| InSync | #60 | 35 | `InSync-robotics/InSync` | 3 | Apache-2.0 |',
].join('\n');

export const previewReport = [
  '## 推理强度档位',
  '| 模型 | 有无 high 档 | 默认档 | 官方对 high 的描述 | 关闭思考 | 出处 |',
  '|---|---|---|---|---|---|',
  '| GLM-5.4 | 有 | `max` | `high` 增强思考，`max` 深度思考 | 不可（报错） | 迁移清单 |',
  '| deepseek-flash | 有 | `high` | 简单任务使用 high，复杂任务使用 max | 可 | 日志 |',
  '',report,
].join('\n');

export async function verifyLayout(ev, until, baseUrl) {
  const call = (method, args) => ev('window.kbot.call('+JSON.stringify(method)+','+JSON.stringify(args)+')');
  const click = selector => ev('document.querySelector('+JSON.stringify(selector)+').click()');
  const rectangle = selector => ev('document.querySelector('+JSON.stringify(selector)+').getBoundingClientRect().toJSON()');
  await ev.screen(false);
  await click('#openTeamCenter');
  await until(() => ev('!!document.querySelector(".team-idle")?.checkVisibility()'), '新团队未显示空状态');
  await click('#returnFromTeam');
  const connection = await call('saveConnection', {name:'本地回环',protocol:'openai',baseUrl,model:'layout',apiKey:'fixture-key'});
  const bot = await call('saveBot', {name:'论文观察员',model:'layout',connection,mode:'full-access'});
  await until(() => ev('!!document.getElementById("chat-"+'+JSON.stringify(bot)+')'), '未显示观察员');
  await click('#chat-'+bot);
  await until(() => ev('document.querySelector("#speaker").dataset.chat==='+JSON.stringify(bot)), '未打开观察员私聊');
  async function send(text) {
    await ev('document.getElementById("input").focus()');
    await ev.typeText(text);
    await ev.press('Enter');
  }
  await send(reportRequest);
  const row = '#thread tr:has(.table-expand)';
  const first = row+' .table-expand', second = row+' td:nth-child(4) .table-expand';
  await until(() => ev('document.querySelectorAll(".table-expand").length===2'), '长字段未按实际行高折叠');
  await click(first);
  await click(second);
  assert.deepEqual(await ev('[...document.querySelectorAll(".table-expand")].map(b=>b.ariaExpanded)'), ['false','true']);
  await click('.table-detail-actions input');
  await click(first);
  assert.equal(await ev('document.querySelectorAll(".table-details section:not([hidden])").length'), 2);
  assert.equal(await ev('document.querySelector(".table-details a").getAttribute("href")'), 'https://example.org/results');
  assert.match(await ev('document.querySelector(".table-details").nextElementSibling.innerText'), /InSync/);
  await ev('document.querySelector(".chat-table-scroll").scrollIntoView({block:"start"})');
  assert.ok(await ev('document.querySelector("#thread").scrollHeight>document.querySelector("#thread").clientHeight'));
  if(await call('useQuietScrollbars')){
    await until(()=>ev('document.documentElement.classList.contains("quiet-scrollbars")'),'未应用系统滚动条偏好');
    const rect=await rectangle('#thread');
    const metrics=()=>ev('(()=>{const e=document.getElementById("thread");return {width:e.clientWidth,top:e.scrollTop,height:e.clientHeight,total:e.scrollHeight}})()');
    const initial=await metrics();
    await ev.mouseButton('mouseMoved',{x:rect.right-17,y:rect.top+30});
    await until(()=>ev('document.querySelector("#thread").classList.contains("scroll-edge")'),'靠近右边缘没有显示滚动条');
    assert.equal((await metrics()).width,initial.width);
    await ev.capture('chat-scroll-edge');
    const thumbY=rect.top+(initial.top+initial.height/2)*initial.height/initial.total;
    const point={x:rect.right-7,y:thumbY};
    await ev.mouseButton('mousePressed',point);
    try{
      await ev.mouseButton('mouseMoved',{...point,y:thumbY+(initial.top>0?-40:40),buttons:1});
      await until(async()=>Math.abs((await metrics()).top-initial.top)>1,'原生滑块拖动没有滚动聊天记录');
    }finally{await ev.mouseButton('mouseReleased',point);}
    await ev.mouseButton('mouseMoved',{x:rect.left+30,y:rect.top+30});
    await ev('document.getElementById("input").focus();document.getElementById("thread").scrollTop='+initial.top);
    const thumb=selector=>ev('getComputedStyle(document.querySelector('+JSON.stringify(selector)+')).getPropertyValue("--chat-scroll-thumb")');
    await until(async()=>await thumb('#thread')==='rgba(0, 0, 0, 0)','阅读或程序定位时滑块未隐去');
    assert.notEqual(await thumb('.side-scroll'),'rgba(0, 0, 0, 0)');
    await ev.capture('chat-scroll-idle');
    await ev('document.querySelector("#thread").focus({preventScroll:true});document.querySelector("#thread").dispatchEvent(new KeyboardEvent("keydown",{key:"PageUp",bubbles:true}))');
    await until(()=>ev('document.querySelector("#thread").classList.contains("scroll-input")'),'键盘翻阅时滑块未显示');
    await until(()=>ev('!document.querySelector("#thread").classList.contains("scroll-input")'),'停止翻阅后滑块仍常显');
    await ev.reduced('reduce');
    assert.ok(await ev('parseFloat(getComputedStyle(document.querySelector("#thread")).transitionDuration)<0.001'));
    await ev.reduced('no-preference');
    try{
      await ev.forcedColors(true);
      assert.notEqual(await ev('getComputedStyle(document.querySelector("#thread"),"::-webkit-scrollbar").width'),'14px');
    }finally{await ev.forcedColors(false);}
  }
  await ev.capture('table-compare');
  await click(row+' .table-close');
  assert.ok(await ev('document.querySelector(".table-details").hidden && document.activeElement.matches(".table-expand")'));
  await click('#findInChat');
  await ev('document.querySelector("#chatQuery").value="实验附录"; document.querySelector("#chatQuery").dispatchEvent(new Event("input"))');
  assert.equal(await ev('document.querySelector("#findCount").innerText'), '1 / 1');
  assert.ok(await ev('document.querySelector(".table-details a").checkVisibility()'));
  await click('#closeFind');
  await send('保存本周简报');
  await until(() => ev('document.querySelector("#thread .file")?.innerText.includes("本周简报.md")'), '未交付简报');
  await until(() => ev('!document.querySelector("#delta")'), '简报回合尚未结束');
  await click('#thread .file');
  await until(()=>ev('document.getElementById("delivery").open && !!document.querySelector("#deliveryBody .chat-table-wide")'),'交付预览未启用宽表布局');
  const nativeWidth=await ev('innerWidth');
  assert.ok((await rectangle('#delivery')).width >= Math.min(920,nativeWidth*.92),'宽表没有获得额外阅读宽度');
  const intact=()=>ev(`[...document.querySelectorAll('#deliveryBody table:first-of-type th:nth-child(3), #deliveryBody tbody tr:first-child td:nth-child(3) code')].filter(el=>['默认档','max'].includes(el.textContent)).map(el=>{const range=document.createRange();range.selectNodeContents(el);return range.getClientRects().length})`);
  assert.deepEqual(await intact(),[1,1],'表头或短代码被拆行');
  await ev.capture('delivery-table-wide','#delivery');
  await ev.viewport(390,700);
  await until(()=>ev('document.querySelector("#deliveryBody .chat-table-wide").tabIndex===0'),'窄屏表格未提供键盘滚动');
  assert.deepEqual(await intact(),[1,1]);
  assert.ok(await ev('document.querySelector("#delivery").scrollWidth<=document.querySelector("#delivery").clientWidth+1'),'表格撑宽了整个预览');
  await ev('document.querySelector("#deliveryBody .chat-table-wide").scrollLeft=100');
  assert.ok(await ev('document.querySelector("#deliveryBody .chat-table-wide").scrollLeft>0'));
  assert.ok(await ev('!!document.querySelector("#deliveryBody a[href]").checkVisibility() && !document.querySelector("#deliveryBody .table-expand")'),'文件预览应保留全文和链接');
  await click('#closeDelivery');
  await ev.screen(false);
  const gap = () => ev('(()=>{const t=document.querySelector("#thread");return t.scrollHeight-t.clientHeight-t.scrollTop})()');
  const frames = () => ev('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true)))))');
  await frames();
  assert.ok(await gap() <= 2, '从历史位置发送消息后应持续追到最新');
  const threadTop=()=>ev('document.getElementById("thread").scrollTop');
  const draftPreview=()=>ev('document.querySelector("#chat-"+document.querySelector("#thread").dataset.chat+" .chat-preview").textContent');
  await ev('document.getElementById("input").focus()');
  await frames();
  // Composition updates and draft saves both occur before the candidate is committed.
  const readingPosition=()=>ev(`(() => {
    const thread=document.getElementById('thread');
    return [thread.scrollTop,thread.querySelector('.message-body').getBoundingClientRect().top,
      document.getElementById('input').clientHeight];
  })()`);
  async function composeInPlace() {
    const start=await readingPosition();
    const prefix=await ev('document.getElementById("input").textContent');
    const saved=text=>until(async()=>await draftPreview()==='[草稿] '+prefix+text,'单行草稿未保存');
    for(const candidate of ['n','ni','nih','nihao']){
      await ev.composeText(candidate);
      if(candidate==='ni')await saved(candidate);
      await frames();
      assert.deepEqual(await readingPosition(),start,'同一行拼音组字时聊天记录发生了位移');
    }
    await ev.typeText('你好');
    await saved('你好');
    assert.deepEqual(await readingPosition(),start,'候选词上屏并保存草稿后聊天记录发生了位移');
  }
  await composeInPlace();
  await ev('document.getElementById("thread").scrollTop-=1');
  await frames();
  const nearBottom=await threadTop();
  await composeInPlace();
  await ev.typeText('先');
  await until(async()=>await draftPreview()==='[草稿] 你好你好先','草稿未显示');
  await frames();
  assert.equal(await threadTop(),nearBottom,'单行输入不应把接近底部的记录挪动一个像素');
  await ev('document.getElementById("thread").scrollTop-=140');
  await frames();
  const beforeTyping=await threadTop();
  await composeInPlace();
  await ev('window.typingRow=document.querySelector("#thread .message")');
  for(const character of '起草回复'){
    await ev.typeText(character);
    await until(async()=>(await draftPreview()).endsWith(character),'草稿未更新到会话列表');
    await frames();
    assert.equal(await threadTop(),beforeTyping,'打字或草稿保存不应挪动历史阅读位置');
  }
  assert.ok(await ev('window.typingRow.isConnected'),'草稿自动保存不应重建聊天记录');
  const inputHeight=await ev('document.getElementById("input").clientHeight');
  await ev.typeText('测量输入栏自动换行时的位置。'.repeat(15));
  await frames();
  assert.ok(await ev('document.getElementById("input").clientHeight')>inputHeight);
  assert.equal(await threadTop(),beforeTyping,'上翻时输入栏换行应保留阅读位置');
  await click('#goLatest');
  await ev('document.getElementById("input").replaceChildren();document.getElementById("input").dispatchEvent(new InputEvent("input",{bubbles:true}))');
  await until(async()=>!(await draftPreview()).startsWith('[草稿]'),'清空后侧栏仍显示草稿');
  await frames();
  assert.ok(await gap()<=2,'输入栏收缩后应保持追底');
  await ev('delete window.typingRow');
  const growLastReply = () => ev('document.querySelector("#thread .message:last-child .message-body").append(Object.assign(document.createElement("div"),{style:"height:240px"}))');
  await growLastReply();
  await frames();
  assert.ok(await gap() <= 2, '已在底部时，回复延迟增高后应继续追底');
  await ev('document.querySelector("#thread").scrollTop-=180');
  await frames();
  const readingTop = await ev('document.querySelector("#thread").scrollTop');
  await growLastReply();
  await frames();
  assert.equal(await ev('document.querySelector("#thread").scrollTop'), readingTop, '手动上翻后，回复增长不能抢走阅读位置');
  await click('#goLatest');
  await ev('document.querySelector("#input").style.minHeight="180px"');
  await frames();
  assert.ok(await gap() <= 2, '输入框变高后应继续追底');
  await ev('document.querySelector("#input").style.removeProperty("min-height")');
  for (const [time, goal] of [['10:00','整理本周 arXiv 新论文并输出中文简报'],['20:00','巡检并更新本地开源项目']]) {
    await call('createDuty', {chat:bot,bot,kind:'schedule',frequency:'daily',time,goal});
  }
  await click('#openTeamCenter');
  await until(() => ev('document.querySelectorAll("#team-section-duties article").length===2 && !!document.querySelector(".team-file")'), '总控未加载交付与职责');
  assert.ok(await ev('["pending","active","queued"].every(id=>document.getElementById("team-section-"+id).hidden)'));
  const files = '#team-section-files', duties = '#team-section-duties';
  assert.equal((await rectangle(files)).top, (await rectangle(duties)).top);
  await ev.capture('team-idle');
  await ev.screen(true);
  assert.ok((await rectangle(files)).bottom <= (await rectangle(duties)).top);
  assert.ok(await ev('document.querySelector("#teamCenterContent").scrollWidth <= document.querySelector("#teamCenterContent").clientWidth+1'));
  await ev.capture('team-narrow');
  await click('#returnFromTeam');
  await ev.screen(false);
  const members = [bot,'kbot',await call('saveBot',{name:'研发工程师'})];
  const group = await call('createGroup', {title:'产品研发协作群',members});
  await until(() => ev('!!document.getElementById("chat-"+'+JSON.stringify(group)+')'), '未显示协作群');
  await click('#chat-'+group);
  await until(() => ev('document.querySelectorAll("#head .member").length===3'), '群成员快捷入口未加载');
  async function checkHeader() {
    const metrics = await ev(`(() => {
      const head=document.querySelector('#head'), bar=head.parentElement;
      const hasScrollbar=el=>el.offsetWidth-el.clientWidth>2 || el.offsetHeight-el.clientHeight>2;
      return {
        scrollbar:hasScrollbar(head) || hasScrollbar(bar),
        overflow:bar.scrollWidth>bar.clientWidth+1,
        title:head.querySelector('.title').clientWidth,
        actions:[...bar.querySelectorAll(':scope > button')].filter(b=>b.checkVisibility()).every(b=>b.getBoundingClientRect().right<=innerWidth)
      };
    })()`);
    assert.ok(!metrics.scrollbar && !metrics.overflow && metrics.title>0 && metrics.actions, JSON.stringify(metrics));
  }
  await checkHeader();
  await ev.capture('group-header','#workspace > header');
  const extra = await call('saveBot',{name:'产品经理'});
  await call('updateGroup', {id:group, title:'产品研发协作群 · 本周工作计划与发布准备',members:[...members,extra],charter:'请在本群同步进度与发布风险。'.repeat(8)});
  await until(() => ev('document.querySelector("#head .more-members")?.textContent==="+1"'), '群成员溢出入口未显示');
  await checkHeader();
  await ev.screen(true);
  await checkHeader();
  const openMore = async () => {
    await click('#headerMore');
    await until(() => ev('document.querySelector("#headerActions").matches(":popover-open")'), '未打开更多会话操作');
  };
  const visibleActions = () => ev('[...document.querySelectorAll("#workspace > header > button")].filter(b=>b.checkVisibility()).map(b=>b.id)');
  await until(async () => (await visibleActions()).join(',') === 'chatFiles,headerMore', '窄窗应只保留文件和更多');
  assert.ok(Math.abs((await rectangle('#head')).top+(await rectangle('#head')).height/2 -
    (await rectangle('#headerMore')).top-(await rectangle('#headerMore')).height/2)<2);
  await ev.capture('group-header-narrow','#workspace > header');
  await ev('document.querySelector("#headerMore").focus()');
  await ev.press('Enter');
  await until(() => ev('document.activeElement.id==="contextGauge"'), '键盘打开菜单后未聚焦首个操作');
  assert.deepEqual(await ev('[...document.querySelectorAll("#headerActions button")].filter(b=>b.checkVisibility()).map(b=>b.id)'), ['contextGauge','readMenu','profile']);
  await ev.capture('group-more-open');
  await ev.press('Tab');
  await ev.press('Enter');
  await until(() => ev('document.querySelector("#readingMenu").matches(":popover-open") && document.activeElement.id==="themeSelect"'), '阅读菜单无法通过键盘进入');
  await ev.escape();
  assert.ok(await ev('document.activeElement.id==="headerMore"'), '退出阅读菜单未返回更多按钮');
  await openMore();
  await click('#contextGauge');
  assert.ok(await ev('document.querySelector("#contextMenu").matches(":popover-open") && document.querySelector("#contextMenu").getBoundingClientRect().right<=innerWidth'));
  await ev.escape();
  await openMore();
  await click('#profile');
  await until(() => ev('document.querySelector("#profileDialog").open'), '更多菜单未打开群聊资料');
  await ev.escape();
  assert.ok(await ev('document.activeElement.id==="headerMore"'), '关闭资料未返回更多按钮');
  await click('#chatFiles');
  await until(() => ev('document.querySelector("#chatFiles").ariaPressed==="true"'), '文件入口无法直接打开');
  await click('#dismiss');
  await openMore();
  await ev.screen(false);
  await until(async () => (await visibleActions()).join(',') === 'contextGauge,readMenu,chatFiles,profile', '加宽后操作未恢复原顺序');
  assert.ok(await ev('!document.querySelector("#headerActions").matches(":popover-open")'));
  await ev.screen(true);
  await click('#head .more-members');
  await until(() => ev('document.querySelector("#panel")?.innerText.includes("产品经理")'), '窄窗不可查看其余群成员');
  await ev.escape();
  await click('#primaryBot');
  await until(() => ev('document.querySelector("#speaker").dataset.chat==="kbot"'), '未切到主 Bot 私聊');
  await openMore();
  assert.ok(await ev('["openGoal","sideChat"].every(id=>document.getElementById(id).checkVisibility())'), '私聊菜单缺少长程目标或旁聊');
  await click('#openGoal');
  await until(() => ev('document.querySelector("#goalDialog").open'), '窄窗无法打开长程目标');
  await ev.escape();
  await openMore();
  await click('#sideChat');
  await until(() => ev('document.querySelector("#sidePanel").open'), '窄窗无法打开旁聊');
  await ev.escape();
  for (const width of [650,970,1137,1139,undefined]) {
    const native = await ev.viewport(width,720);
    await until(() => ev(`(() => {
      const header=document.querySelector('#workspace > header');
      const visible=[...header.children].filter(el=>el.tagName==='BUTTON' && el.checkVisibility());
      const compact=document.querySelector('#headerMore').checkVisibility();
      return visible.length===(compact?2:6) && visible.every(button=>{
        const rect=button.getBoundingClientRect();
        return rect.width>0 && rect.right<=Math.min(innerWidth,${native.width}) &&
          button.contains(document.elementFromPoint(rect.right-4,rect.top+rect.height/2));
      });
    })()`), '私聊顶栏按钮超出可见区域，窗口宽度 '+(width || native.width));
    await checkHeader();
  }
  await ev.capture('direct-header-native','#workspace > header');
}
