import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, mkdtemp, readFile, realpath, writeFile, stat, link, unlink, rm, rename } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { sourceRuntime } from '../scripts/source-runtime.mjs';
import JSZip from 'jszip';
import {handoffFixture} from './desktop-handoffs.mjs';
import {debateFixture} from './desktop-debate.mjs';
import {questionReply,verifyQuestions} from './desktop-questions.mjs';
import {reportRequest,report,previewReport,verifyLayout} from './desktop-layout.mjs';

const liveTeam = process.argv.includes('--live-team');
const resumeProfile = liveTeam && process.env.KBOT_TEAM_RESUME;
if (resumeProfile && !/^kbot-desktop-m1-[\w-]+$/.test(resumeProfile)) throw Error('需要隔离桌面档案名');
const root = resumeProfile ? await realpath(join(tmpdir(), resumeProfile)) : await mkdtemp(join(tmpdir(), 'kbot-desktop-m1-'));
const notes = join(root, 'notes.txt'),
  minutes = join(root, 'actions.md'),
  release = join(root, 'release.md');
await writeFile(notes, '负责人：图文专员；交付日：周五。');
let verifyCheckpoint = false;
const ids = {},
  requests = [];
const handoffs=handoffFixture(root);
const debate=debateFixture();
const chatExport=process.argv.includes('--chat-export') && await import('./desktop-chat-export.mjs');
const packagedExe = process.argv.slice(2).find(a=>!['--questions','--handoffs','--debate','--live-team','--room-owner','--room-mentions','--group-waves','--layout','--clipboard','--saved-grants','--archive','--sidebar','--chat-state','--retry-turn','--chat-export','--duty-rules'].includes(a));
const executable = packagedExe || await sourceRuntime();
const appArgs = packagedExe ? [] : [fileURLToPath(new URL('..', import.meta.url))];
if(chatExport)appArgs[0]=await chatExport.dialogFixture(root);
const desktopEnv = { ...process.env, KBOT_WORKBENCH_HOME: root, KBOT_TEST_NO_NOTIFICATIONS: '1' };
const clipboardFixture = join(root, 'test-clipboard.txt');
await writeFile(clipboardFixture, '');
desktopEnv.KBOT_TEST_CLIPBOARD = clipboardFixture;
const fixtureUser=!liveTeam && process.env.KBOT_MANAGED_LIVE!=='1' ? await mkdtemp(join(tmpdir(),'kbot-desktop-skills-')) : null;
const fixtureSkills=fixtureUser && join(fixtureUser,'.agents','skills');
if(fixtureSkills) {
  await mkdir(fixtureSkills,{recursive:true});
  desktopEnv.USERPROFILE=fixtureUser;
  desktopEnv.HOME=fixtureUser;

}
if(liveTeam) {
  const guard=new URL('./live-team-meter.mjs',import.meta.url).href;
  desktopEnv.NODE_OPTIONS=[desktopEnv.NODE_OPTIONS,'--import='+guard].filter(Boolean).join(' ');
  desktopEnv.KBOT_TEAM_METER=join(root,'provider.jsonl');
  if (!packagedExe && desktopEnv.KBOT_LIVE_CASE==='team-operations') {
    // Electron can discard NODE_OPTIONS on entry. Set the Host's test-only
    // preload and filesystem permissions inside the isolated Electron process.
    const repo=fileURLToPath(new URL('../../../',import.meta.url));
    const read=[root,join(repo,'package.json'),join(repo,'node_modules'),join(repo,'product','workbench')];
    const hostArgs=['--permission','--import='+guard,...read.map(p=>'--allow-fs-read='+p),'--allow-fs-write='+root];
    const entry=join(root,'start-live.cjs');
    const main=new URL('../desktop/main.mjs',import.meta.url).href;
    await writeFile(entry,'process.env.NODE_OPTIONS='+JSON.stringify(hostArgs.map(a=>JSON.stringify(a.replaceAll('\\','/'))).join(' '))+';import('+JSON.stringify(main)+');');
    desktopEnv.KBOT_TEAM_BLOCKED_DIR=join(tmpdir(),'outside-kbot-test-profile');
    desktopEnv.USERPROFILE=root;
    desktopEnv.CLAUDE_CONFIG_DIR=join(root,'test-cli-profile');
    appArgs[0]=entry;
    delete desktopEnv.NODE_OPTIONS;
  }
}
if (packagedExe) {
  delete desktopEnv.KBOT_WORKBENCH_NODE;
  delete desktopEnv.NODE_PATH;
  // A recipient may have neither Node nor a package manager on PATH.
  if (process.platform === 'win32') {
    for (const key of Object.keys(desktopEnv))
      if (key.toUpperCase() === 'PATH') delete desktopEnv[key];
    const system = join(process.env.SystemRoot, 'System32');
    desktopEnv.Path = [system, join(system, 'WindowsPowerShell', 'v1.0')].join(';');
  }
} else desktopEnv.KBOT_WORKBENCH_NODE = process.execPath;
delete desktopEnv.ELECTRON_RUN_AS_NODE;
let dutyChecks = 0;
const finishDutyReport=Promise.withResolvers();
const finishAcceptedSuggestion=Promise.withResolvers();
const suggestionRuns=[];
let receivedImage;
const swapQuestion = '请独立核对本条附件里的版本。';
const swappedImages = [];
const textModelImageCounts = [];
let reviewReads = 0,
  reviewImages = 0,
  skillReads = 0,
  finishFirstConsult;
const firstConsult = new Promise((resolve) => {
  finishFirstConsult = resolve;
});
const waitFrame = Promise.withResolvers(), thinkFrame = Promise.withResolvers(), groupFrame = Promise.withResolvers();
const finishWave=Promise.withResolvers(), waveRequests=[];
const finishGuidedReply = Promise.withResolvers();
const finishRichReply = Promise.withResolvers();
const finishSearch = Promise.withResolvers();
const topics = ['协作工作台 发布记录', '团队检索 来源引用', '本地助理 支持平台'];
const searched = [];
let firstWriter = true;
let announceWrite = false;
const server = createServer(async (req, res) => {
  if (req.method === 'GET' && req.url === '/source-page') {
    res.writeHead(200, {'content-type':'text/html; charset=utf-8'});
    res.end('<title>发布说明</title><p>已发布修订版。</p>');
    return;
  }
  if (req.method === 'GET' && req.url.startsWith('/lookup?')) {
    const query = new URL(req.url,'http://localhost').searchParams.get('q');
    searched.push(query);
    await finishSearch.promise;
    res.writeHead(query === topics[2] ? 503 : 200, {'content-type':'text/html; charset=utf-8'});
    res.end('<a class="result__a" href="https://example.org/docs">资料说明</a>');
    return;
  }
  if(req.method==='GET' && req.url.endsWith('/models')){
    requests.push('credential-probe');res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({data:[{id:'writer'}]}));return;
  }
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const body = JSON.parse(Buffer.concat(chunks)),
    history = body.messages;
  // Route fixture replies by user input. The wire-level regression checks the appended context separately.
  for (const message of history) {
    if (message.role === 'user' && typeof message.content === 'string')
      message.content = message.content.split('\n\n[工作台本轮上下文；')[0];
  }
  requests.push(body.model);
  const latest = history.at(-1),
    tool = (name, args) => ({
      tool_calls: [
        {
          index: 0,
          id: 'call_' + requests.length,
          type: 'function',
          function: { name, arguments: JSON.stringify(args) },
        },
      ],
    });
  // Run-scoped capability results include an SDK retrieval envelope on the wire.
  if (latest.role === 'tool' && latest.content.startsWith('Retrieval result for '))
    latest.content = latest.content.split('\nContent:\n').at(-1).split('\n\nMetadata:')[0];
  let out;
  if (latest.content === '请整理这次排版验收的结果。') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const chunk = (content, finish_reason = null) => res.write('data: ' + JSON.stringify({
      choices: [{ index: 0, delta: { content }, finish_reason }],
    }) + '\n\n');
    chunk('## 工作台阅读体验\n\n| 项目 | 当前结果 |\n|---|---|\n| 代码 | 保留缩进，可复制 |\n| 表格 | 按列对齐 |\n\n');
    await finishRichReply.promise;
    chunk('> 本次在桌面窗口核对。\n\n- [x] 检查表格和任务列表\n\n<details><summary>查看依据</summary><p>流式正文和完成后的消息使用同一套排版。</p></details>\n\n[Markdown 规范](https://spec.commonmark.org/)');
    chunk('', 'stop'); res.end('data: [DONE]\n\n'); return;
  }
  const groupRequest = history.findLast(m=>m.role==='user')?.content;
  const accepted=typeof groupRequest==='string' && groupRequest.match(/同意继续办理这项建议：(核对清单甲|核对清单乙)$/);
  if(body.model==='duty-preview') {
    out={content:'桌面提醒已处理'};
  } else if(accepted){
    suggestionRuns.push(accepted[1]);
    if(accepted[1]==='核对清单甲')await finishAcceptedSuggestion.promise;
    out={content:'已完成'+accepted[1]};
  } else if (history.some(m=>m.role==='user' && JSON.stringify(m.content).includes('桌面独立盲评'))) {
    if(history.some(m=>m.role==='system' && JSON.stringify(m.content).includes('为当前群'))) {
      out={content:JSON.stringify({members:[],discussion:true,execution:'parallel',synthesize:true})};
    } else if (body.model==='wave-owner') {
      const data=JSON.stringify(history);
      const complete=['wave-product','wave-engineer'].every(m=>data.includes(m+' 评审完成'));
      out={content:complete?'综合两份评审，建议先试行':'缺少评审记录'};
    } else {
      waveRequests.push(body.model);
      await finishWave.promise;
      out={content:body.model+' 评审完成'};
    }
  } else if (body.tools?.some(t=>t.function.name==='update_goal') && groupRequest==='Phase 4 desktop goal') {
    out=latest.role==='tool'?{content:'目标回环验收完成'}:tool('update_goal',{status:'complete'});
  } else if (typeof groupRequest==='string' && groupRequest.includes('team_roster(includeCapabilities: true)')) {
    if(latest.role==='user')out=tool('team_roster',{includeCapabilities:true});
    else if(history.at(-2)?.tool_calls?.[0]?.function.name==='team_roster'){
      assert.ok(latest.content.includes('资料查询'));
      out=tool('manage_bot',{action:'batch_update',items:[{botId:ids.writer,addMcp:['资料查询']}]});
    }else out={content:'已完成本次能力分配。'};
  } else if (verifyCheckpoint && !body.tools?.length) {
    out = {content:'当前目标：核对桌面步骤。\n已确认结论与约束：保留历史。\n涉及文件与交付路径：无。\n未完成待办：核实新话题。'};
  } else if (groupRequest===reportRequest) {
    out={content:report};
  } else if (groupRequest==='保存本周简报') {
    out=latest.role==='tool' ? {content:'已交付本周简报。'} : tool('write',{path:'本周简报.md',content:previewReport});
  } else if (groupRequest==='整理附件展示样本') {
    const files=['batch.py','ctx.py','verify.py','collect.py','merge.py','count.py','check.py','附件日报.md'];
    out=latest.role==='tool' ? {content:'已交付附件日报.md。'} : {tool_calls:files.map((name,index)=>({
      ...tool('write',{path:join(root,name),content:name.endsWith('.md')?'# 附件验收日报':'# 辅助脚本'}).tool_calls[0],
      index,id:'file_'+index
    }))};
  } else if (groupRequest==='绘制附件样图') {
    out=latest.role==='tool' ? {content:'已交付样图。'} : tool('write',{path:join(root,'样图.svg'),content:'<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16"/></svg>'});
  } else if (typeof groupRequest==='string' && groupRequest.includes('核对表内的入库数量')) {
    out=latest.role==='tool' ? {content:latest.content.includes('734')?'清单实际入库 734。':'未读到入库数量。'} :
      tool('read_document',{path:join(root,'核对清单.csv')});
  } else if ((out=questionReply(latest,groupRequest,tool) ?? debate.reply(body,history) ?? handoffs.reply(body,history,tool))) {
    // Focused desktop cases use the same streaming endpoint and Host.
  } else if(history.some(m=>m.role==='system' && JSON.stringify(m.content).includes('为当前群'))) {
    const {fixed,messages}=JSON.parse(latest.content);
    const lookup=JSON.stringify(messages.at(-1)).includes('介绍路径验收报告');
    out={content:JSON.stringify({members:fixed.length?fixed:[ids.writer],discussion:lookup})};
  } else if (groupRequest==='保存路径验收报告') {
    out=latest.role==='tool' ? {content:'路径验收报告已登记。'} : tool('write',{path:join(root,'entry-report.md'),content:'登记数 37，已核实 23。'});
  } else if(groupRequest==='把路径验收报告转给入口一致性群') {
    out=latest.role==='tool'?{content:'已转交入口一致性群'}:tool('group_post',{group:ids.entryGroup,text:'请查收路径验收报告',file:join(root,'entry-report.md')});
  } else if (typeof groupRequest==='string' && groupRequest.includes('介绍路径验收报告')) {
    assert.ok(!body.tools.some(t=>['write','bash','manage_task'].includes(t.function.name)));
    if(latest.role!=='tool') out=tool('inspect_work',{scope:'deliverables',query:'entry-report'});
    else if(history.at(-2)?.tool_calls?.[0]?.function.name==='inspect_work' && JSON.parse(latest.content)[0])
      out=tool('read',{path:JSON.parse(latest.content)[0].path});
    else out={content:latest.content.includes('已核实 23')?'报告登记 37，核实 23。':'缺少报告依据'};
  } else if (groupRequest === '加入桌面验收原群' || groupRequest === '删除桌面验收重复群') {
    const joining = groupRequest === '加入桌面验收原群';
    if (latest.role === 'user') out = tool('manage_group',{action:'list',scope:'workspace',query:'重复群验收'});
    else if (JSON.parse(history.at(-2)?.tool_calls?.[0]?.function.arguments || '{}').action === 'list') {
      const target = JSON.parse(latest.content).find(g => joining ? !g.joined : g.members.length === 1);
      out = joining ? tool('manage_group',{action:'update',group:target.id,addMembers:['kbot']}) : tool('manage_group',{action:'delete',group:target.id});
    } else out = {content:'群操作回执 ' + latest.content};
  } else if (latest.content === '把独立汇总派到图文专员后台') {
    out=tool('manage_task',{action:'assign',botId:ids.writer,goal:'准备后台交付样例'});
  } else if (latest.role==='tool' && history.at(-2)?.tool_calls?.[0]?.function?.name==='manage_task') {
    out={content:latest.content.includes('已派单')?'图文专员已接到后台派单。':'派单没有受理。'};
  } else if(latest.role==='user' && String(latest.content).includes('的后台派单：准备后台交付样例')) {
    out=tool('write',{path:join(root,'background-note.md'),content:'本次后台核对为 17 台'});
  } else if(latest.role==='tool' && String(history.at(-2)?.tool_calls?.[0]?.function.arguments).includes('background-note.md')){
    out={content:'已核对，本次为 17 台。'};
  } else if (latest.content === '图文专员最近交付了什么？') {
    out = tool('inspect_work',{scope:'bot',botId:ids.writer});
  } else if (latest.role==='tool' && history.at(-2)?.tool_calls?.[0]?.function?.name==='inspect_work') {
    const work=JSON.parse(latest.content);
    out={content:'可见工作状态：'+work.recent.map(r=>r.state).join('、')+'。可见文件：'+work.recent.flatMap(r=>r.deliveries || []).join('、')};
  } else if (latest.content === '打开本地验收网页') {
    out = tool('web_fetch',{url:'http://127.0.0.1:' + server.address().port + '/source-page'});
  } else if (latest.role === 'tool' && history.findLast(m=>m.role==='user')?.content === '打开本地验收网页') {
    out = {content:'此轮答复没有内嵌引用。'};
  } else if (latest.content === '请先处理新指令') out = {content:'已单独处理新指令。'};
  else if (JSON.stringify(groupRequest)?.includes('引导验收：先整理意见')) {
    await finishGuidedReply.promise;
    out={content:'已按本轮补充调整。'};
  }
  else if (latest.content === '请分别查证三项产品信息。') {
    out = {content:'我会分别核对发布记录、来源引用和支持平台。',tool_calls:topics.map((query,index)=>({
      index,id:'lookup-'+index,type:'function',function:{name:'web_search',arguments:JSON.stringify({query})}
    }))};
  } else if (latest.role === 'tool' && history.findLast(m=>m.role==='user')?.content === '请分别查证三项产品信息。') {
    out = {content:'已取得前两项检索结果。平台查询未成功，该项仍待核实。'};
  } else if (latest.content === '请生成 **HTML 阅读样例**。') out = tool('write', {
    path: join(root, 'reading.html'),
    content: '<!doctype html><html><body><h1>交付摘要</h1><details open><summary>核对依据</summary><p>原始记录</p></details><pre>reading.html</pre></body></html>',
  });
  else if (latest.role === 'tool' && String(history.at(-2)?.tool_calls?.[0]?.function.arguments).includes('reading.html'))
    out = { content: '已生成 HTML 阅读样例。' };
  else if (latest.content === '检查命令审批') out = tool('bash', { command: 'echo approved>>shell-marker.txt && type shell-output.txt' });
  else if (latest.content === '检查长日志诊断') out = tool('bash', { command: 'call .\\shell-diagnostic.cmd' });
  else if (latest.role === 'tool' && latest.content.includes('desktop-diagnostic-summary'))
    out = {content:'已收到命令的长日志回执。'};
  else if (latest.role === 'tool' && history.at(-2)?.tool_calls?.[0]?.function.name === 'bash')
    out = { content: /拒绝|cancelled/i.test(latest.content) ? '命令未执行' : latest.content.trim() };
  else if(latest.content==='Phase 4 edit') out={content:'Edited answer'};
  else if(latest.content==='Phase 4 aside') out={content:'Aside answer'};
  else if (latest.content === 'OK?' && !body.tools?.length) out = { content: 'OK' };
  else if (latest.role === 'user' && latest.content === '预算 $500') out = { content: '已收到预算金额。' };
  else if (latest.role === 'user' && String(latest.content).startsWith('请 @预算专员')) {
    out = { content: latest.content.includes(ids.finance) ? '已接到预算核对请求。' : '点名身份缺失' };
  }
  else if (history.some((m) => m.role === 'user' && String(m.content).includes('引用验收') && String(m.content).includes('[引用 MCP 服务 资料查询'))) {
    const lastTool = history.at(-2)?.tool_calls?.[0]?.function?.name;
    if (latest.role !== 'tool') out = tool('mcp_search', { server:'资料查询', query:'lookup_note' });
    else if (lastTool === 'mcp_search' && latest.content.includes('lookup_note'))
      out = tool('mcp_call', { id:'mcp:资料查询:tool:lookup_note', args: {} });
    else if (lastTool === 'mcp_call' && latest.content.includes('note-41')) {
      const message = history.find((m) => m.role === 'user' && String(m.content).includes('引用验收'));
      out = tool('read', { path: message.content.split('\n').find((line) => line.endsWith('预算 说明.md')) });
    } else out = { content: lastTool === 'read' && latest.content.includes('本机检索样例')
      ? '引用工具返回 note-41，已读取选中的文件。' : '未取得引用材料' };
  }
  else if (latest.role === 'user' && String(latest.content).startsWith('请创建同事：')) {
    out = tool('manage_bot',{action:'create', name: latest.content.split('：')[1], role: '核对图片中的数字，向接单同事反馈结果。', connection: ids.visualService, model: 'vision-review' });
  } else if (latest.role === 'tool' && history.at(-2)?.tool_calls?.[0]?.function?.name === 'manage_bot')
    out = { content: '已处理本次创建申请。' };
  else if (history.some((m) => JSON.stringify(m.content).includes('交换样图核验'))) {
    const image = history.flatMap((m) => Array.isArray(m.content) ? m.content : []).find((x) => x.type === 'image_url');
    swappedImages.push(image?.image_url?.url);
    out = { content: image ? '图上是 v8' : '没有收到原图' };
  } else if (history.some((m) => m.role === 'user' && String(m.content).includes(swapQuestion))) {
    textModelImageCounts.push(history.flatMap((m) => Array.isArray(m.content) ? m.content : [])
      .filter((block) => block.type === 'image_url').length);
    const lastTool = history.at(-2)?.tool_calls?.[0]?.function?.name;
    if (latest.role !== 'tool') out = tool('team_roster', {});
    else if (lastTool === 'team_roster') {
      const target = JSON.parse(latest.content).bots.find((b) => b.configured && b.capabilities.imageInput);
      const reference = history.findLast((m) => m.role === 'user' && String(m.content).includes(swapQuestion)).content.match(/img:[a-f0-9]{32}/)[0];
      out = tool('delegate_to_bot', { botId: target.id, goal: '交换样图核验', imageRefs: [reference] });
    } else out = { content: latest.content };
  }
  else if(typeof groupRequest==='string' && groupRequest.includes('上次中断现场：')){
    if(latest.role!=='tool')out=tool('read',{path:notes});
    else if(history.at(-2)?.tool_calls?.[0]?.function.name==='read')out=tool('duty_verify_state',{outcome:'complete',reason:'已核实记录'});
    else out={content:'已核对上次交付，本次无需重复写入。'};
  }
  else if (
    history.some(
      (m) =>
        m.role === 'user' && typeof m.content === 'string' && m.content.includes('执行长期职责。')
    )
  ) {
    if (latest.role !== 'tool') {
      dutyChecks++;
      out = dutyChecks===4 ? tool('todo_create',{subject:'核对职责试跑结果'}) : tool('read', { path: notes });
    } else if (dutyChecks===4) {
      await finishDutyReport.promise;
      out={content:'试跑完成，已核对本次巡查记录。'};
    } else if (
      history.at(-2)?.tool_calls?.[0]?.function?.name === 'read' &&
      String(latest.content).includes('缺负责人')
    ) {
      out = tool('duty_submit_suggestion',{topic:'missing-owner',body:'记录缺负责人，需要补查负责人吗？'});
    } else if(dutyChecks===2 && history.at(-2)?.tool_calls?.[0]?.function.name==='duty_submit_suggestion' &&
      !history.some(m=>m.tool_calls?.some(t=>t.function.arguments.includes('核对清单乙')))){
      const topic=history.at(-2).tool_calls[0].function.arguments.includes('核对清单甲')?'核对清单乙':'核对清单甲';
      out=tool('duty_submit_suggestion',{topic,body:topic});
    } else if(history.at(-2)?.tool_calls?.[0]?.function?.name!=='duty_mark_quiet') {
      out=tool('duty_mark_quiet',{reason:'没有其他变化'});
    } else out = {content:'已静默结束。'};
  } else if (
    body.model === 'writer' &&
    history.some(
      (m) => m.role === 'user' && JSON.stringify(m.content).includes('@图文专员 请复核发布说明')
    )
  ) {
    const mixed = history.find(
      (m) => Array.isArray(m.content) && m.content.some((x) => x.type === 'image_url')
    );
    const prompt = mixed?.content.find((x) => x.type === 'text')?.text || '';
    if (!prompt.includes('会议速记')) out = { content: '本次未收到指定技能或图片' };
    else if (latest.role !== 'tool') {
      const image = mixed.content.find((x) => x.type === 'image_url');
      if (/^data:image\/png;base64,/.test(image.image_url.url)) {
        reviewImages++;
        receivedImage = image.image_url.url;
      }
      out = tool('skill', { skill: '会议速记' });
    } else if (history.at(-2)?.tool_calls?.[0]?.function?.name === 'skill') {
      if (String(latest.content).includes('交付日')) skillReads++;
      else throw Error('技能验收失败 '+String(latest.content).slice(0,250));
      out = tool('read', {
        path: prompt
          .split('\n')
          .find((line) => line.trim().endsWith('release.md'))
          .trim(),
      });
    } else {
      reviewReads++;
      const version = String(latest.content).match(/明细显示 (v\d+)/)?.[1];
      out = {
        content: version
          ? '已复核发布说明，文件正文中的版本是 ' + version + '。'
          : '缺少版本依据。',
      };
    }
  } else if (body.model === 'writer') {
    const delegated = history.find(
      (m) => m.role === 'user' && String(m.content).includes('来自 发布专员')
    );
    if (delegated) {
      const version = String(delegated.content).match(/明细 (v\d+)/)?.[1];
      if (!version && latest.role !== 'tool') out = tool('read', { path: notes });
      else {
        await firstConsult;
        out = { content: version ? '明细显示 ' + version + '。' : '需要补充发布版本。' };
      }
    } else if (latest.role !== 'tool') out = tool('read', { path: notes });
    else if (history.at(-2)?.tool_calls?.[0]?.function?.name === 'read')
      out = tool('write', { path: minutes, content: '# 行动项\n图文专员 · 周五' });
    else
      out = {
        content: String(latest.content).includes('拒绝') ? '已保留原文件。' : '已交付行动项。',
      };
  } else {
    const version = history
      .filter((m) => m.role === 'user')
      .map((m) => String(m.content))
      .join(' ')
      .match(/补充明细，版本 (v\d+)/)?.[1];
    if (latest.role !== 'tool')
      out = tool('delegate_to_bot', {
        botId: ids.writer,
        goal: '请核对发布版本',
        material: version ? '明细 ' + version : '',
      });
    else if (history.at(-2)?.tool_calls?.[0]?.function?.name === 'delegate_to_bot')
      out = String(latest.content).includes('需要补充')
        ? { content: '需要补充发布版本。' }
        : tool('write', { path: release, content: '# 发布说明\n' + latest.content + '\n\n```mermaid\nflowchart LR\n A[登记] --> B[复核]\n```\n\n占比 $a_1 / b$。' });
    else
      out = {
        content: '# 发布说明已交付。\n已根据补件确认版本为 ' + version + '。\n\n    release.md',
      };
  }
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  const chunk = (delta, finish_reason) =>
    res.write(
      'data: ' + JSON.stringify({ choices: [{ index: 0, delta, finish_reason }],
        ...(finish_reason ? {usage:{prompt_tokens:1200,completion_tokens:40,total_tokens:1240}} : {}) }) + '\n\n'
    );
  if (body.model === 'writer' && firstWriter && body.tools?.length && out.tool_calls?.[0]?.function.name === 'read') {
    firstWriter = false;
    await waitFrame.promise;
    chunk({ reasoning_content: 'fixture-private-thinking' }, null);
    await thinkFrame.promise;
    chunk({content:'我先查看会议笔记。'}, null);
    announceWrite = true;
  } else if (announceWrite && out.tool_calls?.[0]?.function.name === 'write') {
    chunk({content:'笔记已核对，接下来整理行动项。'}, null);
    announceWrite = false;
  }
  if (out.content?.includes('文件正文中的版本是')) await groupFrame.promise;
  chunk(out, null);
  chunk({}, out.tool_calls ? 'tool_calls' : 'stop');
  res.end('data: [DONE]\n\n');
});
let baseUrl;
if (!liveTeam && process.env.KBOT_MANAGED_LIVE !== '1') {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  baseUrl = 'http://127.0.0.1:' + server.address().port + '/v1';
  desktopEnv.KODAX_WEB_SEARCH_ENDPOINT = 'http://127.0.0.1:' + server.address().port + '/lookup';
}
const delay = (n) => new Promise((r) => setTimeout(r, n));
async function until(fn, desc) {
  let last;
  for (let n = 0; n < 120; n++) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (e) {
      last = e;
    }
    await delay(100);
  }
  throw Error(desc + ' ' + (last?.message ?? ''));
}
let child,
  socket,
  logs = '';
async function open() {
  child = spawn(
    executable,
    // Animation assertions exercise a visible renderer even when another desktop window covers the test.
    ['--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0',
      '--disable-features=CalculateNativeWinOcclusion','--disable-backgrounding-occluded-windows', ...appArgs],
    { cwd: root, env: desktopEnv, stdio: ['ignore', 'pipe', 'pipe'] }
  );
  child.stdout.on('data', (d) => {
    logs = (logs + d).slice(-2200);
  });
  child.stderr.on('data', (d) => {
    logs = (logs + d).slice(-2200);
  });
  const target = await until(async () => {
    const match = logs.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/);
    if (!match) return;
    return (await (await fetch('http://127.0.0.1:' + match[1] + '/json/list')).json()).find((t) =>
      t.url.endsWith('index.html')
    );
  }, '窗口没有就绪');
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await once(socket, 'open');
  let sequence = 0;
  const waiters = new Map();
  socket.onmessage = (e) => {
    const m = JSON.parse(e.data),
      resolve = waiters.get(m.id);
    if (resolve) {
      waiters.delete(m.id);
      resolve(m);
    }
  };
  const command = async (method, params) => {
    const id = ++sequence;
    const p = new Promise((resolve) => waiters.set(id, resolve));
    socket.send(JSON.stringify({ id, method, params }));
    let timer;
    const r = await Promise.race([
      p,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error('桌面操作超时 ' + method)), 12000);
      }),
    ]).finally(() => {
      clearTimeout(timer);
      waiters.delete(id);
    });
    if (r.error) throw Error(r.error.message);
    return r;
  };
  const evaluate = async (expression) => {
    const r = await command('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (r.result?.exceptionDetails)
      throw Error(
        r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text
      );
    return r.result?.result.value;
  };
  // In a visible Electron window a larger emulated viewport is clipped by the native frame.
  const viewportSize = () => evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve({width:innerWidth,height:innerHeight}))))');
  let native;
  evaluate.viewport = async (width, height) => {
    if (width == null || !native) {
      await command('Emulation.clearDeviceMetricsOverride');
      native = await viewportSize();
    }
    if (width != null) {
      await command('Emulation.setDeviceMetricsOverride', {
        width:Math.min(width,native.width), height:Math.min(height,native.height),
        deviceScaleFactor:0, mobile:false
      });
      await until(async () => {
        const actual = await viewportSize();
        assert.ok(Math.abs(actual.width-Math.min(width,native.width))<=1 && Math.abs(actual.height-Math.min(height,native.height))<=1,
          JSON.stringify({actual,native,width,height}));
        return true;
      }, '页面未完成尺寸切换');
    }
    return native;
  };
  evaluate.screen = narrow => narrow ? evaluate.viewport(726,623) : evaluate.viewport();
  evaluate.reduced = (value) =>
    command('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-reduced-motion', value }],
    });
  evaluate.forcedColors = enabled => command('Emulation.setEmulatedMedia',{
    features:enabled?[{name:'forced-colors',value:'active'}]:[],
  });
  evaluate.typeText = (text) => command('Input.insertText', { text });
  evaluate.composeText = text => command('Input.imeSetComposition',{text,selectionStart:text.length,selectionEnd:text.length});
  evaluate.mouseButton=(type,point)=>command('Input.dispatchMouseEvent',{type,...point,button:'left',clickCount:1});
  evaluate.findChat = async () => {
    for (const type of ['keyDown', 'keyUp'])
      await command('Input.dispatchKeyEvent', { type, modifiers: 2, key: 'k', code: 'KeyK', windowsVirtualKeyCode: 75 });
  };
  evaluate.press = async (key) => {
    for (const type of ['keyDown', 'keyUp'])
      await command('Input.dispatchKeyEvent', { type, key, code: key, windowsVirtualKeyCode: key === 'Enter' ? 13 : 9,
        ...(key === 'Enter' && type === 'keyDown' ? {text:'\r'} : {}) });
  };
  evaluate.escape = async () => {
    for (const type of ['keyDown', 'keyUp'])
      await command('Input.dispatchKeyEvent', {
        type,
        key: 'Escape',
        code: 'Escape',
        windowsVirtualKeyCode: 27,
      });
  };
  evaluate.capture = async (name, selector) => {
    if (!process.env.KBOT_UI_CAPTURE_DIR) return;
    await evaluate('document.fonts.ready.then(()=>true)');
    await until(() => evaluate('document.querySelector("#notice").hidden'), '提示未消退');
    const clip = selector && await evaluate(`(() => {
      const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
      return {x: r.left + scrollX, y: r.top + scrollY, width: r.width, height: r.height, scale: 1};
    })()`);
    const { result } = await command('Page.captureScreenshot', { format: 'png', ...(clip ? { clip } : {}) });
    await mkdir(process.env.KBOT_UI_CAPTURE_DIR, { recursive: true });
    await writeFile(
      join(process.env.KBOT_UI_CAPTURE_DIR, name + '.png'),
      Buffer.from(result.data, 'base64')
    );
  };
  evaluate.dropFiles = async (files, selector = '#input') => {
    const { x, y } = await evaluate(
      '(()=>{const b=document.querySelector('+JSON.stringify(selector)+').getBoundingClientRect();return {x:b.x+b.width/2,y:b.y+b.height/2}})()'
    );
    for (const type of ['dragEnter', 'dragOver', 'drop'])
      await command('Input.dispatchDragEvent', {
        type,
        x,
        y,
        data: { items: [], files, dragOperationsMask: 1 },
      });
  };
  await until(
    () => evaluate('!!document.querySelector("#speaker")?.dataset.chat'),
    '未显示 KBot'
  );
  await evaluate('Object.defineProperty(navigator,"clipboard",{configurable:true,value:{writeText:async()=>{},readText:async()=>"",read:async()=>[],write:async()=>{}}});true');
  return evaluate;
}

async function verifyClipboard(ev) {
  async function paste(text, pathlessFile = false) {
    await ev('(()=>{const d=new DataTransfer(); d.setData("text/plain",'+JSON.stringify(text)+');'+
      (pathlessFile ? 'd.items.add(new File(["x"],"notes.txt"));' : '')+
      'const input=document.querySelector("#input");input.replaceChildren();input.dispatchEvent(new ClipboardEvent("paste",{clipboardData:d,bubbles:true,cancelable:true}));})()');
  }
  await writeFile(clipboardFixture, [notes, root].map(p => pathToFileURL(p).href).join('\n'));
  await paste('notes.txt', true);
  await until(() => ev('!!document.querySelector("#input .ref-file") && !!document.querySelector("#input .ref-folder")'), '原生文件列表未生成文件和目录芯片');
  // Leave unrelated native file data available while pasting an event-owned image and path.
  await ev(`(() => {
    const data = new DataTransfer();
    const png = document.createElement('canvas').toDataURL('image/png').split(',')[1];
    data.items.add(new File([Uint8Array.from(atob(png), c => c.charCodeAt(0))], 'image.png', {type:'image/png'}));
    const input = document.querySelector('#input');
    input.replaceChildren();
    input.dispatchEvent(new ClipboardEvent('paste', {clipboardData:data, bubbles:true, cancelable:true}));
  })()`);
  await until(() => ev('!!document.querySelector("#input .ref-image img") && !document.querySelector("#input .ref-file")'), '事件截图被系统剪贴板中的文件替换');
  const local = join(root, '中文 空格.txt');
  await writeFile(local, 'fixture');
  await paste(pathToFileURL(local).href);
  await until(() => ev('document.querySelector("#input .ref-file")?.dataset.reference === '+JSON.stringify(local)), '本地 URI 未转换为路径');
  await writeFile(clipboardFixture, '');
  for (const value of ['普通文本','decrypted/wechat/keys.json', pathToFileURL(join(root, '不存在.txt')).href]) {
    await paste(value);
    await until(() => ev('document.querySelector("#input").textContent === '+JSON.stringify(value)), '粘贴原文未保留');
  }
  const image = join(root, '本地截图.png');
  const png = await ev('document.createElement("canvas").toDataURL("image/png").split(",")[1]');
  await writeFile(image, Buffer.from(png, 'base64'));
  await paste('"' + image + '"');
  await until(() => ev('!!document.querySelector("#input .ref-image img")'), '本地图片未生成缩略图');
  await ev('document.querySelector("#input .ref-image .ref-label").click()');
  assert.equal(await ev('document.querySelector("#imageViewer[open] #imageSourcePath")?.textContent'), image);
  await ev('document.querySelector("#imageAsPath").click()');
  await until(() => ev('document.querySelector("#input .ref-file")?.dataset.reference === '+JSON.stringify(image)), '图片未转为路径引用');
  await ev('document.querySelector("#input .ref-file .ref-label").click()');
  assert.equal(await ev('document.querySelector("#referencePath").value'), image);
  await ev('document.querySelector("#pathText").click()');
  assert.equal(await ev('document.querySelector("#input").textContent'), image);
  for (const target of ['#thread','#input']) {
    await ev('document.querySelector("#input").replaceChildren()');
    await ev.dropFiles([notes, root], target);
    await until(() => ev('!!document.querySelector("#input .ref-file") && !!document.querySelector("#input .ref-folder")'), target + ' 未接收拖入文件');
  }
}
async function close() {
  socket?.close();
  if (child && child.exitCode === null) {
    const ended = once(child, 'exit');
    child.kill();
    await ended;
  }
  logs = '';
}
async function verifyGroupWaves(ev) {
  const api=(op,arg)=>ev('window.kbot.call('+JSON.stringify(op)+','+JSON.stringify(arg)+')');
  const members=[];
  for (const [name,model] of [['主持人','wave-owner'],['产品评审','wave-product'],['研发评审','wave-engineer']]) {
    const connection=await api('saveConnection',{name,protocol:'openai',baseUrl,model,apiKey:'fixture-key'});
    members.push(await api('saveBot',{name,model,connection}));
  }
  const chat=await api('createGroup',{title:'并行验收',members,owner:members[0]});
  const button=JSON.stringify('chat-'+chat);
  await until(()=>ev('!!document.getElementById('+button+')'),'群入口未就绪');
  await ev('document.getElementById('+button+').click()');
  await until(()=>ev('document.querySelector("#speaker").dataset.chat==='+JSON.stringify(chat)),'未打开群聊');
  await ev('document.querySelector("#input").focus()');
  await ev.typeText('@所有人 桌面独立盲评');
  await ev.press('Enter');
  try {
    await until(()=>ev('document.querySelectorAll(".group-speaker").length===2'),'未显示两位并行发言人');
    const queue=await ev('document.querySelector(".group-queue").textContent');
    assert.match(queue,/本轮发言队列.*主持人 · 收口（待发言）/);
    await until(()=>new Set(waveRequests).size===2,'回环供应商未同时收到两个独立模型请求');
    for(const name of ['产品评审','研发评审']) assert.ok(queue.includes(name+'（进行中）'));
  } finally {finishWave.resolve();}
  await until(async()=>(await api('snapshot',chat)).messages.at(-1)?.body==='综合两份评审，建议先试行','群主未收到两份公开意见');
}
async function verifyRoomMentions(ev) {
  const api=(method,args)=>ev('window.kbot.call('+JSON.stringify(method)+','+JSON.stringify(args)+')');
  await api('saveConnection',{name:'回环',protocol:'openai',baseUrl,model:'writer',apiKey:'fixture-key'});
  await api('createGroup',{title:'全员点名',members:['kbot']});
  const query=async text=>{
    await ev('document.querySelector("#input").replaceChildren();document.querySelector("#input").focus()');
    await ev.typeText(text);
    await until(()=>ev('!document.querySelector("#attachMenu").hidden'),'点名菜单未打开');
  };
  const first=()=>ev('document.querySelector("#attachMenu button.highlighted")?.textContent');
  await query('@all');
  assert.notEqual(await first(),'@所有人');
  await ev.escape();
  await until(()=>ev('(()=>{const b=[...document.querySelectorAll("#recentList .chat")].find(b=>b.textContent.includes("全员点名"));b?.click();return !!b})()'),'群入口未就绪');
  await until(()=>ev('document.querySelector("#head").innerText.includes("全员点名")'),'群聊未打开');
  for(const token of ['@','＠所有人','@all']){
    await query(token);
    assert.equal(await first(),'@所有人',token);
    await ev.press('Enter');
    assert.equal(await ev('document.querySelector("#input .ref-all .ref-label")?.textContent'),'@所有人');
  }
  await ev.typeText(' 只讨论');
  await ev('document.getElementById("send").click()');
  await until(()=>ev('document.querySelector("#thread .ref-all .ref-label")?.textContent==="@所有人"'),'已发消息未渲染全员芯片');
}
async function verifyRoomOwner(ev) {
  const click=id=>ev('document.getElementById('+JSON.stringify(id)+').click()');
  const peer=await ev('window.kbot.call("saveBot",{name:"验收专员"})');
  await until(()=>ev('document.getElementById("recentList").innerText.includes("验收专员")'),'验收同事未就绪');
  await click('addGroup');
  const owner='document.querySelector("#form [name=owner]")';
  assert.ok(await ev('!!'+owner),'建群表单应显示群主');
  const toggle=id=>ev('document.querySelector('+JSON.stringify('#memberList input[value="'+id+'"]')+').click()');
  await toggle(peer);
  assert.equal(await ev(owner+'.value'),peer);
  await toggle('kbot');
  assert.equal(await ev(owner+'.value'),'kbot');
  await ev(owner+'.value='+JSON.stringify(peer)+';'+owner+'.dispatchEvent(new Event("change",{bubbles:true}))');
  await ev('document.querySelector("#form [name=charter]").value="审阅发布方案";document.querySelector("#form [name=title]").value="群主验收"');
  await click('save');
  await until(()=>ev('document.getElementById("head").innerText.includes("审阅发布方案")'),'群顶栏未显示公告');
  await click('profile');
  const badge=()=>ev('document.querySelector("#panel .group-owner-badge")?.parentElement.textContent');
  assert.match(await badge(),/验收专员/);
  await ev('[...document.querySelectorAll("#panel button")].find(b=>b.textContent.includes("编辑群名与成员")).click()');
  assert.equal(await ev(owner+'.value'),peer);
  await toggle(peer);
  assert.deepEqual(await ev('[...'+owner+'.options].map(o=>o.value).filter(Boolean)'),['kbot']);
  await ev('document.querySelector("#form [name=charter]").value="整理结论"');
  await click('save');
  await until(()=>ev('document.getElementById("head").innerText.includes("整理结论")'),'公告修改未生效');
  await until(async()=>String(await badge()).includes('KBot'),'继任群主徽章未更新');
  assert.ok(await ev('document.getElementById("thread").innerText.includes("原群主已离开，群主已自动变更为 KBot")'));
}
async function verifyOffline(ev) {
  if (process.platform === 'win32') {
    const script = fileURLToPath(new URL('./taskbar-details.ps1', import.meta.url));
    const {stdout} = await promisify(execFile)('powershell.exe',
      ['-NoProfile','-File',script,String(child.pid)], {windowsHide:true});
    const details = JSON.parse(stdout);
    const appDir = packagedExe ? join(dirname(executable),'resources','app') : resolve(appArgs[0]);
    assert.equal(details.appId,packagedExe ? 'ai.kodax.kbot.workbench' : 'ai.kodax.kbot.workbench.dev');
    assert.equal(details.executableName,'KBot.exe');
    assert.equal(details.productName,'KBot');
    assert.equal(details.icon,join(appDir,'desktop','icons','kbot.ico')+',0');
    const pe = await import('resedit');
    const binary = pe.NtExecutable.from(await readFile(executable),{ignoreCert:true});
    const {entries} = pe.NtExecutableResource.from(binary);
    const [group] = pe.Resource.IconGroupEntry.fromEntries(entries);
    const bytes = image => Buffer.from(image.isRaw() ? image.bin : image.generate());
    const expected = pe.Data.IconFile.from(await readFile(join(appDir,'desktop','icons','kbot.ico')));
    assert.deepEqual(group.getIconItemsFromEntries(entries).map(bytes),expected.icons.map(frame=>bytes(frame.data)));
    assert.equal(details.name,'KBot');
    assert.equal(details.command,packagedExe ? '"'+executable+'"' : '"'+executable+'" "'+appDir+'"');
  }
  const click = (id) => ev('document.getElementById(' + JSON.stringify(id) + ').click()');
  async function assertPortraitMoves(selector) {
    const svg = JSON.stringify(selector+' svg');
    await ev(`{
      const portrait = document.querySelector(${svg});
      portrait.scrollIntoView({block:'nearest'});
      window.portraitSample = {portrait, pose:portrait.innerHTML};
    }`);
    await until(() => ev(`{
      const {portrait, pose} = window.portraitSample;
      portrait === document.querySelector(${svg}) && portrait.innerHTML !== pose;
    }`), '头像没有持续播放动画 '+selector).catch(async error=>{
      const details=await ev(`(() => {
        const p=document.querySelector(${svg}),a=p?.closest('.botui-avatar')?.botAvatar;
        return {same:p===window.portraitSample.portrait,visibility:document.visibilityState,
          reduced:matchMedia('(prefers-reduced-motion: reduce)').matches,box:p?.getBoundingClientRect().toJSON(),
          playing:a?.playing,visible:a?.visible,still:a?.static};
      })()`);
      throw Error(error.message+' '+JSON.stringify(details));
    });
    await ev('delete window.portraitSample');
  }
  const btn = async (selector, word) => {
    await until(
      () =>
        ev(
          '(()=>{const b=[...document.querySelectorAll(' +
            JSON.stringify(selector) +
            ')].find(e=>e.textContent.includes(' +
            JSON.stringify(word) +
            '));if(!b || b.disabled)return false;b.click();return true})()'
        ),
      '找不到 ' + word
    );
  };
  const centerAction = async (kind, action) => {
    const selector = '#teamCenter [data-kind="'+kind+'"] [data-action="'+action+'"]';
    await until(()=>ev('(() => {const b=document.querySelector('+JSON.stringify(selector)+');if(!b || b.disabled)return false;const details=b.closest("details");if(details && !details.open)details.querySelector("summary").click();if(!b.getClientRects().length)return false;b.click();return true;})()'),
      '总控缺少可用操作 '+kind+'/'+action);
  };
  const save = async (values) => {
    await ev(
      'Object.entries(' +
        JSON.stringify(values) +
        ').forEach(([k,v])=>document.querySelector("#form").elements.namedItem(k).value=v); document.querySelector("#save").click()'
    );
    await until(() => ev('!document.querySelector("#modal").open'), '表单保存失败');
  };
  await ev.capture('first-run');
  assert.equal(
    await ev('document.querySelector("#primaryBot").innerText.includes("常驻主 Bot")'),
    true
  );
  assert.equal(await ev('document.querySelector("#recentList").childElementCount'), 0);
  await click('collapse');
  assert.equal(await ev('document.querySelector("#expand").getClientRects().length'), 1);
  await click('expand');
  const snapshot = () => ev('window.kbot.call("snapshot","kbot")');
  await ev('document.querySelector("#input").focus()');
  await ev.typeText('/');
  await until(() => ev('!document.querySelector("#attachMenu").hidden && document.querySelector("#attachMenu").innerText.includes("管理技能")'), '空档案的 / 应提供配置入口');
  await ev.escape();
  await ev('document.querySelector("#input").textContent=""');
  await ev('document.querySelector("#input").textContent="尚未发送的委托"');
  await btn('#thread button', '添加模型连接');
  const openBuiltin = (label = '添加密钥') =>
    btn('#connectionList [data-provider=deepseek] button', label);
  assert.ok(
    await ev(
      'document.querySelectorAll("#connectionList [data-provider]").length >= 14 && !document.querySelector("#connectionForm")'
    )
  );
  await ev.capture('provider-catalog');
  await openBuiltin();
  await ev.capture('provider-key');
  assert.ok(
    await ev(
      '!document.querySelector("#connectionForm [name=baseUrl]") && document.querySelector("#connectionForm select[name=model]").length>=2'
    )
  );
  assert.ok(
    await ev('document.activeElement.matches("article[data-provider=deepseek] input[name=apiKey]")')
  );
  await ev.typeText('test-only-not-a-real-key');
  await click('saveConnection');
  await until(() => ev('document.querySelector("#software").hidden'), '未从内置配置回到原私聊');
  const preset = (await snapshot()).connections.find((c) => c.builtin === 'deepseek');
  await click('modelChip');
  await ev(
    'const f=document.querySelector("#botForm"); f.elements.connection.value=' +
      JSON.stringify(preset.id) +
      '; f.elements.connection.dispatchEvent(new Event("change"));f.elements.model.value=' +
      JSON.stringify(preset.models[1])
  );
  await ev.capture('bot-provider-model');
  await ev('document.querySelector("#botForm").requestSubmit()');
  await until(
    () =>
      ev(
        'document.querySelector("#modelChip").textContent===' +
          JSON.stringify('Bot 模型 · ' + preset.models[1])
      ),
    '未应用内置模型'
  );
  assert.equal((await snapshot()).connections.length, 1);
  assert.equal(requests.length, 0);
  await click('configClose');
  await click('services');
  await openBuiltin('更新密钥');
  assert.equal(await ev('document.querySelector("#connectionForm").elements.apiKey.value'), '');
  await ev.typeText('test-key-rotated');
  await click('revealKey');
  assert.equal(await ev('document.querySelector("#connectionForm").elements.apiKey.type'), 'text');
  await click('saveConnection');
  await until(() => ev('!document.querySelector("#connectionForm")'), '更新密钥未完成');
  await openBuiltin('移除密钥');
  await save({});
  assert.equal((await snapshot()).bots.find((b) => b.id === 'kbot').model, preset.models[1]);
  assert.equal((await snapshot()).connections[0].credentialSource, 'none');
  assert.equal((await snapshot()).connections[0].ready, false);
  assert.equal(
    await ev('[...document.querySelectorAll(".provider-stats div")].find(d=>d.textContent.includes("默认供应商"))?.querySelector("b")?.textContent'),
    '未设置'
  );
  assert.equal(await ev('document.querySelector("#connectionList [data-provider=deepseek]").classList.contains("default-provider")'), false);
  await click('judgeTab');
  assert.equal(
    await ev('[...document.querySelector("[name=judge]").options].some(o=>o.value===' + JSON.stringify(preset.id) + ')'),
    false
  );
  await click('returnChat');
  await click('modelChip');
  assert.equal(
    await ev('(()=>{const o=[...document.querySelector("#botForm").elements.connection.options].find(x=>x.value===' + JSON.stringify(preset.id) + ');return Boolean(o && o.selected && o.disabled && o.textContent.includes("无密钥"));})()'),
    true
  );
  assert.match(await ev('document.querySelector("#botForm [data-engine-status]").textContent'), /未配置密钥/);
  await click('configClose');
  await click('add');
  assert.equal(
    await ev('[...document.querySelector("#form").elements.connection.options].some(o=>o.value===' + JSON.stringify(preset.id) + ')'),
    false
  );
  await click('closeDialog');
  await click('services');
  await openBuiltin();
  await click('removeConnection');
  await save({});
  await click('returnChat');
  await btn('#thread button', '添加模型连接');
  await click('addCustom');
  async function fillConnection(model) {
    const values = { name: model, baseUrl, model, apiKey: 'example-' + model };
    await ev(
      'for(const [k,v] of Object.entries(' +
        JSON.stringify(values) +
        '))document.querySelector("#connectionForm").elements.namedItem(k).value=v'
    );
  }
  await fillConnection('writer');
  await ev('document.querySelector("[name=imageInput]").checked=true');
  const beforeProbe = requests.length;
  await click('probe');
  await until(
    () => ev('document.querySelector("#probeResult").textContent.includes("已连接")'),
    '草稿连接测试失败'
  );
  assert.equal(requests.length, beforeProbe + 1);
  assert.equal((await snapshot()).connections.length, 0);
  await click('saveConnection');
  await until(
    () =>
      ev(
        'document.querySelector("#software").hidden && document.querySelector("#modelChip").textContent==="Bot 模型 · writer"'
      ),
    '首次设置没有返回原私聊'
  );
  assert.equal(await ev('document.querySelector("#input").textContent'), '尚未发送的委托');
  await click('services');
  await click('addCustom');
  await fillConnection('publisher');
  await click('saveConnection');
  await until(
    () => ev('document.querySelectorAll("#connectionList .configured").length===2'),
    '第二个模型连接未保存'
  );
  await ev.capture('software-settings');
  await click('judgeTab');
  assert.ok(await ev('document.querySelector("[name=judge]").options.length===3'));
  async function setDefaultPermission(mode) {
    await ev(`(()=>{const select=document.querySelector('[name=defaultNewBotMode]');select.value=${JSON.stringify(mode)};select.dispatchEvent(new Event('change',{bubbles:true}));})()`);
    await until(async () => (await snapshot()).settings.defaultNewBotMode === mode, '默认权限未保存');
  }
  await setDefaultPermission('full-access');
  await click('usagePage');
  await click('compactionTab');
  async function saveThreshold(container,percent,tokens){
    await ev(`(()=>{const f=document.querySelector(${JSON.stringify(container)}+' .compaction-form'); f.elements.percent.value=${percent}; f.elements.tokens.value=${JSON.stringify(tokens)}; f.requestSubmit();})()`);
  }
  await saveThreshold('#settingsBody',72,'');
  await until(async()=>(await snapshot()).settings.compaction.percent===72,'全局压缩阈值未保存');
  await click('returnChat');
  await click('contextGauge');
  await until(()=>ev('document.querySelector("#chatCompaction summary").textContent.includes("72%")'),'私聊未显示全局阈值');
  await ev('document.querySelector("#chatCompaction summary").click()');
  await saveThreshold('#chatCompaction',61,'120000');
  await until(()=>ev('document.querySelector("#chatCompaction summary").textContent.includes("此私聊")'),'私聊覆盖未显示');
  await ev('document.querySelector("#chatCompaction summary").click()');
  await btn('#chatCompaction button','恢复跟随全局');
  await until(()=>ev('document.querySelector("#chatCompaction summary").textContent.includes("72%")'),'私聊未恢复全局阈值');
  await ev('document.querySelector("#contextMenu").hidePopover()');
  await click('add');
  assert.equal(await ev('document.querySelector("#form [name=mode]").value'),'full-access');
  await click('closeDialog');
  await click('services');
  await click('judgeTab');
  await setDefaultPermission('ask-on-write');
  await click('extensions');
  await mkdir(join(fixtureSkills,'shared-summary'));
  await writeFile(join(fixtureSkills,'shared-summary','SKILL.md'),'---\nname: shared-summary\ndescription: 筛选合成样本\n---\n核对样本');
  await btn('#settingsBody button','刷新');
  await until(()=>ev('document.querySelector("#settingsBody").textContent.includes("本机共享技能") && document.querySelector("#settingsBody .skill-setting")?.textContent.includes("筛选合成样本")'),'本机共享技能没有显示描述');
  assert.ok(await ev('[...document.querySelectorAll("#settingsBody button")].some(b=>b.textContent==="打开目录") && !document.querySelector("#settingsBody").textContent.includes("移除 shared-summary")'));
  for(const theme of ['paper','obsidian','porcelain']) {
    assert.ok(await ev(`(()=>{
      const select=document.querySelector('#themeSelect');
      select.value='${theme}';select.dispatchEvent(new Event('change'));
      const row=document.querySelector('#settingsBody .skill-setting');
      return document.documentElement.dataset.theme===select.value && row.offsetHeight>0 &&
        row.scrollWidth<=row.clientWidth+1 && getComputedStyle(row.querySelector('small')).color!==getComputedStyle(document.body).backgroundColor;
    })()`),theme+' 主题下的共享技能列表显示异常');
  }
  const skillFolder=join(root,'速记来源');
  await mkdir(skillFolder);
  await writeFile(join(skillFolder,'SKILL.md'),'---\nname: 会议速记\n---\n核对交付日，使用 templates/note.md');
  await mkdir(join(skillFolder,'templates'));
  await writeFile(join(skillFolder,'templates','note.md'),'交付日：周五');
  await btn('#settingsBody button','从文件夹安装技能');
  assert.ok(await ev('!!document.querySelector("#pick-skill")'));
  await save({source:skillFolder});
  await ev('window.kbot.call("setBotCapabilities",{botId:"kbot",kind:"skill",enabledNames:["会议速记","shared-summary"]})');
  const installed=(await snapshot()).skills.find(s=>s.name==='会议速记').entryPath;
  assert.equal(await readFile(join(installed,'..','templates','note.md'),'utf8'),'交付日：周五');
  const archive=new JSZip();
  archive.file('release/SKILL.md','---\nname: 交付复核\n---\n读取样表');
  archive.file('release/sample.txt','样表');
  const zipPath=join(root,'技能包.zip');
  await writeFile(zipPath,await archive.generateAsync({type:'nodebuffer'}));
  await btn('#settingsBody button','从 ZIP 安装技能');
  await save({source:zipPath});
  assert.equal(await readFile(join((await snapshot()).skills.find(s=>s.name==='交付复核').entryPath,'..','sample.txt'),'utf8'),'样表');
  await btn('#settingsBody button','移除 交付复核');
  await save({});
  await btn('#settingsBody button','导入 MCP JSON');
  await save({config:JSON.stringify({mcpServers:{导入资料:{command:'node',args:['local.mjs'],env:{KEY:'fixture-key'}}}})});
  assert.deepEqual((await snapshot()).integrations.servers['导入资料'].env,{KEY:''});
  await btn('#settingsBody button','移除 导入资料');
  await save({});
  await btn('#settingsBody button', '添加MCP');
  await ev(
    'const tr=document.querySelector("#form").elements.transport;tr.value="http";tr.dispatchEvent(new Event("change"));document.querySelector("#add-secret").click();document.querySelector(".secret-name").value="Authorization";document.querySelector(".secret-value").value="Bearer local-mcp-demo"'
  );
  await save({ name: '资料查询', url: baseUrl });
  await btn('#settingsBody button', '编辑 资料查询');
  assert.equal(await ev('document.querySelector(".secret-value").value'), '');
  await click('closeDialog');
  await btn('#settingsBody button', '移除 资料查询');
  await save({});
  await click('returnChat');
  await ev('document.querySelector("#input").textContent=""');
  const dropped = [notes, fileURLToPath(new URL('../package.json', import.meta.url))];
  await ev.dropFiles(dropped);
  await until(
    () => ev('document.querySelectorAll("#input .ref-file").length===2'),
    '拖入文件未形成两个引用'
  );
  assert.deepEqual(
    await ev('[...document.querySelectorAll("#input .ref-file")].map(n=>n.dataset.reference)'),
    dropped
  );
  await btn('#input .ref-file button', '×');
  assert.equal(await ev('document.querySelectorAll("#input .ref-file").length'), 1);
  await ev('document.querySelector("#input").textContent=""');
  await ev(
    '(()=>{const d=new DataTransfer();d.setData("text/plain",' +
      JSON.stringify('"' + notes + '"') +
      ');document.querySelector("#input").dispatchEvent(new ClipboardEvent("paste",{clipboardData:d,bubbles:true,cancelable:true}));})()'
  );
  await until(
    () => ev('document.querySelector("#input .ref-file")?.dataset.reference===' + JSON.stringify(notes)),
    '粘贴路径未得到文件引用'
  );
  await btn('#input .ref-file button', '×');
  const addBot = async (name, model, mode) => {
    await click('add');
    const state = await snapshot();
    await save({
      name,
      connection: state.connections.find((c) => c.model === model).id,
      role: '核对工作资料',
      mode,
    });
    return (await snapshot()).bots.find((b) => b.name === name).id;
  };
  ids.writer = await addBot('图文专员', 'writer', 'ask-on-write');
  await ev('window.kbot.call("setBotCapabilities",{botId:'+JSON.stringify(ids.writer)+',kind:"skill",enabledNames:["会议速记","shared-summary"]})');
  async function send(text) {
    await until(()=>ev('!document.querySelector("#delta") && !document.querySelector("#input").inert'), '对话尚未就绪');
    await ev(
      'document.querySelector("#input").textContent=' +
        JSON.stringify(text) +
        ';document.querySelector("#input").dispatchEvent(new Event("input"));document.querySelector("#send").click()'
    );
  }
  const idle = () =>
    until(
      () =>
        ev(
          '!document.querySelector("#delta") && document.querySelector("#send").disabled && !document.querySelector("#input").textContent && document.querySelector("#thread").querySelector(".message:not(.mine)")'
        ),
      '对话未完成'
    );
  await click('avatarInteract');
  assert.ok(await ev(`(()=>{
    const panel=document.querySelector('#avatarTheatre:popover-open'), stage=panel.querySelector('.botui-avatar');
    const states=new Set([stage.dataset.state]);
    for(let i=1;i<55;i++){panel.querySelector('[data-next]').click();states.add(stage.dataset.state);}
    return states.size===55 && panel.querySelector('[data-position]').textContent==='55 / 55' &&
      document.querySelector('#avatarInteract kbot-avatar').dataset.avatarState==='idle';
  })()`),'头像小剧场应演完全部 55 种状态，聊天头像保持真实状态');
  await btn('#avatarTheatre button','连播');
  await until(()=>ev('document.querySelector("#avatarTheatre [data-position]").textContent==="2 / 55"'),'连播未切换动效');
  await btn('#avatarTheatre button','暂停');
  await ev.escape();
  await until(()=>ev('!document.querySelector("#avatarTheatre:popover-open,#avatarTheatre kbot-avatar")'),'关闭后应释放演员');
  await click('avatarInteract');
  assert.equal(await ev('document.querySelector("#avatarTheatre [data-position]").textContent'),'2 / 55');
  await ev.escape();
  await ev('document.querySelector("#input").focus()');
  await ev.reduced('no-preference');
  const historySize=await ev('document.querySelectorAll("#thread .message").length');
  await ev.typeText('/表演 angry');
  await click('send');
  await until(()=>ev('!!document.querySelector("#avatarTheatre:popover-open .botui-avatar[data-state=angry]")'),'本地指令未播放指定动作');
  assert.equal(await ev('document.querySelectorAll("#thread .message").length'),historySize);
  await ev.escape();
  await ev('document.querySelector("#input").focus()');
  await ev.typeText('请读取会议笔记，整理成一份行动项。');
  assert.equal(await ev('document.querySelector("#avatarInteract .botui-avatar").dataset.state'),'listening');
  await ev(`{const dt=new DataTransfer();dt.items.add(new File(['x'],'test.txt'));document.querySelector('#input').dispatchEvent(new DragEvent('dragover',{bubbles:true,dataTransfer:dt}));}`);
  assert.equal(await ev('document.querySelector("#avatarInteract .botui-avatar").dataset.state'),'uploading');
  await ev(`document.querySelector('#input').dispatchEvent(new DragEvent('dragleave',{bubbles:true}))`);
  assert.equal(await ev('document.querySelector("#avatarInteract .botui-avatar").dataset.state'),'idle');
  await ev.dropFiles([notes]);
  await until(() => ev('!!document.querySelector("#input .ref-file") && !document.querySelector("#send").disabled'), '会议笔记未就绪');
  await click('send');
  try {
    await until(() => ev('!!document.querySelector("#delta #activity[data-phase=connecting]")'), '首字前没有回复位置的状态');
    await ev.capture('reply-wait');
    waitFrame.resolve();
    await until(() => ev('!!document.querySelector("#delta #activity[data-phase=thinking]")'), '未显示供应商发出的思考信号');
    assert.ok(!await ev('document.querySelector("#thread").textContent.includes("fixture-private-thinking")'));
    await ev.reduced('no-preference');
    await assertPortraitMoves('#delta > small kbot-avatar[data-avatar-state=thinking]');
    const authorBox = await ev(`(() => {
      const face = document.querySelector('#delta > small kbot-avatar').getBoundingClientRect();
      const text = document.querySelector('#delta #activity').getBoundingClientRect();
      return {width:face.width, height:face.height, gap:text.left-face.right};
    })()`);
    assert.deepEqual(authorBox,{width:56,height:56,gap:8});
    await ev.capture('reply-thinking');
  } finally { waitFrame.resolve(); thinkFrame.resolve(); }
  await until(
    () => ev('document.querySelector("#decisions").innerText.includes("允许一次")'),
    '未观察到写入决定'
  );
  await ev.reduced('no-preference');
  await assertPortraitMoves('#decisions kbot-avatar[data-avatar-state=asking]');
  await click('avatarInteract');
  await btn('#avatarTheatre button','下一招');
  assert.ok(await ev('!!document.querySelector("#avatarInteract .botui-avatar[data-state=asking]")'),'表演时应保留真实的待确认状态');
  await ev.escape();
  assert.ok(await ev(`(() => {
    const paths = ['#primaryBot', '#head', '#recentList .chat.current', '#delta > small', '#decisions'];
    const portraits = () => paths.map(path => document.querySelector(path+' kbot-avatar svg'));
    const before = portraits();
    document.getElementById('speaker').dispatchEvent(new Event('change'));
    return portraits().every((svg,i) => svg && svg === before[i]);
  })()`), '工作台刷新时会话或当前回复的头像动画重新开始');
  await until(() => ev('document.querySelector("#delta .worklog summary")?.textContent.includes("2 条进度说明")'), '两段进度说明未归入接单同事的当前回复');
  assert.ok(await ev('document.querySelector("#delta .worklog").open && document.querySelector("#delta .worklog").innerText.includes("笔记已核对") && ![...document.querySelectorAll("#thread .message-body")].some(el=>el.textContent.includes("我先查看会议笔记。"))'));
  await btn('#delta .worklog button','查看全部经过');
  assert.ok(await ev('document.querySelector("#delta .worklog").innerText.includes("我先查看会议笔记。")'));
  await ev('document.querySelector("#decisions details").open=true');
  await ev.screen(true);
  assert.ok(await ev(`[...document.querySelectorAll('#decisions .decision-actions button')].every(b => {
    const rect=b.getBoundingClientRect(), panel=document.querySelector('#decisions').getBoundingClientRect();
    return rect.top >= panel.top && rect.bottom <= panel.bottom && rect.height > 0;
  })`), '展开详情后确认按钮应可见');
  assert.ok(
    await ev('document.querySelector("#decisions pre").innerText.includes("图文专员 · 周五")')
  );
  await ev.capture('write-confirmation');
  await ev.screen(false);
  await ev('document.querySelector("#decisions details").open=false');
  await ev.capture('reply-approval');
  assert.ok(await ev('!!document.querySelector("#delta #decisions .decision-actions") && document.querySelector("#activity").dataset.phase === "waiting"'));
  assert.equal(await ev('getComputedStyle(document.querySelector("#activity"),"::before").animationName'), 'none');
  await btn('#decisions button', '拒绝');
  await idle();
  await until(() => ev('document.querySelector("#thread .message:last-child .worklog summary")?.textContent.includes("有思考信号 · 2 条进度说明")'), '最终回复没有保留工作经过');
  await assertPortraitMoves('#thread .message:last-child small kbot-avatar[data-avatar-state=idle]');
  assert.equal(await ev('document.querySelector("#thread .message:last-child small kbot-avatar").getBoundingClientRect().width'),56);
  assert.ok(await ev('document.querySelectorAll("#thread .message").length === 2 && document.querySelector("#thread .worklog").open'));
  assert.ok(await ev('document.querySelector("#thread .worklog").innerText.includes("笔记已核对，接下来整理行动项。") && !document.querySelector("#thread").textContent.includes("fixture-private-thinking")'));
  await assert.rejects(stat(minutes));
  await send('现在请写出行动项');
  await until(
    () => ev('document.querySelector("#decisions").innerText.includes("允许一次")'),
    '未出现第二次写入决定'
  );
  await btn('#decisions button', '允许一次');
  await until(
    () => ev('document.querySelector("#thread .file")?.innerText.includes("actions.md")'),
    '文件未交付'
  );
  assert.match(await readFile(minutes, 'utf8'), /图文专员 · 周五/);
  await ev('window.primaryPortrait = document.querySelector("#primaryBot kbot-avatar svg")');
  await click('primaryBot');
  await until(()=>ev('document.querySelector("#head").innerText.includes("KBot")'),'主 Bot 私聊未打开');
  assert.ok(await ev('window.primaryPortrait && window.primaryPortrait === document.querySelector("#primaryBot kbot-avatar svg")'), '切换会话时主头像动画重新开始');
  await send('图文专员最近交付了什么？');
  await until(()=>ev('document.querySelector("#thread").innerText.includes("可见工作状态：已回复")'),'主 Bot 没有查到客观工作状态');
  assert.ok(!await ev('document.querySelector("#thread .message:last-child .message-body").textContent.includes("actions.md")'));
  await idle();
  await send('把独立汇总派到图文专员后台');
  await btn('#decisions button','允许一次');
  await until(()=>ev('document.querySelector("#thread").innerText.includes("已接到后台派单") && document.querySelector("#recentList").innerText.includes("图文专员 · 等你确认")'),'原私聊或侧栏缺少后台任务状态');
  assert.ok(await ev(`document.getElementById('chat-'+${JSON.stringify(ids.writer)}).querySelector('[data-avatar-state=asking]') !== null`),'后台审批与侧栏头像状态不一致');
  await send('预算 $500');
  await until(()=>ev('document.querySelector("#thread .message:last-child")?.innerText.includes("已收到预算金额")'),'后台任务阻塞了主 Bot');
  await ev('document.querySelector("#input").focus()');
  await ev.typeText('总控查看期间保留的草稿');
  await click('openTeamCenter');
  await until(()=>ev('document.querySelector("#teamCenter [data-kind=pending]")?.innerText.includes("图文专员")'), '总控未显示其他会话的后台审批');
  await assertPortraitMoves('#team-section-active kbot-avatar[data-avatar-state=asking]');
  await ev.capture('team-overview');
  assert.equal(await ev('document.querySelector("#teamCenter [data-metric=pending] strong").textContent'), '1');
  await ev('document.querySelector("#teamCenter [data-metric=completed]").click()');
  await until(()=>ev('!document.querySelector("#team-section-completed").hidden && document.querySelectorAll("#team-section-completed article").length===Number(document.querySelector("#teamCenter [data-metric=completed] strong").textContent)'), '今日完成统计和明细不一致');
  for (const theme of ['paper','obsidian','porcelain']) {
    const readable = await ev(`(() => {
      const select = document.querySelector('#themeSelect');
      select.value='${theme}';select.dispatchEvent(new Event('change',{bubbles:true}));
      const panel=document.querySelector('#teamCenter'), row=panel.querySelector('[data-kind=pending]');
      const color = value => (value.match(/[0-9.]+/g) || []).map(Number);
      const luminance = rgb => rgb.slice(0,3).map(n=>n/255).map(n=>n<=0.04045?n/12.92:((n+0.055)/1.055)**2.4)
        .reduce((sum,n,i)=>sum+n*[0.2126,0.7152,0.0722][i],0);
      let parent=row,bg;
      while(parent){ bg=color(getComputedStyle(parent).backgroundColor);if(bg.length===3 || bg[3]>0.98)break;parent=parent.parentElement; }
      const [dark,light]=[luminance(color(getComputedStyle(row).color)),luminance(parent?bg:[255,255,255])].sort((a,b)=>a-b);
      return document.documentElement.dataset.theme==='${theme}' && panel.clientWidth>0 && panel.scrollWidth<=panel.clientWidth+1 &&
        (light+0.05)/(dark+0.05)>=4.5 && document.documentElement.scrollWidth <= innerWidth+1;
    })()`);
    assert.ok(readable,theme+' 主题总控出现横向溢出或正文对比度不足');
  }
  await click('returnFromTeam');
  assert.ok(await ev('document.querySelector("#input").textContent==="总控查看期间保留的草稿" && document.querySelector("#speaker").dataset.chat==="kbot"'));
  await ev('document.querySelector("#input").replaceChildren();document.querySelector("#input").dispatchEvent(new Event("input",{bubbles:true}))');
  await click('openTeamCenter');
  await centerAction('pending','open');
  await until(()=>ev('document.querySelector("#decisions")?.innerText.includes("写入需确认") && document.querySelector("#decisions")?.innerText.includes("KBot")'),'派单审批缺少触发确认的同事和权限');
  await click('openTeamCenter');
  await centerAction('pending','allow');
  await until(()=>ev('!document.querySelector("#teamCenter [data-kind=pending]") && !!document.querySelector("#teamCenter [data-kind=recent]")'), '总控审批后状态未刷新');
  await click('returnFromTeam');
  await click('primaryBot');
  await until(()=>ev('document.querySelector("#speaker").dataset.chat==="kbot" && [...document.querySelectorAll("#thread .system .file")].some(b=>b.textContent.includes("background-note.md"))'),'后台交付未返回来源私聊');
  assert.equal(await readFile(join(root,'background-note.md'),'utf8'),'本次后台核对为 17 台');
  await btn('#recentList .chat','图文专员');
  await until(()=>ev('document.querySelector("#head").innerText.includes("图文专员")'),'专员私聊未打开');
  if (process.platform === 'win32') {
    const workspace = join(root, 'bots', ids.writer, 'workspace');
    const marker = join(workspace, 'shell-marker.txt');
    await writeFile(join(workspace, 'shell-output.txt'), 'shell-ok example-writer');
    for (const allow of [false, true]) {
      await send('检查命令审批');
      await until(() => ev('document.querySelector("#decisions").innerText.includes("执行命令")'), '未显示命令审批');
      await assert.rejects(stat(marker), { code: 'ENOENT' });
      if (allow) await btn('#decisions button','允许一次');
      else {
        await click('openTeamCenter');
        await centerAction('pending','deny');
        await click('returnFromTeam');
      }
      const expected = allow ? 'shell-ok [已隐藏]' : '命令未执行';
      await until(() => ev('document.querySelector("#thread").innerText.includes(' + JSON.stringify(expected) + ') && !document.querySelector("#delta")'), '未显示命令结果');
    }
    assert.equal((await readFile(marker, 'utf8')).trim(), 'approved');
    await writeFile(join(workspace, 'shell-long.txt'), 'sample warning\r\n'.repeat(700));
    await writeFile(join(workspace, 'shell-diagnostic.cmd'),
      '@echo off\r\necho desktop-diagnostic-summary\r\ntype shell-long.txt 1>&2\r\nexit /b 7\r\n');
    await send('检查长日志诊断');
    await until(() => ev('document.querySelector("#decisions").innerText.includes("执行命令")'), '缺少命令审批');
    await btn('#decisions button', '允许一次');
    await until(() => ev('document.querySelector("#thread").innerText.includes("已收到命令的长日志回执。")'), '缺少长日志摘要');
    await ev('document.querySelector("#thread .message:last-child details").open = true');
    await until(() => ev('document.querySelector(\'#thread .message:last-child [data-status="失败"]\')?.innerText.includes("退出码 7 · 有 stderr · 日志可分段读取")'),
      '工作过程未显示非零退出与长日志状态');
  }
  ids.publisher = await addBot('发布专员', 'publisher', 'full-access');
  await ev('window.kbot.call("setBotCapabilities",{botId:'+JSON.stringify(ids.publisher)+',kind:"skill",enabledNames:["会议速记","shared-summary"]})');
  await ev.screen(true);
  await click('profile');
  await ev('const role=document.querySelector("#botForm [name=role]");role.focus();role.select()');
  await ev.typeText('委托同事核对补件，向用户交付发布说明。');
  await ev.screen(false);
  for(const theme of ['paper','obsidian','porcelain']){
    await ev(`{const s=document.getElementById('themeSelect');s.value='${theme}';s.dispatchEvent(new Event('change'));}`);
    assert.ok(await ev('document.querySelector("#profileDialog").matches(":modal") && getComputedStyle(document.querySelector("#panel")).gridTemplateColumns.startsWith("224px")'));
  }
  assert.ok(await ev('document.querySelector(".config-nav").scrollWidth<=document.querySelector(".config-nav").clientWidth+1'),'配置导航和角标应在左栏内显示');
  await btn('#panel button','更换形象');
  assert.deepEqual(await ev('[...document.querySelectorAll(".swatch-row")].map(row=>row.children.length)'),[12,4]);
  for(const [group,n] of [['poly',10],['lathe',13],['badge',13],['',36]]){
    await ev(`document.querySelector('.shape-filters [data-group="${group}"]').click()`);
    assert.equal(await ev('document.querySelectorAll(".shape-grid kbot-avatar svg").length'),n);
  }
  assert.ok(await ev('[...document.querySelectorAll(".shape-grid .botui-avatar")].every(el=>el.botAvatar.static)'));
  assert.deepEqual(await ev('[...document.querySelectorAll(".studio-states optgroup")].map(g=>[g.label,g.children.length])'),
    [['工作流程',17],['情绪反应',18],['信号',13],['产品场景',4],['展示',3]]);
  assert.ok(await ev(`(()=>{const select=document.querySelector('.studio-states select'), stage=document.querySelector('.stage-face .botui-avatar');
    return [...select.options].every(option=>{select.value=option.value;select.dispatchEvent(new Event('change'));
      return stage===document.querySelector('.stage-face .botui-avatar') && stage.dataset.state===option.value;
    });})()`),'全部状态应在同一个 3D 头像上预览');
  assert.match(await ev('document.querySelector("[data-state-note]").textContent'),/形象工作室/);
  assert.ok(await ev(`[...document.querySelectorAll(".shape-grid button")].every(b=>{b.click();return document.querySelector(".stage-face kbot-avatar").dataset.avatarShape===b.dataset.shape})`));
  await ev('document.querySelector("[data-pose=thinking]").click();document.querySelector("[data-color=violet]").click();document.querySelector(".shape-grid button[data-shape=star]").click()');
  assert.equal(await ev('document.querySelector(".studio-states select").value'),'thinking');
  assert.match(await ev('document.querySelector("[data-state-note]").textContent'),/工作台会自动展示/);
  assert.ok(await ev('[...document.querySelectorAll(".shape-grid kbot-avatar")].every(el=>el.dataset.avatarColor==="violet")'));
  await ev.capture('profile-avatar-studio');
  await btn('#panel button','返回资料与外观');
  assert.ok(await ev('!!document.querySelector("#botForm [data-portrait-preview] [data-avatar-shape=star][data-avatar-color=violet]")'));
  await btn('#panel nav button','模型与权限');
  assert.equal(await ev('document.querySelectorAll("#botForm [role=radio]").length'),3);
  await ev.screen(true);
  await ev('const effort=document.querySelector("#botForm [name=effort]");effort.value="low";effort.dispatchEvent(new Event("change",{bubbles:true}))');
  await until(
    () =>
      ev(
        'document.querySelector("#profileDialog").matches(":modal") && document.querySelector("#saveProfile").getBoundingClientRect().bottom<=innerHeight+1'
      ),
    '窄窗资料面板未就绪'
  ).catch(async (error) => {
    throw Error(
      error.message +
        JSON.stringify(
          await ev(
            '[innerWidth,innerHeight,document.querySelector("#workspace").inert,document.querySelector("#saveProfile").getBoundingClientRect().bottom]'
          )
        )
    );
  });
  await ev.capture('narrow-profile');
  await ev.escape();
  await click('profile');
  assert.ok(
    await ev('document.querySelector("#botForm [name=role]").value.includes("向用户交付")')
  );
  await ev('window.kbot.call("saveBot",{id:'+JSON.stringify(ids.publisher)+',edits:{name:"发布同事"}})');
  await click('saveProfile');
  assert.equal((await snapshot()).bots.find(b=>b.id===ids.publisher).name,'发布同事');
  await ev('window.kbot.call("saveBot",{id:'+JSON.stringify(ids.publisher)+',edits:{name:"发布专员"}})');
  await until(()=>ev('!!document.querySelector("#head [data-avatar-shape=star][data-avatar-color=violet]")'),'保存后会话头像未更新');
  await until(
    async () =>
      (await snapshot()).bots.find((b) => b.id === ids.publisher).role.includes('向用户交付'),
    '专员资料未保存'
  );
  assert.equal((await snapshot()).bots.find(b => b.id === ids.publisher).effort, 'low');
  await click('configClose');
  await ev.screen(false);
  await ev('document.getElementById("input").focus()');
  await ev.typeText('@');
  assert.ok(await ev('[...document.querySelectorAll("#attachMenu button")].length > 0 && [...document.querySelectorAll("#attachMenu .team-option .team-name")].every(b => b.textContent.startsWith("@"))'));
  await ev.typeText('图文');
  await until(() => ev('document.querySelector("#attachMenu .highlighted .team-name")?.textContent === "@图文专员"'), '私聊未找到协作同事');
  assert.deepEqual(await ev('[...document.querySelectorAll("#attachMenu .team-option .team-name")].map(b=>b.textContent)'), ['@图文专员']);
  await ev.press('Enter');
  await ev.typeText('请核对版本并起草说明');
  await click('send');
  try {
    await until(
      () =>
        ev(
          'document.querySelector("#delta small").innerText.includes("发布专员") && document.querySelector("#delta #activity").textContent.includes("正在请教 图文专员")'
        ),
      '接单人缺少协作进展'
    );
    assert.match(
      await ev('getComputedStyle(document.querySelector("#activity"),"::before").animationName'),
      /busy-turn|none/
    );
    await ev.reduced('reduce');
    assert.equal(
      await ev('getComputedStyle(document.querySelector("#activity"),"::before").animationName'),
      'none'
    );
    await ev.reduced('no-preference');
    assert.equal(
      await ev('getComputedStyle(document.querySelector("#activity"),"::before").animationName'),
      'busy-turn'
    );
    await until(
      () => ev('!!document.querySelector("#head [data-avatar-state=listening]")'),
      '接单 Bot 头像未进入倾听同事状态'
    );
    await until(() => ev('document.querySelector("#delta .reply-steps")?.innerText.includes("图文专员 · 读取文件 · notes.txt · 已完成")'), '缺少协作者实际读取的记录').catch(async error=>{
      const state=await ev('window.kbot.call("snapshot",'+JSON.stringify(ids.publisher)+')');
      console.error('协作活动',JSON.stringify({steps:state.live[0]?.steps,shown:await ev("document.querySelector('#delta .reply-steps')?.innerText")}));
      throw error;
    });
    const helperIdentity = () => ev(`(() => {
      const header = document.querySelector('#delta small [data-bot]');
      const helper = document.querySelector('#activity [data-bot]');
      const read = [...document.querySelectorAll('#delta .reply-steps li')].find(li=>li.innerText.includes('notes.txt'));
      return [header?.dataset.bot, helper?.dataset.bot, read?.querySelector('[data-bot]')?.dataset.bot];
    })()`);
    assert.deepEqual(await helperIdentity(), [ids.publisher, ids.writer, ids.writer]);
    await click('primaryBot');
    await until(() => ev('!document.querySelector("#delta")'), '其他会话显示了私聊委托进展');
    await btn('#recentList .chat', '发布专员');
    await until(() => ev('document.querySelector("#delta .reply-steps")?.innerText.includes("notes.txt")'), '返回原会话未恢复工具进展');
    assert.deepEqual(await helperIdentity(), [ids.publisher, ids.writer, ids.writer]);
    await ev.capture('active-delegation');
    await ev.capture('identity-detail', '#delta');
  } finally {
    finishFirstConsult();
  }
  await until(
    () => ev('document.querySelector("#thread").innerText.includes("需要补充发布版本")'),
    '原私聊没有收到补件问题'
  );
  await idle();
  await send('补充明细，版本 v8');
  await until(
    () => ev('document.querySelector("#thread .file")?.innerText.includes("release.md")'),
    '原私聊未交付'
  );
  assert.match(await readFile(release, 'utf8'), /明细显示 v8/);
  await until(
    () =>
      ev(
        '!!document.querySelector("#thread .message-body h1") && document.querySelector("#thread .copy-code")?.nextElementSibling.textContent.trim()==="release.md"'
      ),
    '最终 Markdown 未渲染'
  );
  const privateState = await ev(
    'window.kbot.call("snapshot",' + JSON.stringify(ids.publisher) + ')'
  );
  const reply = privateState.messages.at(-1);
  assert.ok(privateState.messageParts.some((m) => m.layout.some((p) => p.kind === 'bot' && p.value === ids.writer)));
  assert.equal(reply.author, ids.publisher);
  assert.ok(privateState.replyLinks.some((x) => x.seq === reply.seq && x.ref === release));
  assert.ok(!privateState.messages.some((x) => x.author === ids.writer));
  await ev.capture('conversation');
  await btn('#thread .message .file', 'release.md');
  await until(
    () =>
      ev(
        'document.querySelector("#delivery").open && document.querySelector("#deliveryBody").textContent.includes("明细显示 v8")'
      ),
    '未打开真实交付文件'
  );
  await until(()=>ev('!!document.querySelector("#deliveryBody figure img")?.naturalWidth && !!document.querySelector("#deliveryBody .katex")'),'交付文件中的图表或公式未绘制');
  await ev.capture('opened-delivery','#delivery');
  await btn('#deliveryBody summary','查看图表源码');
  assert.ok(await ev('document.querySelector("#deliveryBody figure details[open]").innerText.includes("flowchart LR")'));
  await click('closeDelivery');
  await click('profile');
  await ev.capture('bot-settings');
  await ev.escape();
  assert.equal(await ev('document.querySelector("aside").hidden'), true);
  await click('addGroup');
  await ev('document.querySelectorAll("[name=member]").forEach(x=>x.checked=true)');
  await save({ title: '协作群' });
  await until(
    () => ev('document.querySelector("#head").innerText.includes("协作群")'),
    '委托群未打开'
  );
  const groupStart = requests.length;
  await ev('document.querySelector("#input").focus()');
  await ev.typeText('＠图文');
  await until(() => ev('!document.querySelector("#attachMenu").hidden && document.querySelector("#attachMenu .highlighted .team-name")?.textContent === "@图文专员"'), '全角 @ 未找到群成员');
  await ev.press('Enter');
  await until(() => ev('!!document.querySelector("#input .ref-bot")'), '回车未选中群成员');
  await ev.typeText('请复核发布说明中的版本');
  if (process.platform === 'win32') {
    await click('attachments');
    await click('attach');
    const pickerScript = fileURLToPath(new URL('./pick-file.ps1', import.meta.url));
    await promisify(execFile)(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        pickerScript,
        String(child.pid),
        release,
      ],
      { windowsHide: true, timeout: 15000 }
    );
  } else await ev.dropFiles([release]);
  await until(
    () => ev('document.querySelector("#input .ref-file")?.dataset.reference===' + JSON.stringify(release)),
    '所选交付文件的路径未插入'
  ).catch(async (error) => {
    throw Error(
      error.message +
        ' ' +
        (await ev(
          'JSON.stringify([document.querySelector("#input").textContent,document.querySelector("#notice").innerText])'
        ))
    );
  });
  await ev.typeText(' ／筛选合成');
  await until(()=>ev('document.querySelector("#attachMenu .skill-description")?.textContent.includes("共享 · 筛选合成样本")'),'按描述搜索共享技能失败');
  await ev.escape();
  for(let i=0;i<'／筛选合成'.length;i++) await ev.press('Backspace');
  await ev.typeText(' ／会');
  await until(() => ev('!document.querySelector("#attachMenu").hidden'), '斜杠没有打开技能列表');
  await btn('#attachMenu button', '会议速记');
  await ev(`(async()=>{
    const canvas=document.createElement('canvas');canvas.width=80;canvas.height=40;
    const g=canvas.getContext('2d');g.fillStyle='#367452';g.fillRect(0,0,80,40);g.fillStyle='white';g.fillText('v8',30,22);
    window.sourceScreenshot=canvas.toDataURL('image/png');
    const bytes=Uint8Array.from(atob(window.sourceScreenshot.split(',')[1]), c=>c.charCodeAt(0));
    const transfer=new DataTransfer();transfer.items.add(new File([bytes],'image.png',{type:'image/png'}));
    document.querySelector('#input').dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:transfer}));
  })()`);
  await until(
    () =>
      ev(
        '!!document.querySelector("#input .ref-image img") && !document.querySelector("#send").disabled'
      ),
    '截图未就绪'
  );
  await btn('#recentList .chat', '发布专员');
  await btn('#recentList .chat', '协作群');
  await until(()=>ev('document.querySelector("#head .context")?.textContent==="群聊"'),'未切换到群聊');
  const groupId=await ev('document.querySelector("#speaker").dataset.chat');
  await click('pin-'+groupId);
  await until(()=>ev('!document.querySelector("#pinnedSection").hidden && document.querySelector("#pinnedChats .chat").textContent.includes("协作群")'),'群聊未进入置顶');
  await ev.capture('sidebar-pinned','#sidebar');
  await click('pin-'+groupId);
  await until(()=>ev('document.querySelector("#pinnedSection").hidden && document.querySelector("#recentList .chat.current")?.textContent.includes("协作群")'),'取消置顶未恢复最近会话');
  await until(
    () => ev('document.querySelectorAll("#input .ref-chip").length===4'),
    '切换会话后混合草稿丢失'
  );
  await ev.capture('mixed-composer');
  await ev(
    'document.querySelector("#speaker").value=' +
      JSON.stringify(ids.publisher) +
      ';document.querySelector("#speaker").dispatchEvent(new Event("change"))'
  );
  await until(
    () =>
      ev(
        '!document.querySelector("#imageHint").hidden && document.querySelector("#imageHint").textContent.includes("发布专员")'
      ),
    '发送前缺少视觉能力提示'
  );
  assert.equal(await ev('document.querySelector("#send").disabled'), false);
  assert.equal(await ev('document.querySelectorAll("#input .ref-chip").length'), 4);
  await ev('document.querySelector("#speaker").value=""');
  await until(() => ev('!document.querySelector("#send").disabled'), '草稿未恢复发送');
  assert.equal(requests.length, groupStart);
  await click('send');
  try {
    await until(() => ev('document.querySelector("#delta small")?.innerText.includes("图文专员") && document.querySelector("#delta .reply-steps")?.innerText.includes("读取文件 · release.md · 已完成")'), '群内接手人没有显示工具进展');
    assert.deepEqual(await ev('[...document.querySelectorAll("#delta .reply-steps li")].map(a=>a.dataset.actor)'), [ids.writer, ids.writer]);
    assert.equal(await ev('document.querySelectorAll("#delta .reply-steps [data-bot]").length'),0);
    await ev.capture('reply-group-tools');
  } finally { groupFrame.resolve(); }
  await until(
    () => ev('[...document.querySelectorAll("#thread .message[data-seq] .message-body")].some(m=>m.innerText.includes("文件正文中的版本是 v8"))'),
    '原群没有收到具名复核'
  );
  assert.equal(groupId,(await snapshot()).chats.find((c) => c.title === '协作群').id);
  const groupState = await ev('window.kbot.call("snapshot",' + JSON.stringify(groupId) + ')');
  assert.equal(groupState.messages.at(-1).author, ids.writer);
  assert.deepEqual(requests.slice(groupStart), ['writer', 'writer', 'writer', 'writer']);
  assert.equal(reviewImages, 1);
  assert.equal(skillReads, 1);
  await btn('#thread .ref-image button', '粘贴的图片');
  await until(
    () =>
      ev(
        'document.querySelector("#imageViewer").open && document.querySelector("#fullImage").src.startsWith("data:image/png;base64,")'
      ),
    '消息中的图片未打开'
  );
  const expectedImage = await ev('window.sourceScreenshot');
  assert.equal(receivedImage, expectedImage, '模型收到的 PNG 与粘贴截图不符');
  assert.equal(
    await ev('document.querySelector("#fullImage").src'),
    expectedImage,
    '打开的图片与粘贴截图不符'
  );
  await click('closeImage');
  assert.equal(reviewReads, 1);
  await ev.capture('group-review');
  await click('readMenu');
  await ev('const size=document.querySelector("#readerSize"); size.value="18";size.dispatchEvent(new Event("change"));document.querySelector("#readingMenu").hidePopover()');
  await until(async()=>(await snapshot()).readingSize === '18','字号未保存到本机档案');
  await until(()=>ev('getComputedStyle(document.querySelector("#thread .message-body")).fontSize==="18px"'),'消息字号未生效');
  const count = requests.length;
  await close();
  // Reopen the same shape of untagged research history written by older releases.
  const legacyDb = new DatabaseSync(join(root, 'workbench.sqlite'));
  let reportSeq;
  try {
    const interrupted=legacyDb.prepare("INSERT INTO duties(id,chat,bot,goal,kind,period,path,due,marker,missed,enabled,state,lastAdvice) VALUES(?,?,?,?,'timer',3600000,'',0,'','merge',1,'执行中','')");
    interrupted.run('verify-desktop',ids.publisher,ids.publisher,'核对上次发布');
    const group=legacyDb.prepare("SELECT id FROM chats WHERE title='协作群'").get().id;
    interrupted.run('skip-desktop',group,ids.publisher,'跳过上次群报');
    const insert = legacyDb.prepare("INSERT INTO messages(chat,author,body,stamp) VALUES('kbot',?,?,?)");
    insert.run('user','请补查资料',Date.now());
    for (let i=1;i<=5;i++) insert.run('kbot','此前发言 **'+i+'**',Date.now());
    reportSeq = Number(insert.run('kbot','历史调研报告',Date.now()).lastInsertRowid);
    legacyDb.prepare('INSERT INTO reply_links VALUES(?,?,?)').run(reportSeq,'activity',
      JSON.stringify([{actorId:'kbot',actor:'KBot',label:'联网搜索',status:'已完成'}]));
  } finally { legacyDb.close(); }
  ev = await open();
  await click('primaryBot');
  const historical = '#thread .message[data-seq="'+reportSeq+'"]';
  await until(()=>ev('document.querySelector('+JSON.stringify(historical+' summary')+')?.textContent.includes("5 条此前发言")'),'历史调研未折叠');
  assert.ok(await ev('!document.querySelector("#thread").innerText.includes("此前发言 1") && document.querySelector("#thread").innerText.includes("历史调研报告")'));
  await ev('document.querySelector('+JSON.stringify(historical+' summary')+').click()');
  await until(()=>ev('document.querySelectorAll('+JSON.stringify(historical+' details[open] .legacy-note strong')+').length===5'),'旧私聊的五段原文未能展开');
  await btn('#recentList .chat', '协作群');
  await until(
    () => ev('document.querySelectorAll("#thread .message.mine .ref-chip").length===4'),
    '重开后消息引用缺失'
  );
  assert.ok(await ev('!document.querySelector("#delta") && document.querySelector("#thread .worklog")?.textContent.includes("读取文件 · release.md · 已完成")'));
  await ev('document.querySelector("#thread .worklog").open=true');
  assert.deepEqual(await ev('[...document.querySelectorAll("#thread .worklog[open] .reply-steps li")].map(a=>a.dataset.actor)'), [ids.writer, ids.writer]);
  assert.equal(await ev('document.querySelectorAll("#thread .worklog[open] .reply-steps [data-bot]").length'),0);
  assert.equal(await ev('getComputedStyle(document.querySelector("#thread .message-body")).fontSize'),'18px');
  await ev.capture('identity-history');
  await btn('#thread .ref-image button', '粘贴的图片');
  await until(() => ev('document.querySelector("#imageViewer").open'), '重开后无法查看原图');
  assert.equal(
    await ev('document.querySelector("#fullImage").src'),
    expectedImage,
    '重开后的图片与粘贴截图不符'
  );
  await click('closeImage');
  await btn('#recentList .chat', '发布专员');
  await until(
    () => ev('document.querySelector("#thread").innerText.includes("release.md")'),
    '重开未恢复'
  );
  assert.equal(requests.length, count);
  await until(()=>ev('document.querySelector("#dutyReviewBanner").innerText.includes("核对上次发布")'),'重启后缺少私聊恢复横幅');
  assert.ok(await ev('Number(document.querySelector("#teamPendingCount").textContent)>=2'));
  for(const theme of ['paper','obsidian','porcelain']){
    assert.ok(await ev(`(()=>{const select=document.getElementById('themeSelect');select.value='${theme}';select.dispatchEvent(new Event('change'));
      const banner=document.getElementById('dutyReviewBanner'),style=getComputedStyle(banner);
      return document.documentElement.dataset.theme===select.value && style.color!==style.backgroundColor &&
        [...banner.querySelectorAll('button')].every(b=>b.offsetHeight>0 && !b.disabled);})()`),theme+' 主题下职责恢复操作不可见');
  }
  await click('profile');await btn('#panel nav button','长期职责');
  assert.ok(await ev('!!document.querySelector("#panel [data-action=verify_resume]") && !!document.querySelector("#panel [data-action=skip_resume]")'));
  await click('configClose');await click('openTeamCenter');
  await until(()=>ev('!!document.querySelector("#team-section-duties [data-id=verify-desktop] [data-action=verify_resume]")'),'团队总控缺少恢复动作');
  await click('returnFromTeam');await btn('#recentList .chat','协作群');
  await until(()=>ev('document.querySelector("#dutyReviewBanner").innerText.includes("跳过上次群报")'),'重启后缺少群聊恢复横幅');
  await btn('#dutyReviewBanner button','跳过本次并恢复排程');
  await until(()=>ev('document.querySelector("#dutyReviewBanner").hidden'),'跳过后群聊提醒未清除');
  assert.equal(requests.length,count);
  await btn('#recentList .chat','发布专员');
  await until(()=>ev('document.querySelector("#dutyReviewBanner").innerText.includes("核对上次发布")'),'恢复横幅未切回私聊');
  await btn('#dutyReviewBanner button','核对并续跑');
  await until(()=>ev('document.querySelector("#thread").innerText.includes("本次无需重复写入") && document.querySelector("#dutyReviewBanner").hidden'),'核对结果未送回原会话');
  await ev('Promise.all(["verify-desktop","skip-desktop"].map(id=>window.kbot.call("deleteDuty",id)))');
  await click('profile');
  await btn('#panel button', '长期职责');
  await btn('#panel button', '新增职责');
  assert.equal(await ev('!!document.querySelector("#form [name=path]")'), false);
  await ev(
    'const kind=document.querySelector("#form").elements.kind;kind.value="watch";kind.dispatchEvent(new Event("change",{bubbles:true}))'
  );
  assert.equal(await ev('!!document.querySelector("#form [name=interval]")'), false);
  await save({ goal: '跟进发布记录', kind: 'watch', path: notes });
  await click('configClose');
  await click('settings');
  await click('background');
  await until(() => ev('document.visibilityState==="hidden"'), '窗口没有进入后台');
  await writeFile(notes, '记录正常。');
  await until(() => dutyChecks >= 1, '窗口关闭到托盘后未巡查文件').catch(async (e) => {
    console.error({
      root,
      dutyChecks,
      requests: requests.length,
      exit: child.exitCode,
      marker: await readFile(notes, 'utf8'),
    });
    throw e;
  });
  await until(
    () =>
      ev(
        'window.kbot.call("snapshot",' + JSON.stringify(ids.publisher) + ').then(x=>!x.live.length)'
      ),
    '巡查未结算'
  );
  const second = spawn(executable, appArgs, {
    cwd: root,
    env: desktopEnv,
    stdio: 'ignore',
  });
  await once(second, 'exit');
  await until(async () => {
    if (process.platform !== 'win32') return ev('document.visibilityState==="visible"');
    const script = fileURLToPath(new URL('./taskbar-details.ps1', import.meta.url));
    const { stdout } = await promisify(execFile)(
      'powershell.exe',
      ['-NoProfile', '-File', script, String(child.pid)],
      { windowsHide: true }
    );
    return JSON.parse(stdout).title?.includes('KBot');
  }, '再次启动未恢复原进程的可见窗口');
  await close();
  await writeFile(notes, '缺负责人。');
  ev = await open();
  await btn('#recentList .chat', '发布专员');
  await until(
    () => ev('document.querySelector("#decisions").innerText.includes("需要补查负责人")'),
    '重开没有补查变更'
  );
  const acceptCard=(body,label)=>ev(`(() => {
    const card=[...document.querySelectorAll('#decisions .card, #thread .card')].find(c=>c.textContent.startsWith(${JSON.stringify(body)}));
    const button=[...(card?.querySelectorAll('button') || [])].find(b=>b.textContent===${JSON.stringify(label)});
    if(!button || button.disabled)return false;
    button.click();return true;
  })()`);
  await until(()=>acceptCard('核对清单甲','接受'),'第一条建议不可接受');
  try{
    await until(()=>suggestionRuns.length===1,'第一条建议未开始执行');
    await click('openTeamCenter');
    await until(()=>ev('document.querySelector("#teamCenter [data-kind=suggestion]")'),'总控未显示剩余建议');
    const centerCanAccept=await ev(`[...document.querySelectorAll('#teamCenter [data-kind=suggestion]')].find(row=>row.textContent.includes('核对清单乙'))?.querySelector('[data-action=accept]:enabled')?.textContent==='接受并排队'`);
    await click('returnFromTeam');
    assert.equal(await acceptCard('核对清单乙','接受并排队'),true,'第一条运行时，会话中应能接受第二条建议');
    assert.equal(centerCanAccept,true,'第一条运行时，总控中应能接受第二条建议');
    await until(()=>ev('window.kbot.call("snapshot",'+JSON.stringify(ids.publisher)+').then(s=>s.queue.some(q=>q.preview.includes("核对清单乙")) && !s.suggestions.some(p=>p.topic==="核对清单乙"))'),'第二条建议未进入队列');
    assert.deepEqual(suggestionRuns,['核对清单甲']);
  }finally{finishAcceptedSuggestion.resolve();}
  await until(()=>ev('window.kbot.call("snapshot",'+JSON.stringify(ids.publisher)+').then(s=>s.messages.some(m=>m.body==="已完成核对清单乙") && !s.queue.length)'),'第二条建议未自动办理');
  assert.deepEqual(suggestionRuns,['核对清单甲','核对清单乙']);
  await click('openTeamCenter');
  await centerAction('suggestion','ignore');
  await until(()=>ev('!document.querySelector("#teamCenter [data-kind=suggestion]")'), '建议已处理但仍然可见');
  await click('returnFromTeam');
  await writeFile(notes, '缺负责人，补充第二项。');
  await until(() => dutyChecks === 3, '文件二次变化未触发');
  await until(
    () =>
      ev(
        'window.kbot.call("snapshot",' + JSON.stringify(ids.publisher) + ').then(x=>!x.live.length)'
      ),
    '第二次变更未结算'
  );
  assert.ok(
    !(await ev('document.querySelector("#decisions").innerText.includes("需要补查负责人")'))
  );
  await click('profile');
  await btn('#panel button', '长期职责');
  await btn('#panel button', '暂停');
  await writeFile(notes, '缺负责人，已经暂停');
  await delay(3200);
  assert.equal(dutyChecks, 3);
  await click('configClose');
  await click('openTeamCenter');
  await until(()=>ev('document.querySelector("#teamCenter [data-kind=duty]")?.innerText.includes("文件或目录变化时")'),'总控未显示文件触发规则');
  assert.ok(!(await ev('document.querySelector("#teamCenter [data-kind=duty]").innerText')).includes('下次执行'));
  await centerAction('duty','run');
  try {
    await until(()=>ev('document.querySelector("#teamCenter [data-kind=running] .work-plan")?.textContent.includes("核对职责试跑结果")'),'总控未显示职责的实时计划');
    assert.match(await ev('document.querySelector("#teamCenter [data-kind=running]").textContent'),/工具步骤/);
    const plan='#team-section-active .work-plan';
    assert.equal(await ev(`document.querySelector('${plan}').open`),false);
    await ev(`document.querySelector('${plan} summary').click()`);
    assert.ok(await ev(`document.querySelector('${plan}').open && document.querySelector('${plan} li').getClientRects().length>0`));
    assert.ok(await ev('document.querySelector("#teamCenter [data-kind=duty] [data-action=edit]").disabled'));
    await ev.capture('team-work-plan');
  } finally {finishDutyReport.resolve();}
  await until(()=>ev('window.kbot.call("teamOverview").then(x=>!x.running.length)'), '试跑仍在执行');
  await centerAction('duty','open');
  await until(()=>ev('document.querySelector("#thread .message:last-child")?.textContent.includes("试跑完成") && !!document.querySelector("#thread .message:last-child .worklog")'),'职责报告缺少工作过程');
  if (!await ev('document.querySelector("#panel").getClientRects().length && !document.querySelector("#panel").hidden'))
    await click('profile');
  await btn('#panel button','长期职责');
  await btn('#panel button', '删除职责');
  await save({});await click('configClose');
  assert.equal(
    (await ev('window.kbot.call("snapshot",' + JSON.stringify(ids.publisher) + ')')).duties.length,
    0
  );
  // Exercise the copy button without replacing the operator's system clipboard.
  assert.equal(await ev('typeof navigator.clipboard.writeText'), 'function');
  await ev(
    'navigator.clipboard.writeText=async value=>{window.copiedCode=value};document.querySelector("#thread .copy-code").click()'
  );
  assert.equal(await ev('window.copiedCode.trim()'), 'release.md');
  await btn('#recentList .chat', '协作群');
  await until(
    () => ev('document.querySelector("#head").innerText.includes("协作群")'),
    '群聊未打开'
  );
  assert.ok(await ev('document.querySelectorAll("#head .member").length===3'));
  await btn('#head .member[title^=发布专员]', '');
  assert.equal(
    await ev('document.querySelector("#botForm").elements.namedItem("name").value'),
    '发布专员'
  );
  await ev('const roleInput=document.querySelector("#botForm").elements.role;roleInput.value="核对发布结果";roleInput.dispatchEvent(new Event("input",{bubbles:true}))');
  await btn('#panel nav button','模型与权限');
  await click('manageModels');
  await click('returnChat');
  assert.equal(await ev('document.querySelector("#botForm").elements.role.value'), '核对发布结果');
  const writerId = (await snapshot()).connections.find((x) => x.model === 'writer').id;
  await ev(
    'document.querySelector("#botForm").elements.connection.value=' +
      JSON.stringify(writerId) +
      ';document.querySelector("#botForm").requestSubmit()'
  );
  await until(
    async () => (await snapshot()).bots.find((b) => b.id === ids.publisher).connection === writerId,
    '群成员模型没有保存'
  );
  assert.equal((await snapshot()).bots.find((b) => b.id === 'kbot').connection, null);
  await click('configClose');
  await click('profile');
  await btn('#panel button', '编辑群名与成员');
  await ev('document.querySelector("[name=member]").checked=false');
  await save({ title: '编辑部' });
  assert.equal((await snapshot()).chats.find((c) => c.title === '编辑部').members.length, 2);
  await btn('#panel button', '删除群聊');
  await save({});
  await btn('#recentList .chat', '发布专员');
  await click('profile');
  await btn('#panel button', '清空当前对话');
  await save({});
  assert.equal(
    (await ev('window.kbot.call("snapshot",' + JSON.stringify(ids.publisher) + ')')).messages
      .length,
    0
  );
  await btn('#panel button', '归档同事');
  await save({});
  await click('restore');
  await btn('#panel button', '恢复 发布专员');
  await until(()=>ev('document.querySelector("#modal[open] #save")?.textContent==="打开私聊"'),'缺少恢复回执');
  await click('save');
  await until(
    () => ev('document.querySelector("#recentList").innerText.includes("发布专员")'),
    '恢复同事未生效'
  );
  await click('primaryBot');
  const textId = (await snapshot()).connections.find((c) => c.model === 'publisher').id;
  const swapRecipients = [];
  for (const visual of [ids.writer, ids.publisher]) {
    const requestStart = requests.length;
    const bots = (await snapshot()).bots;
    for (const bot of bots) {
      const input = { ...bot, connection: bot.id === visual ? writerId : textId, model: null };
      await ev('window.kbot.call("saveBot",' + JSON.stringify(input) + ')');
    }
    await ev('window.kbot.call("clearChat","kbot")');
    await ev(`(async () => {
      const input = document.getElementById('input');
      input.focus();
      input.textContent = ${JSON.stringify(swapQuestion)};
      const range = document.createRange(); range.selectNodeContents(input); range.collapse(false);
      getSelection().removeAllRanges(); getSelection().addRange(range);
      const transfer = new DataTransfer();
      const bytes = Uint8Array.from(atob(${JSON.stringify(expectedImage.split(',')[1])}), c => c.charCodeAt(0));
      transfer.items.add(new File([bytes], 'sample.png', {type:'image/png'}));
      input.dispatchEvent(new ClipboardEvent('paste', {bubbles:true,cancelable:true,clipboardData:transfer}));
    })()`);
    await until(() => ev('!!document.querySelector("#input .ref-image") && !document.querySelector("#send").disabled'), '主 Bot 没有接收图片');
    await click('send');
    await until(async () => (await snapshot()).messages.at(-1)?.body === '图上是 v8', '主 Bot 没有回报图片内容');
    const latest = await snapshot();
    assert.equal(latest.messages.at(-1).author, 'kbot');
    assert.deepEqual(latest.delegations.map((d) => d.helper), [visual]);
    assert.deepEqual(requests.slice(requestStart), ['publisher', 'publisher', 'writer', 'publisher']);
    swapRecipients.push(bots.find((b) => b.id === visual).name);
  }
  assert.deepEqual(swappedImages, [expectedImage, expectedImage]);
  assert.deepEqual(textModelImageCounts, [0, 0, 0, 0, 0, 0]);
  const invoke = (op, arg) => ev('window.kbot.call(' + JSON.stringify(op) + ',' + JSON.stringify(arg) + ')');
  ids.visualService = await invoke('saveConnection', {
    name: '本机视觉服务', protocol: 'openai', baseUrl, model: 'vision-review', imageInput: true, apiKey: 'fixture-visual-service',
  });
  const fields = ['职责', '核对图片中的数字，向接单同事反馈结果。', '供应商', '本机视觉服务', '模型', 'vision-review', '权限', '写入时询问'];
  for (const [requester, name, allow] of [['kbot', '视觉助理', true], ['kbot', '文档核对员', false]]) {
    const proposer = (await snapshot()).bots.find((b) => b.id === requester);
    await invoke('saveBot', { ...proposer, mode: 'ask-on-write' });
    if (requester === 'kbot') await click('primaryBot');
    else await btn('#recentList .chat', proposer.name);
    await until(() => ev('document.querySelector("#head").innerText.includes(' + JSON.stringify(proposer.name) + ') && !document.querySelector("#input").inert'), '提议人的私聊未就绪');
    await ev('document.getElementById("input").focus()');
    await ev.typeText('请创建同事：' + name);
    await until(() => ev('document.getElementById("input").textContent.includes(' + JSON.stringify(name) + ') && !document.getElementById("send").disabled'), '创建请求尚未就绪');
    await click('send');
    await until(() => ev('!!document.querySelector("#decisions .creation-card")'), '缺少创建确认卡');
    assert.equal(await ev('document.querySelector(".creation-heading strong").textContent'), '创建' + name);
    assert.equal(await ev('document.querySelector(".creation-heading small").lastChild.textContent'), proposer.name + ' 提议');
    assert.equal(await ev('document.querySelector(".creation-heading small [data-bot]").dataset.bot'), requester);
    assert.deepEqual(await ev('[...document.querySelectorAll(".creation-card dl > *")].map(e=>e.textContent)'), fields);
    assert.ok(!(await snapshot()).bots.some((b) => b.name === name));
    if (allow) {
      assert.ok(await ev('document.querySelector("#primaryBot kbot-avatar").matches(\'[data-avatar-color="sky"][data-avatar-shape="cube"]\')'));
      await ev.capture('create-colleague-primary');
    } else {
      await ev.screen(true);
      assert.ok(await ev(`[...document.querySelectorAll('.creation-card dl > *, .creation-card button')].every(e=>{
        const r=e.getBoundingClientRect(), p=document.getElementById('decisions').getBoundingClientRect();
        return r.height>0 && r.top>=p.top && r.bottom<=p.bottom;
      })`), '窄窗中的字段和按钮应直接可见');
      await ev.capture('create-colleague-peer');
    }
    await btn('.creation-card button', allow ? '确认创建' : '拒绝');
    await until(async () => !(await invoke('snapshot', requester)).busyChats.includes(requester), '创建决定未结算');
    const result = (await snapshot()).bots.find((b) => b.name === name);
    if (allow) assert.deepEqual([result.role, result.connection, result.model, result.mode], [fields[1], ids.visualService, 'vision-review', 'ask-on-write']);
    else assert.equal(result, undefined);
  }
  await ev.screen(false);
  await click('primaryBot');
  await invoke('clearChat', 'kbot');
  const searchFile = join(root, 'bots', 'kbot', 'workspace', '预算 说明.md');
  await writeFile(searchFile, '本机检索样例');
  await mkdir(join(root, 'bots', 'kbot', 'workspace', '季度账册'));
  const receipt = join(root, 'mention-mcp.txt');
  await click('services');
  await click('extensions');
  await btn('#settingsBody button','导入 MCP JSON');
  await save({config:JSON.stringify({mcpServers:{资料查询:{
    command:process.execPath,args:[fileURLToPath(new URL('./mcp-fixture.mjs',import.meta.url)),receipt,receipt+'.finish'],
  }}})});
  await btn('#settingsBody button','让主 Bot 为团队分配');
  await until(()=>ev('document.getElementById("input").textContent.includes("整个团队")'),'全局推荐未进入主 Bot 输入框');
  await click('send');
  await until(()=>ev('document.querySelector("#decisions").innerText.includes("资料查询")'),'能力分配未列出确认明细');
  assert.ok(!(await snapshot()).enabledMcp[ids.writer].includes('资料查询'));
  await btn('#decisions button','允许一次');
  await until(async()=>(await snapshot()).enabledMcp[ids.writer].includes('资料查询'),'批准后能力未启用');
  await until(()=>ev('document.querySelector("#thread").innerText.includes("已完成本次能力分配。")'),'主 Bot 未回报');
  await btn('#recentList .chat','图文专员');await click('profile');await btn('#panel nav button','能力');
  const switchFor=n=>'#profileDialog [role=switch][aria-label="'+n+'"]';
  assert.equal(await ev('document.querySelector('+JSON.stringify(switchFor('资料查询'))+').ariaChecked'),'true');
  await ev('const capSearch=document.querySelector(".cap-command input");capSearch.value="资料";capSearch.dispatchEvent(new Event("input"))');
  await btn(switchFor('资料查询'),'');
  await until(async()=>!(await snapshot()).enabledMcp[ids.writer].includes('资料查询'),'关闭 MCP 未生效');
  assert.equal(await ev('document.querySelector(".cap-command input").value'),'资料');
  await ev('const filterInput=document.querySelector(".cap-command input");filterInput.value="";filterInput.dispatchEvent(new Event("input"))');
  await btn(switchFor('会议速记'),'');
  await until(async()=>(await snapshot()).enabledSkills[ids.writer].includes('会议速记')===false,'关闭技能未生效');
  await btn('#panel button','按职责推荐');
  await until(()=>ev('document.getElementById("input").textContent.includes("同事「图文专员」")'),'单人推荐未携带对象');
  await ev('const compose=document.getElementById("input");compose.replaceChildren();compose.dispatchEvent(new Event("input",{bubbles:true}));compose.focus()');
  await invoke('clearChat','kbot');
  await invoke('setMcpEnabled',{botId:'kbot',name:'资料查询',enabled:true});
  await ev.typeText('引用验收请$');
  await until(() => ev('document.querySelector("#attachMenu").innerText.includes("预算 说明.md")'), '裸 $ 没有文件候选');
  assert.ok(!await ev('document.querySelector("#attachMenu").innerText.match(/图文专员|会议速记/)'));
  assert.ok(await ev('document.getElementById("attachMenu").getBoundingClientRect().bottom <= document.getElementById("input").getBoundingClientRect().top'), '候选菜单遮住了正在输入的内容');
  await ev.capture('resource-picker');
  await ev.typeText('预算');
  await until(() => ev('document.querySelector("#attachMenu .highlighted")?.textContent === "预算 说明.md"'), '$ 未检索到接单同事工作目录中的文件');
  await ev.press('Tab');
  await until(() => ev('!!document.querySelector("#input .ref-file")'), 'Tab 未插入文件引用');
  await ev.typeText(' $季度账');
  await until(() => ev('document.querySelector("#attachMenu .highlighted")?.textContent === "季度账册"'), '$ 未列出工作目录中的文件夹');
  await ev.press('Tab');
  await until(() => ev('!!document.querySelector("#input .ref-folder")'), '未插入目录引用');
  await ev('document.querySelector("#input .ref-folder .ref-label").click()');
  assert.ok(await ev('document.activeElement.id==="referencePath" && document.getElementById("referencePath").value.endsWith("季度账册")'));
  await ev('document.getElementById("referencePath").value='+JSON.stringify(join(root,'missing-path')));
  await ev.press('Enter');
  await until(()=>ev('!!document.getElementById("pathError").textContent'),'路径错误未在编辑器中显示');
  await ev.press('Escape');
  assert.ok(await ev('!document.querySelector("#pathReference:popover-open") && !!document.querySelector("#input .ref-folder")'));
  await ev('document.querySelector("#input .ref-folder .ref-label").click();document.getElementById("referencePath").value='+JSON.stringify(notes));
  await ev.press('Enter');
  await until(()=>ev('document.querySelectorAll("#input .ref-file").length===2 && document.activeElement.id==="input"'),'目录引用未原位替换为文件引用');
  await ev.typeText(' ＄资料查');
  await until(() => ev('document.querySelector("#attachMenu .highlighted")?.textContent.includes("资料查询")'), '全角 $ 未列出 MCP');
  await ev.press('Enter');
  await until(() => ev('!!document.querySelector("#input .ref-mcp")'), 'MCP 引用未插入');
  assert.equal((await snapshot()).messages.length, 0);
  await until(() => ev('!document.getElementById("send").disabled'), '引用还未就绪');
  await click('send');
  await until(() => ev('document.querySelector("#decisions").innerText.includes("调用 MCP")'), '引用 MCP 未走工具权限')
    .catch(async (error) => { throw Error(error.message + ' ' + await ev('JSON.stringify([document.querySelector("#notice").innerText,document.querySelector("#thread").innerText])')); });
  assert.ok(await ev('[...document.querySelectorAll("#thread .mine .ref-file")].some(tag=>tag.dataset.reference==='+JSON.stringify(notes)+')'));
  await btn('#decisions button', '允许一次');
  try {
    await until(async () => (await stat(receipt)).size > 0 && await ev('document.querySelector("#delta #activity")?.textContent.includes("lookup_note")'), '实际 MCP 执行时缺少工具名称');
    await ev.capture('reply-tool-running');
  } finally { await writeFile(receipt + '.finish', 'done'); }
  await until(() => ev('document.querySelector("#thread").innerText.includes("引用工具返回 note-41")'), '未收到所引用的 MCP 工具结果');
  assert.ok((await stat(receipt)).size > 0);
  await idle();
  await ev('document.getElementById("input").focus()');
  await ev.typeText('预算 ');
  await ev.typeText('$');
  assert.ok(await ev('!document.getElementById("attachMenu").hidden'));
  await ev.typeText('500');
  assert.ok(await ev('document.getElementById("attachMenu").hidden && !document.querySelector("#input .ref-chip")'));
  await ev.press('Enter');
  await until(async () => (await snapshot()).messages.at(-1)?.body === '已收到预算金额。', '金额未作为原文发送到模型');
  assert.equal((await snapshot()).messages.at(-2).body, '预算 $500');
  const addColleague = (name, role) => invoke('saveBot', { name, role, connection: textId, mode: 'ask-on-write' });
  const buyer = await addColleague('合同审阅员', '采购合同 · 付款条款');
  const hr = await addColleague('合同审阅员', '劳动合同 · 入职复核');
  const finance = await addColleague('预算专员', '项目预算与成本核算');
  ids.finance = finance;
  const team = await invoke('createGroup', { title: '发布协作群', members: [ids.publisher, buyer] });
  const typeQuery = async (selector, query) => {
    await ev('document.querySelector(' + JSON.stringify(selector) + ').select()');
    await ev.typeText(query);
  };
  await until(() => ev('document.querySelector("#recentList").textContent.includes("发布协作群")'), '新群未进入工作台');
  await ev.findChat();
  await typeQuery('#directory input', 'htsy');
  assert.equal(await ev('document.querySelectorAll("#directoryRows [role=option]").length'), 2);
  await ev.capture('team-search-directory');
  await btn('#directoryRows button', '劳动合同');
  await until(async () => await ev('document.querySelector("#speaker").dataset.chat') === hr, '同名同事打开错误');
  await ev.findChat();
  await typeQuery('#directory input', 'fbxzq');
  await ev.press('Enter');
  await until(async () => await ev('document.querySelector("#speaker").dataset.chat') === team, '键盘未打开群聊');
  await ev('document.querySelector("#input").focus()');
  await ev.typeText('请 @预算');
  const manage = () => btn('#attachMenu button', '管理群成员');
  await manage();
  assert.equal(await ev('document.querySelector("#memberQuery").value'), '预算');
  await click('closeDialog');
  await until(() => ev('!document.querySelector("#attachMenu").hidden && document.activeElement.id==="input"'), '取消编辑未返回原输入位置');
  await manage();
  await ev.press('Enter');
  await ev.capture('team-search-members');
  await typeQuery('#memberQuery', '采购');
  assert.ok(await ev('document.querySelector("#memberChips").textContent.includes("预算专员")'));
  await save({});
  await until(() => ev('document.querySelector("#attachMenu .highlighted .team-name")?.textContent === "@预算专员"'), '加群后未在原草稿恢复点名');
  assert.deepEqual((await snapshot()).chats.find((c) => c.id === team).members.sort(), [ids.publisher, buyer, finance].sort());
  await ev.capture('team-search-mention');
  await ev.press('Tab');
  assert.ok(await ev('document.querySelector("#input").firstChild.textContent==="请 " && document.querySelector("#input .ref-chip")?.dataset.reference==="@预算专员"'));
  assert.equal((await invoke('snapshot', team)).messages.length, 0);
  const beforeMention = requests.length;
  await ev.press('Enter');
  await until(async () => {
    const reply = (await invoke('snapshot', team)).messages.at(-1);
    return reply?.author === finance && reply.body === '已接到预算核对请求。';
  }, '新增成员未以本人的身份在原群回复');
  assert.equal(requests.length - beforeMention, 2);
  await click('primaryBot');
  await until(() => ev('document.querySelector("#speaker").dataset.chat==="kbot"'), '未打开原私聊');
  await ev('document.querySelector("#input").focus()');
  await ev.typeText('请整理这次排版验收的结果。');
  await ev.press('Enter');
  const atLatest = () => ev('(()=>{const t=document.querySelector("#thread");return t.scrollHeight-t.clientHeight-t.scrollTop<=2})()');
  try {
    await until(() => ev('document.querySelector("#delta .stream-text h2")?.textContent==="工作台阅读体验" && !!document.querySelector("#delta table td")'), '流式表格未渲染');
    await until(atLatest, '流式表格出现时没有追底');
    const target=JSON.stringify('chat-'+ids.writer);
    const point=await ev(`(() => {
      const btn=document.getElementById(${target});
      btn.scrollIntoView({block:'center',behavior:'instant'});
      const r=btn.getBoundingClientRect();
      return {x:r.x+r.width/2,y:r.y+r.height/2};
    })()`);
    await ev.mouseButton('mousePressed',point);
    // Refresh the workbench between a real press and release while the stream is open.
    await ev('document.getElementById("speaker").dispatchEvent(new Event("change"))');
    await ev.mouseButton('mouseReleased',point);
    await until(()=>ev('document.querySelector("#speaker").dataset.chat==='+JSON.stringify(ids.writer)
      +' && document.getElementById('+target+').getAttribute("aria-current")==="true"'),'流式刷新吞掉了侧栏会话点击');
    await click('primaryBot');
    await until(()=>ev('document.querySelector("#delta .stream-text h2")?.textContent==="工作台阅读体验"'),'切回后未续显流式回复');
  } finally { finishRichReply.resolve(); }
  await until(() => ev('document.querySelector("#thread .message:last-child .message-body summary")?.textContent==="查看依据"'), '定版消息未保留 HTML 折叠内容');
  await until(atLatest, '流式回合结束时没有追底');
  await btn('#thread .message:last-child .message-body summary', '查看依据');
  await until(()=>ev('document.querySelector("#thread .message:last-child .message-body details")?.open'),'定版阅读详情未展开');
  await ev.capture('rich-reply', '#thread .message:last-child');
  await ev('document.querySelector("#input").focus()');
  await ev.typeText('请生成 **HTML 阅读样例**。');
  await until(() => ev('document.querySelector("#input").textContent.includes("HTML 阅读样例") && !document.querySelector("#send").disabled'), 'HTML 阅读请求尚未就绪');
  await click('send');
  await btn('#decisions button', '允许一次');
  await btn('#thread .file', 'reading.html');
  await until(() => ev('document.querySelector("#delivery").open && document.querySelector("#deliveryBody h1")?.textContent==="交付摘要"'), 'HTML 交付未按文档预览');
  assert.equal(await ev('document.querySelector("#thread .message.mine:last-of-type strong")?.textContent || [...document.querySelectorAll("#thread .message.mine strong")].at(-1)?.textContent'), 'HTML 阅读样例');
  await click('closeDelivery');
  await ev('document.querySelector("#input").focus()');
  await ev.typeText('请分别查证三项产品信息。');
  await until(() => ev('!document.querySelector("#send").disabled'), '检索请求尚未就绪');
  await click('send');
  const captureResearch = async (name, selector) => {
    if (!process.env.KBOT_UI_CAPTURE_DIR) return;
    await ev('document.querySelector(' + JSON.stringify(selector) + ').scrollIntoView({block:"center",behavior:"instant"})');
    await ev.capture(name,selector);
  };
  try {
    await until(()=>ev('document.querySelector("#delta .worklog[open] .reply-steps")?.innerText.includes("协作工作台 发布记录")'), '实时进度缺少实际检索词');
    await captureResearch('research-running','#delta');
    await ev(`(() => {
      const p=[...document.querySelectorAll("#thread .message[data-seq] .message-body p")].find(el=>el.firstChild?.nodeType===3 && el.firstChild.length>=3);
      p.scrollIntoView({block:"start"});
      const s=getSelection(); s.setBaseAndExtent(p.firstChild,0,p.firstChild,3);
      window.readingCheck={seq:p.closest(".message").dataset.seq,text:s.toString(),top:p.getBoundingClientRect().top};
    })()`);
  } finally { finishSearch.resolve(); }
  await idle();
  assert.ok(await ev(`getSelection().toString() === readingCheck.text && Math.abs(document.querySelector('[data-seq="'+readingCheck.seq+'"] .message-body p').getBoundingClientRect().top-readingCheck.top)<3`),'工具返回与交付后应保留选区和阅读位置');
  await ev('getSelection().removeAllRanges()');
  await until(()=>ev('!document.querySelector("#goLatest").hidden'),'上翻后缺少返回最新入口');
  await click('goLatest');
  await until(()=>ev('document.querySelector("#thread .message:last-child .message-body")?.textContent.includes("该项仍待核实")'), '缺少检索总结');
  assert.deepEqual([...searched].sort(), [...topics].sort());
  const research = '#thread .message:last-child';
  await until(()=>ev('document.querySelector("'+research+' .worklog summary")?.textContent.includes("搜索 3 次")'), '缺少实际调用次数');
  assert.ok(await ev('!document.querySelector("'+research+' .worklog").open'));
  await captureResearch('research-answer',research);
  await ev('document.dispatchEvent(new KeyboardEvent("keydown",{key:"f",ctrlKey:true,bubbles:true,cancelable:true}))');
  await ev.typeText(topics[1]);
  await until(()=>ev('document.querySelector("#findCount").textContent==="1 / 1" && document.querySelector("#thread .message:last-child .worklog").open && CSS.highlights.has("chat-hit")'),'未定位到折叠记录中的检索词');
  await ev.capture('find-in-worklog');
  assert.equal(await ev('[...CSS.highlights.get("chat-hit")][0].toString()'),topics[1]);
  await click('closeFind');
  const rows = await ev('[...document.querySelectorAll("'+research+' .reply-steps li")].map(li=>li.innerText)');
  for (const [i,topic] of topics.entries()) assert.ok(rows.some(row=>row.includes(topic) && row.includes(i===2?'失败':'已完成')), JSON.stringify(rows));
  await captureResearch('research-details',research);
  assert.ok(await ev('document.querySelector(".message:last-child .research-sources")?.textContent.includes("未附")'));
  await send('打开本地验收网页');
  await until(()=>ev('document.querySelector(".message:last-child .research-sources a")?.pathname === "/source-page"'), '获取网页后缺少实际来源');
  await send('检查命令审批');
  await until(()=>ev('!!document.querySelector("#delta #decisions .decision-actions")'), '未进入待确认状态');
  await ev('document.querySelector("#input").focus()');
  await ev.typeText('预算 $500');
  await until(()=>ev('document.querySelector("#send").innerText === "排队发送" && !document.querySelector("#stop").hidden'), '两个操作未同时显示');
  assert.ok(await ev('document.querySelector("#stop").getBoundingClientRect().right < document.querySelector("#send").getBoundingClientRect().left'));
  await captureResearch('queue-controls','#composer');
  await ev('document.querySelector("#thread").scrollTop=0');
  await until(()=>ev('!document.querySelector("#goLatest").hidden'),'排队前未进入历史阅读位置');
  await ev('document.querySelector("#input").dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true,cancelable:true}))');
  await until(()=>ev('document.querySelector("#messageQueue").innerText.includes("预算 $500") && !!document.querySelector("#decisions .decision-actions")'), '排队干扰了当前审批');
  await until(atLatest,'进行中追加消息后没有恢复追底');
  await ev.typeText('请先处理新指令');
  await click('openTeamCenter');
  await until(()=>ev('document.querySelector("#teamCenter [data-kind=queued]")?.innerText.includes("预算 $500")'),'总控未显示排队中的输入');
  await centerAction('running','stop');
  await until(()=>ev('!document.querySelector("#teamCenter [data-kind=running]")'),'总控停止未生效');
  await click('returnFromTeam');
  await until(()=>ev('!document.querySelector("#delta") && document.querySelector("#messageQueue").innerText.includes("继续队列") && document.querySelector("#send").ariaLabel === "发送" && document.querySelector("#stop").hidden'), '停止后队列应暂停，同时恢复普通发送');
  await captureResearch('queue-paused','#composer');
  assert.equal(await ev('document.querySelector("#input").textContent'),'请先处理新指令');
  await ev('document.querySelector("#input").dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true,cancelable:true}))');
  await until(()=>ev('!document.querySelector("#delta") && document.querySelector("#messageQueue").innerText.includes("继续队列") && [...document.querySelectorAll(".message.mine")].at(-1).innerText.includes("请先处理新指令")'), '新指令应独立发送，原队列继续暂停');
  await btn('#messageQueue button','继续队列');
  await until(()=>ev('!document.querySelector("#delta") && document.querySelector("#messageQueue").hidden && [...document.querySelectorAll("#thread .message[data-seq] .message-body")].at(-1)?.textContent.includes("已收到预算金额。")'), '队列未在用户继续后完成');
  await send('检查命令审批');
  await until(()=>ev('!!document.querySelector("#delta #decisions .decision-actions")'),'引导测试没有进入工具等待');
  await ev(`(() => {
    const input=document.querySelector('#input'), data=new DataTransfer();
    const bytes=Uint8Array.from(atob(${JSON.stringify(expectedImage.split(',')[1])}),c=>c.charCodeAt(0));
    data.items.add(new File([bytes],'guidance.png',{type:'image/png'}));
    input.focus();
    input.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}));
  })()`);
  await until(()=>ev('!!document.querySelector("#input .ref-image")'),'引导截图没有插入输入框');
  assert.equal(await ev('document.querySelector("#send").disabled'),false,'截图已经载入时应能立即排队');
  await ev.typeText('引导验收：先整理意见');
  await ev('document.querySelector("#input").dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true,cancelable:true}))');
  await until(()=>ev('!!document.querySelector(".queue-ordinary [data-queue-action^=steer]")'),'粘贴图片后的排队消息缺少引导按钮');
  await invoke('submit',{chat:'kbot',text:'这条留在普通队列'});
  await btn('#messageQueue button','引导');
  await until(()=>ev('document.querySelector(".queue-guidance")?.textContent.includes("先整理意见") && document.querySelector(".queue-ordinary")?.textContent.includes("这条留在普通队列")'),'本轮引导和普通队列未分开显示');
  await invoke('submit',{chat:'kbot',text:'整理成一份简短的对照表，最后列出需要我确认的事项。'});
  await invoke('submit',{chat:'kbot',parts:['按优先级列出下一步。',{kind:'file',value:notes}]});
  await until(()=>ev('document.querySelector("[data-queue-action=more-queued]")?.textContent==="查看其余 1 条"'),'多条排队没有收起');
  assert.equal(await ev('document.querySelectorAll(".queue-ordinary li:not([hidden])").length'),2);
  assert.equal(await ev('document.querySelector(".queue-guidance strong").textContent'),'引导待接收');
  assert.equal(await ev('!!document.querySelector("#delta .guidance-record")'),false);
  await captureResearch('guidance-and-queue','#composer');
  await btn('.queue-ordinary button','查看其余');
  assert.equal(await ev('document.querySelectorAll(".queue-ordinary li:not([hidden])").length'),3);
  assert.ok(await ev('document.querySelector(".queue-ordinary li:last-child").textContent.includes("需在下一轮载入") && !document.querySelector(".queue-ordinary li:last-child [data-queue-action^=steer]")'));
  await ev.screen(true);
  assert.ok(await ev('document.querySelector("#messageQueue").scrollWidth<=document.querySelector("#messageQueue").clientWidth+1'));
  await ev.screen(false);
  for(let i=0;i<3;i++){
    await btn('.queue-ordinary button','移除');
    await until(()=>ev('document.querySelectorAll(".queue-ordinary li").length==='+String(2-i)),'移除后队列没有更新');
  }
  await btn('#decisions button','拒绝');
  try {
    await until(()=>ev('!document.querySelector(".queue-guidance") && document.querySelector("#delta .guidance-record")?.textContent.includes("引导验收：先整理意见") && !!document.querySelector("#delta .guidance-record .ref-image img")'),'Bot 工作期间未显示已接收引导');
  } finally { finishGuidedReply.resolve(); }
  await until(()=>ev('!document.querySelector("#delta") && document.querySelector("#thread .message:last-child .guidance-record strong")?.textContent==="已接收引导" && document.querySelector("#thread .message:last-child .message-body")?.textContent.includes("已按本轮补充调整")'),'引导记录未保留在定版回复内');
  assert.equal(await ev('[...document.querySelectorAll(".message.mine")].some(el=>el.textContent.includes("引导验收：先整理意见"))'),false);
  await ev('document.querySelector("#thread .message:last-child .guidance-record .ref-image button").click()');
  await until(()=>ev('document.querySelector("#imageViewer").open && document.querySelector("#fullImage").src==='+JSON.stringify(expectedImage)),'引导记录未保存可打开的原图');
  await click('closeImage');
  await click('primaryBot');
  await invoke('saveBot',{...(await snapshot()).bots.find(b=>b.id==='kbot'),mode:'full-access'});
  const originalGroup = await invoke('createGroup',{title:'重复群验收',members:[ids.writer]});
  const secondGroup = await invoke('createGroup',{title:'重复群验收',members:['kbot']});
  for (const [request,id] of [['加入桌面验收原群',originalGroup],['删除桌面验收重复群',secondGroup]]) {
    await send(request);
    if (id === secondGroup) {
      await until(()=>ev('document.querySelector("#decisions")?.textContent.includes('+JSON.stringify(id)+')'), '删群审批卡没有标出群 ID');
      await btn('#decisions button','允许一次');
    }
    await until(()=>ev('!document.querySelector("#delta") && document.querySelector("#thread .message:last-child .message-body")?.textContent.includes('+JSON.stringify(id)+')'),'群操作未取得目标 ID 回执');
  }
  const remainingGroups = (await snapshot()).chats.filter(g=>g.title==='重复群验收');
  assert.equal(remainingGroups.length,1);
  assert.equal(remainingGroups[0].id,originalGroup);
  assert.deepEqual(remainingGroups[0].members,[ids.writer,'kbot']);
  await click('add');
  await ev(`const select=document.querySelector('#form [name=engine]');select.value='claude-cli';select.dispatchEvent(new Event('change',{bubbles:true}));`);
  assert.ok(await ev("document.querySelector('#form [name=connection]').closest('label').hidden && !document.querySelector('#form [name=cliModel]').disabled"));
  await save({name:'CLI 桌面同事',cliModel:'sonnet'});
  await until(async()=> (await snapshot()).bots.some(b=>b.engine==='claude-cli' && b.model==='sonnet'), 'CLI 同事资料未保存');
  await click('profile'); await btn('#panel button','记忆'); await btn('#panel button','添加记忆');
  await save({topic:'复核口径',content:'按有效件数'});
  await btn('#panel button','编辑 复核口径'); await save({content:'使用当期件数'});
  await until(()=>ev("document.querySelector('#panel').textContent.includes('使用当期件数')"),'记忆未更新');
  await btn('#panel button','删除 复核口径'); await save({});
  await btn('#panel button','长期职责'); await btn('#panel button','新增职责');
  await ev("const f=document.querySelector('#form').elements;f.kind.value='schedule';f.kind.dispatchEvent(new Event('change',{bubbles:true}));");
  await save({goal:'工作日检查',frequency:'weekdays'});
  await until(()=>ev("document.querySelector('#panel').textContent.includes('工作日 09:00')"),'日历职责未显示');
  await btn('#panel button','编辑职责');
  async function replaceTime(previous,next) {
    await btn('#form .duty-times button',previous);
    await ev(`{const input=document.querySelector('#form [name=time]');input.value=${JSON.stringify(next)};input.dispatchEvent(new Event('input',{bubbles:true}));}`);
    await btn('#form button','添加时间');
  }
  await replaceTime('09:00','09:15');
  await save({goal:'核对当期清单'});
  await until(()=>ev("document.querySelector('#panel').textContent.includes('核对当期清单') && document.querySelector('#panel').textContent.includes('工作日 09:15')"),'原职责没有更新');
  await click('primaryBot');
  await until(()=>ev('document.querySelector("#speaker").dataset.chat==="kbot"'),'主 Bot 私聊未打开');
  await click('openTeamCenter');
  const dutyCard='#team-section-duties [data-kind=duty]';
  await until(()=>ev(`document.querySelector('${dutyCard}')?.innerText.includes('工作日 09:15（本机时间）')`),'总控未显示实际日历规则');
  assert.ok((await ev(`document.querySelector('${dutyCard}').innerText`)).includes('下次执行'));
  await ev(`document.querySelector('${dutyCard} [data-action=edit]').click()`);
  await replaceTime('09:15','10:30');
  await ev(`{const f=document.querySelector('#form');f.elements.frequency.value='weekly';f.elements.frequency.dispatchEvent(new Event('change',{bubbles:true}));f.querySelector('[name=weekday][value="2"]').click();}`);
  await save({});
  await until(()=>ev(`document.querySelector('${dutyCard}').innerText.includes('每周二 10:30')`),'跨会话编辑后未刷新职责规则');
  await ev(`document.querySelector('${dutyCard} [data-action=edit]').click()`);
  assert.equal(await ev('document.querySelector("#form [name=weekday]:checked").value'),'2');
  await click('closeDialog');
  await click('returnFromTeam');
  await send('保存路径验收报告');
  await until(()=>ev('document.querySelector("#thread .message:last-child .message-body")?.textContent.includes("路径验收报告已登记")'),'缺少原始交付');
  const checkGroup=await invoke('createGroup',{title:'群入口一致性',members:[ids.writer,'kbot']});
  ids.entryGroup=checkGroup;
  await send('把路径验收报告转给入口一致性群');
  await until(()=>ev('document.querySelector("#thread").innerText.includes("已转交入口一致性群")'),'未分享验收报告');
  await btn('#recentList .chat','群入口一致性');
  await until(()=>ev('document.querySelector("#speaker").dataset.chat==='+JSON.stringify(checkGroup)),'未进入验收群');
  for(const [index,entry] of ['自动选人','群内点名','指定成员'].entries()){
    const chosen=index===2?ids.writer:'';
    await ev('document.querySelector("#speaker").value='+JSON.stringify(chosen)+';document.querySelector("#speaker").dispatchEvent(new Event("change"))');
    await send((index===1?'@图文专员 ':'')+'介绍路径验收报告');
    await until(async()=>{
      const state=await invoke('snapshot',checkGroup);
      const replies=state.messages.filter(m=>m.author===ids.writer && m.body.includes('核实 23'));
      if(replies.length!==index+1) return false;
      const links=state.replyLinks.filter(l=>l.seq===replies.at(-1).seq);
      return JSON.parse(links.find(l=>l.kind==='progress').ref).route.entry===entry &&
        JSON.parse(links.find(l=>l.kind==='activity').ref).some(s=>s.tool==='read_file' && s.status==='已完成');
    },entry+'未读回原交付');
  }
  await until(()=>ev('document.querySelector("#thread .message:last-child .message-body")?.textContent.includes("核实 23")'),'原群未显示最后一份答复');
  const originalChat = 'kbot', docPath = join(root,'entry-report.md');
  const originalMessage=(await snapshot()).messages.find(m=>m.author==='user' && m.body==='保存路径验收报告');
  await ev.findChat();
  await until(()=>ev('document.querySelector("#directory").open && document.querySelectorAll("#directory [data-pane]").length===3'), 'Ctrl+K 未打开三页搜索');
  const choosePane=pane=>ev('document.querySelector('+JSON.stringify('#directory [data-pane="'+pane+'"]')+').click()');
  const queryArchive=text=>ev('{const search=document.querySelector("#directory input");search.value='+JSON.stringify(text)+';search.dispatchEvent(new Event("input",{bubbles:true}));search.focus()}');
  await choosePane('messages');
  await queryArchive('保存路径验收报告');
  const hit = '[data-seq="'+originalMessage.seq+'"]';
  await until(()=>ev('!!document.querySelector('+JSON.stringify('#archiveRows '+hit)+')'),'全局搜索未找到私聊中的原始任务');
  await ev.press('Enter');
  await until(()=>ev('document.querySelector("#speaker").dataset.chat==="kbot" && !!document.querySelector('+JSON.stringify('#thread .search-target'+hit)+')'),'回车没有定位到原私聊目标消息');
  assert.ok(await ev(`(() => {
    const message=document.querySelector('${'#thread .search-target'+hit}'), viewport=document.querySelector('#thread');
    return message.getBoundingClientRect().top < viewport.getBoundingClientRect().bottom &&
      message.getBoundingClientRect().bottom > viewport.getBoundingClientRect().top;
  })()`),'命中气泡没有滚动到可见区域');
  // A note from a pre-progress desktop archive has its own message ID but renders inside its reply.
  const oldProfile = new DatabaseSync(join(root,'workbench.sqlite'));
  let noteId;
  try {
    oldProfile.exec('PRAGMA busy_timeout=5000; BEGIN IMMEDIATE');
    const add = oldProfile.prepare('INSERT INTO messages(chat,author,body,stamp) VALUES(?,?,?,?)');
    noteId = Number(add.run(ids.writer,ids.writer,'旧档折叠的批次核对记录',Date.now()).lastInsertRowid);
    const reply = add.run(ids.writer,ids.writer,'批次已核实',Date.now());
    oldProfile.prepare("INSERT INTO reply_links VALUES(?,'progress',?)").run(reply.lastInsertRowid,
      JSON.stringify({notes:[noteId],legacy:true,thinking:false}));
    oldProfile.exec('COMMIT');
  } finally { oldProfile.close(); }
  await ev.findChat();
  await choosePane('messages');
  await queryArchive('旧档折叠的批次');
  await until(()=>ev('!!document.querySelector('+JSON.stringify('#archiveRows [data-seq="'+noteId+'"]')+')'),'遗漏旧档折叠消息');
  await ev.press('Enter');
  await until(()=>ev('document.querySelector('+JSON.stringify('#thread .search-target[data-note-seq="'+noteId+'"]')+')?.closest("details")?.open'),
    '定位没有展开历史折叠的目标说明');
  await click('openTeamCenter');
  await until(()=>ev('Array.from(document.querySelectorAll(".team-file")).some(file=>file.dataset.path==='+JSON.stringify(docPath)+')'),'最近交付中缺少验收报告');
  await ev('Array.from(document.querySelectorAll(".team-file")).find(file=>file.dataset.path==='+JSON.stringify(docPath)+').click()');
  await until(()=>ev('document.querySelector("#delivery").open && document.querySelector("#deliveryBody").textContent.includes("已核实 23")'),'总控页未预览交付文件');
  await click('closeDelivery');
  await click('returnFromTeam');
  const openAssets=async()=>{
    if(!await ev('document.querySelector("#directory").open')) {
      await click('openTeamCenter');
      await click('teamDeliverables');
    }
    await choosePane('files');
    await queryArchive('entry-report');
    await ev('{const filter=document.querySelector("#directoryBotFilter");filter.value="kbot";filter.dispatchEvent(new Event("change",{bubbles:true}))}');
  };
  const assetAction=async name=>{
    const selector='#archiveRows [data-path]';
    await until(()=>ev('(()=>{const row=[...document.querySelectorAll('+JSON.stringify(selector)+')].find(r=>r.dataset.path==='+JSON.stringify(docPath)+');if(!row)return false;row.querySelector('+JSON.stringify('[data-action="'+name+'"]')+').click();return true})()'),
      '没有在交付原件行找到操作 '+name);
  };
  await openAssets();
  await assetAction('preview');
  await until(()=>ev('document.querySelector("#delivery").open && document.querySelector("#deliveryBody").textContent.includes("已核实 23")'),'交付库未预览所选文件');
  await click('closeDelivery');
  await openAssets();
  await assetAction('open-chat');
  await until(()=>ev('!document.querySelector("#directory").open && document.querySelector("#speaker").dataset.chat==="kbot"'),'交付文件未跳转至原会话');
  const content=await readFile(docPath);
  await unlink(docPath);
  try {
    await assert.rejects(invoke('revealFile',{chat:originalChat,path:docPath}));
    await link(join(root,'auth.json'),docPath);
    await assert.rejects(invoke('revealFile',{chat:originalChat,path:docPath}));
    assert.ok(!(await invoke('listDeliverables',{query:'entry-report'})).some(d=>d.path===docPath));
  } finally {
    await unlink(docPath).catch(error=>{if(error.code!=='ENOENT')throw error;});
    await writeFile(docPath,content);
  }
  // Compare real groups in the same sidebar and confirm every surface keeps member order.
  const portraitMembers=(await snapshot()).bots.slice(0,4).map(b=>b.id);
  assert.equal(portraitMembers.length,4);
  const portraitGroups=[];
  for(const [index,title] of ['选题搭档','产品讨论群','发布协作组'].entries()){
    const members=portraitMembers.slice(0,index+2);
    const id=await ev('window.kbot.call("createGroup",'+JSON.stringify({title,members})+')');
    await ev('window.kbot.call("setChatPinned",'+JSON.stringify({id,pinned:true})+')');
    portraitGroups.push(id);
    const selector='#pinnedChats #chat-'+id+' .group-icon';
    await until(()=>ev('document.querySelectorAll('+JSON.stringify(selector+' kbot-avatar')+').length==='+members.length),'侧栏合影人数不符');
    assert.deepEqual(await ev('[...document.querySelectorAll('+JSON.stringify(selector+' kbot-avatar')+')].map(x=>x.dataset.bot)'),members);
  }
  await click('chat-'+portraitGroups[1]);
  await until(()=>ev('document.querySelector("#head .title").textContent==="产品讨论群"'),'合影群未打开');
  await assertPortraitMoves('#head .group-icon kbot-avatar');
  await ev('document.querySelector(".side-scroll").scrollTop=0');
  await ev.capture('group-portraits-sidebar','#sidebar');
  await click('profile');
  await click('findChat');
  await ev.typeText('产品讨论群');
  for(const selector of ['#head','#panel .identity','#directoryRows']){
    const faces=JSON.stringify(selector+' .group-icon kbot-avatar');
    await until(()=>ev('document.querySelectorAll('+faces+').length===3'),'群资料、标题或搜索缺少成员头像');
    assert.deepEqual(await ev('[...document.querySelectorAll('+faces+')].map(x=>x.dataset.bot)'),portraitMembers.slice(0,3));
  }
  await ev.escape();
  await click('primaryBot');
  await until(()=>ev('document.querySelector("#speaker").dataset.chat==="kbot"'), '未切回私聊');
  await send('预算 $500');
  await idle();
  await until(()=>ev('document.querySelector("#contextGauge").dataset.level==="normal"'), '未显示当前模型上下文水位');
  const previous = (await snapshot()).messages.at(-1);
  assert.equal(previous.body, '已收到预算金额。');
  const beforeBranch=await snapshot(), original=beforeBranch.navigation.turns.at(-1);
  assert.equal(original.reply,previous.seq);
  await btn('#thread [data-seq="'+original.reply+'"] button','重试');
  await until(async()=>{const n=(await snapshot()).navigation.turns.at(-1);return n.seq!==original.seq && n.choices.includes(original.seq);},'重试未保留原回答');
  const retrySeq=(await snapshot()).navigation.turns.at(-1).seq;
  await btn('#thread [data-seq="'+retrySeq+'"] button.branch-action','‹');
  await until(async()=>(await snapshot()).messages.at(-1).seq===previous.seq,'未切回原版');
  await btn('#thread [data-seq="'+original.seq+'"] button','编辑重发');
  await ev('document.getElementById("branchText").value="Phase 4 edit"');
  await btn('#branchEdit button','重发');
  await until(async()=>(await snapshot()).messages.at(-1).body==='Edited answer','编辑分支未完成');
  await click('sideChat');
  await until(()=>ev('document.getElementById("sidePanel").open'),'旁聊未打开');
  await ev.typeText('Phase 4 aside');
  await click('sideSend');
  await until(()=>ev('document.getElementById("sideHistory").textContent.includes("Aside answer")'),'旁聊未回答');
  await click('sideClose');await click('sideChat');
  await until(()=>ev('document.getElementById("sidePanel").open && document.getElementById("sideHistory").textContent.includes("Aside answer")'),'旁聊未续接');
  assert.ok(!(await snapshot()).messages.some(m=>m.body.includes('Phase 4 aside') || m.body.includes('Aside answer')));
  await click('sideClose');
  const branch=(await snapshot()).navigation;
  await ev('window.kbot.call("changeBranch",'+JSON.stringify({chat:'kbot',session:branch.session,seq:branch.turns.at(-1).seq,choice:original.seq})+')');
  await until(async()=>(await snapshot()).messages.at(-1).seq===previous.seq,'编辑后未恢复原分支');
  verifyCheckpoint = true;
  try {
    await click('contextGauge');
    await click('compactChat');
    await until(async () => (await snapshot()).checkpoints.some(c => c.kind === 'compact') || await ev('document.querySelector("#notice").innerText.includes("目前无需压缩")'), '桌面未显示 Host 压缩结果');
  } finally { verifyCheckpoint = false; }
  await click('contextGauge');
  await click('startNewTopic');
  const divider = '.topic-divider[data-cutoff="' + previous.seq + '"]';
  await until(()=>ev('document.querySelector('+JSON.stringify(divider)+')?.textContent.includes("新话题")'), '历史流缺少新话题分割线');
  await send('请先处理新指令');
  await idle();
  const positioned = await ev(`(() => {
    const divider = document.querySelector('${divider}');
    const old = document.querySelector('.message[data-seq="${previous.seq}"]');
    const latest = document.querySelector('#thread .message:last-child');
    return old?.textContent.includes('已收到预算金额。') && latest?.textContent.includes('已单独处理新指令。')
      && Boolean(old.compareDocumentPosition(divider) & Node.DOCUMENT_POSITION_FOLLOWING)
      && Boolean(divider.compareDocumentPosition(latest) & Node.DOCUMENT_POSITION_FOLLOWING);
  })()`);
  assert.ok(positioned, '原话题消息、分割线、新话题回复应按原顺序显示');
  await click('openGoal');
  assert.equal(await ev('document.getElementById("goalPreset").value'),'2000000');
  await ev('document.getElementById("goalObjective").value="Phase 4 desktop goal";document.getElementById("goalCriteria").value="本地回环完成"');
  await click('goalApply');
  await until(()=>ev('document.querySelector("#goalBar strong")?.textContent==="Phase 4 desktop goal" && document.querySelector("#goalBar").textContent.includes("已完成")'),'目标状态栏未显示结案');
  await idle();
  await btn('#goalBar button','清除');
  await until(()=>ev('document.getElementById("goalBar").hidden && !document.getElementById("openGoal").hidden'),'目标清除后未恢复入口');
  const officePath=join(root,'核对清单.csv');
  await writeFile(officePath,'批次,实际入库,说明\r\n甲,734,"两处,已核对"\r\n乙,12,正常\r\n');
  await ev('document.querySelector("#input").focus()');
  await ev.typeText('请核对表内的入库数量。');
  await ev.dropFiles([officePath]);
  await until(()=>ev('document.querySelector("#input .ref-file .document-badge")?.textContent==="CSV" && !document.querySelector("#send").disabled'),'真实拖入表格后未识别 CSV 徽标');
  await click('send');
  await until(()=>ev('document.querySelector("#thread .message:last-child .message-body")?.textContent.includes("清单实际入库 734")'),'附表回合没有通过文档工具读到实际单元格');
  await ev('([...document.querySelectorAll("#thread .ref-file")].find(chip=>chip.dataset.reference==='+JSON.stringify(officePath)+'))?.querySelector("button").click()');
  await until(()=>ev('document.querySelector("#delivery").open && document.querySelector("#deliveryBody table")?.textContent.includes("两处,已核对")'),'历史文档引用没有打开安全表格预览');
  assert.equal(await ev('document.querySelector("#openOriginal").textContent'),'用系统应用打开');
  for(const theme of ['paper','obsidian','porcelain']) {
    assert.ok(await ev(`(() => {
      const select=document.querySelector('#themeSelect');
      select.value=${JSON.stringify(theme)};select.dispatchEvent(new Event('change'));
      const dialog=document.querySelector('#delivery');
      const cell=dialog.querySelector('td'), button=dialog.querySelector('#openOriginal');
      return document.documentElement.dataset.theme===select.value && cell?.getBoundingClientRect().height>0 &&
        button.getBoundingClientRect().bottom<=dialog.getBoundingClientRect().bottom;
    })()`),'文档预览在主题 '+theme+' 下显示异常');
  }
  await click('closeDelivery');
  const fileBot=await invoke('saveBot',{name:'附件验收员',role:'整理交付',connection:textId,mode:'full-access'});
  await btn('#recentList .chat','附件验收员');
  await until(()=>ev('document.querySelector("#head").innerText.includes("附件验收员") && !document.querySelector("#chatFiles").hidden'),'空会话没有文件入口');
  await click('chatFiles');
  await until(()=>ev('document.querySelector("#panel .file-empty")?.textContent==="暂无文件"'),'空工作区未就绪');
  assert.ok(await ev('document.querySelector("#panel .file-panel-toolbar button")?.checkVisibility()'),'空工作区缺少打开目录入口');
  const output=join(root,'bots',fileBot,'workspace','交付');
  await mkdir(output,{recursive:true});
  const draft=join(output,'方案.md'), final=join(output,'终稿.md');
  await writeFile(draft,'# 独立落盘的方案');
  const listed=name=>ev('[...document.querySelectorAll("#panel .file-name")].some(el=>el.textContent==='+JSON.stringify(name)+')');
  await until(()=>listed('方案.md'),'无消息无登记时右栏没有自动出现磁盘文件');
  await rename(draft,final);
  await until(async()=>await listed('终稿.md') && !await listed('方案.md'),'右栏没有跟随文件改名');
  await btn('#panel .panel-file .file-action','预览');
  await until(()=>ev('document.querySelector("#deliveryBody h1")?.textContent==="独立落盘的方案"'),'磁盘文件无法预览');
  await click('closeDelivery');
  await unlink(final);
  await until(()=>ev('document.querySelector("#panel .file-empty")?.textContent==="暂无文件" && !document.querySelector("#panel .panel-file")'),'右栏未移除已删除文件');
  await click('dismiss');
  await send('整理附件展示样本');
  await until(()=>ev('document.querySelector("#thread .more-files")?.textContent.includes("另有 7 个过程文件")'),'交付与七份脚本没有正确分级');
  assert.equal(await ev('document.querySelectorAll("#thread .file-card").length'),1);
  assert.equal(await ev('document.querySelector("#thread .file-name").textContent'),'附件日报.md');
  assert.ok(await ev('!document.querySelector("#thread .older-files")'));
  await btn('#thread .more-files','在右侧栏查看');
  await until(()=>ev('document.querySelector("#chatFiles").ariaPressed==="true" && document.querySelectorAll("#panel .panel-file").length===8'),'右侧栏文件不齐全');
  assert.ok(await ev('document.querySelector("#panel .file-group:last-of-type").open'));
  await click('chatFiles'); await click('chatFiles');
  await until(()=>ev('document.querySelectorAll("#panel .panel-file").length===8'),'重新打开没有载入已有文件');
  assert.deepEqual(await ev('[...document.querySelectorAll("#panel .file-group:not([hidden])")].map(d=>[d.firstChild.textContent,d.open])'),[['文档与成果 · 1',true],['过程与其他文件 · 7',false]]);
  for(const theme of ['paper','obsidian','porcelain']){
    assert.ok(await ev(`(() => {
      const select=document.querySelector('#themeSelect');select.value='${theme}';select.dispatchEvent(new Event('change'));
      const card=document.querySelector('.file-card'), row=document.querySelector('.panel-file');
      const lum=color=>color.match(/[0-9.]+/g).slice(0,3).map(x=>x/255).map(x=>x<=0.04045?x/12.92:((x+0.055)/1.055)**2.4).reduce((n,x,i)=>n+x*[0.2126,0.7152,0.0722][i],0);
      const fg=lum(getComputedStyle(card.querySelector('.file-name')).color), bg=lum(getComputedStyle(card).backgroundColor);
      return document.documentElement.dataset.theme===select.value && card.offsetHeight>=40 && card.offsetHeight<=44 &&
        card.scrollWidth<=card.clientWidth+1 && row.scrollWidth<=row.clientWidth+1 && (Math.max(fg,bg)+.05)/(Math.min(fg,bg)+.05)>=4.5;
    })()`),'文件行布局或对比度异常 '+theme);
  }
  await btn('#panel .file-group:first-of-type .file-action','预览');
  await until(()=>ev('document.querySelector("#delivery").open && document.querySelector("#deliveryBody h1")?.textContent==="附件验收日报"'),'日报未打开 Markdown 预览');
  const filtered=await ev(`(() => {
    document.querySelector('#closeDelivery').click();
    const filter=document.querySelector('.file-filter');filter.value='ctx';filter.dispatchEvent(new Event('input'));
    const files=[...document.querySelectorAll('#panel .file-name')].map(n=>n.textContent);
    document.querySelector('#panel .file-action').click();
    return files;
  })()`);
  assert.deepEqual(filtered,['ctx.py']);
  await until(()=>ev('document.querySelector("#delivery").open && document.querySelector("#deliveryBody").textContent.includes("辅助脚本")'),'脚本无法预览');
  await click('closeDelivery'); await click('dismiss');
  await send('绘制附件样图');
  await until(()=>ev('document.querySelector("#thread .message:last-child .file-name")?.textContent==="样图.svg"'),'样图没有登记');
  await click('chatFiles');
  await btn('#panel .panel-file:first-child .file-action','预览');
  await until(()=>ev('document.querySelector("#imageViewer").open && document.querySelector("#fullImage").naturalWidth===16'),'图片未在图片查看器中预览');
  assert.deepEqual(await ev('[...document.querySelectorAll("#panel .file-group")].map(d=>[d.firstChild.textContent,d.open])'),[['文档与成果 · 2',true],['过程与其他文件 · 7',false]]);
  await ev.escape();
  await until(()=>ev('!document.querySelector("#imageViewer").open && !document.querySelector("aside").hidden'),'关闭图片时文件面板也被关闭');
  await click('dismiss');
  await verifyQuestions(ev,until,baseUrl);
  await click('primaryBot');
  await click('settings');
  await click('usagePage');
  for (const days of [7,1,30]) {
    await ev('document.querySelector(".usage-range [data-days=\''+days+'\']").click()');
    await until(()=>ev('document.querySelector("#usageReport")?.dataset.days==="'+days+'"'), '用量日期未切换');
    const summary=await invoke('usageSummary',{days});
    assert.ok(summary.inputTokens>0,'模型已上报输入用量');
    const firstValue=await ev('document.querySelector("#usageReport .provider-stats b").textContent');
    assert.equal(firstValue,summary.inputTokens.toLocaleString('zh-CN'));
    assert.ok(await ev('document.querySelector("#usageReport").innerText.includes("按模型") && document.querySelector(".usage-trend")!==null'));
  }
  for (const theme of ['paper','obsidian','porcelain']) {
    assert.ok(await ev(`(() => {
      const select=document.querySelector('#themeSelect');
      select.value=${JSON.stringify(theme)};select.dispatchEvent(new Event('change'));
      const panel=document.querySelector('#usageReport');
      return document.documentElement.dataset.theme===select.value &&
        panel.clientWidth>0 && panel.scrollWidth<=panel.clientWidth+1 &&
        [...panel.querySelectorAll('.provider-stats > div')].every(card=>card.offsetWidth>0);
    })()`),'用量页主题布局异常 '+theme);
  }
  await click('backupTab');
  await until(()=>ev('!!document.querySelector("#exportBackup")'), '数据备份入口未载入');
  assert.equal(await ev('document.querySelector(".backup-path").textContent'),root);
  assert.equal(await ev('document.querySelector("#backupCredentials").checked'),false);
  assert.equal(await ev('document.querySelector("#backupCredentials").disabled'),false);
  await click('backupCredentials');
  assert.equal(await ev('document.querySelector("#backupCredentials").checked'),true);
  await click('exportBackup');
  assert.ok(await ev('document.querySelector("#modal").open && document.querySelector("#fields").textContent.includes("明文 API 密钥")'));
  await click('closeDialog');
  assert.equal(await ev('document.querySelector(".backup-result").textContent'),'');
  assert.ok(await ev('document.querySelector(".backup-settings").textContent.includes("从托盘退出 KBot")'));
  await click('usageTab');
  await click('backupTab');
  await until(()=>ev('document.querySelector("#backupCredentials")?.checked===false'),'备份密钥选项应按次明确选择');
  const desktop = child;
  await click('quitApp');
  await until(() => desktop.exitCode === 0, '从软件设置退出后桌面仍在运行');
  console.log(
    JSON.stringify({
      desktop: true,
      swapRecipients,
      root,
      minutes,
      release,
      interactiveLocalRequests: count,
      groupReviewer: groupState.messages.at(-1).author,
      reviewReads,
      reviewImages,
      skillReads,
      openedDelivery: release,
      paidRequests: 0,
      coldRestart: true,
      settingsQuit: true,
      backgroundDutyChecks: dutyChecks,
      ignoredSuppressed: true,
      pauseStoppedReads: true,
    })
  );
}
try {
  const archive = process.argv.includes('--archive') && await import('./desktop-archive.mjs');
  const archiveFixture = archive && await archive.seed(root);
  const savedGrants = process.argv.includes('--saved-grants') && await import('./desktop-saved-grants.mjs');
  const grantFixture = savedGrants && await savedGrants.seed(root);
  const ev = await open();
  if(liveTeam) {
    if (process.env.KBOT_LIVE_CASE) {
      const {verifyLiveCase}=await import('./live-revision.mjs');
      await verifyLiveCase(ev,root,process.env.KBOT_LIVE_CASE,async()=>{await close(); return open();});
    } else {
      const {verifyTeam}=await import('./live-team.mjs');
      await verifyTeam(ev,root);
    }
  } else if (process.env.KBOT_MANAGED_LIVE === '1') {
    const { verifyManagedDesktop } = await import('./managed-live.mjs');
    await verifyManagedDesktop(ev,root);
  } else if (process.argv.includes('--questions')) await verifyQuestions(ev,until,baseUrl);
  else if (process.argv.includes('--debate')) await debate.verify(ev,until,baseUrl);
  else if (process.argv.includes('--group-waves')) await verifyGroupWaves(ev);
  else if (process.argv.includes('--layout')) await verifyLayout(ev,until,baseUrl);
  else if (process.argv.includes('--duty-rules')) {
    const {verify}=await import('./desktop-duty-rules.mjs');
    await verify(ev,until,{baseUrl,notes,restart:async()=>{await close();return open();}});
  }
  else if (process.argv.includes('--clipboard')) await verifyClipboard(ev);
  else if (savedGrants) await savedGrants.verify(ev,until,grantFixture);
  else if (archive) await archive.verify(ev,until,archiveFixture);
  else if (chatExport) await chatExport.verify(ev,until,root);
  else if (process.argv.includes('--retry-turn')) {
    const {verify}=await import('./desktop-retry-turn.mjs');
    await verify(ev,until,baseUrl,()=>finishRichReply.resolve());
  }
  else if (process.argv.includes('--chat-state')) {
    const {verify}=await import('./desktop-chat-state.mjs');
    await verify(ev,until,{baseUrl,notes,restart:async()=>{
      await until(()=>child.exitCode===0,'KBot did not quit');
      await close();return open();
    }});
  }
  else if (process.argv.includes('--sidebar')) {
    const {verify}=await import('./desktop-sidebar.mjs');
    await verify(ev,until,async()=>{await close();return open();});
  }
  else if (process.argv.includes('--room-mentions')) await verifyRoomMentions(ev);
  else if (process.argv.includes('--room-owner')) await verifyRoomOwner(ev);
  else if (process.argv.includes('--handoffs')) await handoffs.verify(ev,until,baseUrl);
  else {
    await verifyClipboard(ev);
    await ev('document.querySelector("#input").replaceChildren()');
    await verifyOffline(ev);
    // The duty editor verifies first-run and cold-restart behavior in its own profile.
    await promisify(execFile)(process.execPath,[fileURLToPath(import.meta.url),'--duty-rules',...(packagedExe?[packagedExe]:[])]);
  }
} catch (e) {
  console.error(logs);
  throw e;
} finally {
  await close();
  server.closeAllConnections();
  if (server.listening) server.close();
  if(fixtureUser) await rm(fixtureUser,{recursive:true,force:true,maxRetries:5,retryDelay:200}).catch(()=>{});
}
