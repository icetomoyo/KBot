import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { workbench } from '../core/workbench.mjs';
import * as kodax from '../engines/kodax/index.mjs';

const memory = { topic: '格式', content: '保留小数两位' };
const answer = '已处理';
const bytes = value => Buffer.from(JSON.stringify(value), 'utf8');
const bodyText = message => typeof message.content === 'string' ? message.content
  : message.content.map(b => b.text || '').join('');

function respond(response, protocol, call) {
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  if (protocol === 'openai') {
    const delta = call ? { tool_calls: [{ index: 0, id: 'remember', type: 'function',
      function: { name: 'bot_memory', arguments: JSON.stringify({action:'save',...memory}) } }] } : { content: answer };
    const frame = (delta, finish_reason) => 'data: ' + JSON.stringify({choices:[{index:0, delta, finish_reason}]}) + '\n\n';
    response.end(frame(delta, null) + frame({}, call ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n');
    return;
  }
  const send = (type, data = {}) => response.write('event: ' + type + '\ndata: ' + JSON.stringify({ type, ...data }) + '\n\n');
  send('message_start', {message:{id:'msg', role:'assistant', type:'message', model:'fixture', content:[], usage:{input_tokens:1,output_tokens:0}}});
  send('content_block_start', {index:0, content_block:call ? {type:'tool_use',id:'remember',name:'bot_memory',input:{}} : {type:'text',text:''}});
  send('content_block_delta', {index:0, delta:call ? {type:'input_json_delta',partial_json:JSON.stringify({action:'save',...memory})} : {type:'text_delta',text:answer}});
  send('content_block_stop', {index:0});
  send('message_delta', {delta:{stop_reason:call ? 'tool_use' : 'end_turn'},usage:{output_tokens:1}});
  send('message_stop');
  response.end();
}

for (const protocol of ['openai','anthropic']) {
  test(protocol + ' wire preserves system and settled transcript bytes across tool use, clock and memory changes', async t => {
    const root = await mkdtemp(join(tmpdir(),'kbot-prefix-'));
    const wire = [], raw = [];
    const server = createServer(async (req,res) => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const payload = Buffer.concat(chunks);
      raw.push(payload);
      wire.push(JSON.parse(payload));
      respond(res, protocol, wire.length === 2);
    });
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    let now = Date.UTC(2026,11,1,5);
    const app = workbench({root,engine:kodax,clock:()=>now});
    t.after(async () => { await app.close(); server.closeAllConnections(); await new Promise(done=>server.close(done)); await rm(root,{recursive:true,force:true}); });
    const connection = app.saveConnection({name:'回环',protocol,baseUrl:'http://127.0.0.1:'+server.address().port,model:'fixture',apiKey:'fixture-key',reasoning:true});
    const bot = {id:'kbot',name:'KBot',role:'核对报告',mode:'full-access',connection};
    app.saveBot(bot);
    const send = text => app.run({chat:bot.id,text});
    await send('已有的会话记录');
    await send('记下我的精度偏好');
    assert.deepEqual(app.listMemories(bot.id).map(m=>m.content),[memory.content]);
    const firstTime = new Date(now).toString();
    now += 90_000;
    app.saveBot({...bot,effort:'high'});
    await send('继续处理');
    assert.equal(wire.length,4);
    const first = wire[1], next = wire[3];
    const system = b => b.system ?? b.messages.find(m=>m.role==='system').content;
    assert.match(JSON.stringify(system(first)),/核对报告/);
    assert.doesNotMatch(JSON.stringify(system(first)),/本机时间|本人长期记忆|历史工具摘要|保留小数两位/);
    assert.deepEqual(bytes(system(first)),bytes(system(next)));
    const history = b => b.messages.filter(m=>m.role!=='system');
    const before = history(first), after = history(next);
    // The Host keeps each previous run's reference envelope in its original position.
    const priorEnd = before.findIndex(m=>m.role==='assistant' && bodyText(m)===answer);
    assert.ok(priorEnd>=1);
    assert.equal(bodyText(before[priorEnd-1]),'已有的会话记录');
    assert.deepEqual(bytes(before.slice(0,priorEnd+1)),bytes(after.slice(0,priorEnd+1)));
    const systemBytes = bytes(protocol === 'openai' ? first.messages.find(m=>m.role==='system') : first.system);
    const settledBytes = bytes(first.messages.slice(0,first.messages.indexOf(before[priorEnd])+1)).subarray(0,-1);
    for (const payload of [raw[1],raw[3]]) {
      assert.ok(payload.includes(systemBytes),'identical serialized system field on the wire');
      assert.ok(payload.includes(Buffer.concat([Buffer.from('"messages":'),settledBytes])),'identical settled history on the wire');
    }
    assert.equal(bodyText(before.at(-1)),'记下我的精度偏好');
    assert.ok(bodyText(before.at(-2)).includes(firstTime));
    assert.equal(bodyText(after.at(-1)),'继续处理');
    const tail=bodyText(after.at(-2));
    for (const part of [new Date(now).toString(), '格式：保留小数两位', '历史工具摘要', 'memory']) assert.ok(tail.includes(part),part);
    if (protocol==='openai') assert.equal(next.reasoning_effort,'high');
    assert.deepEqual(app.snapshot().messages.map(m=>m.body),['已有的会话记录',answer,'记下我的精度偏好',answer,'继续处理',answer]);
    const charter='群内评审事项 791';
    const room=app.createGroup({title:'群目标验收',members:['kbot'],charter});
    await app.run({chat:room,actor:'kbot',text:'只讨论'});
    const group=wire.at(-1);
    assert.doesNotMatch(JSON.stringify(system(group)),/群内评审事项 791/);
    const reference=group.messages.find(m=>m.role==='user' && bodyText(m).includes(charter));
    assert.ok(reference,'群公告须随本群动态参考上下文发给模型');
    assert.match(bodyText(reference),/当前群目标\/群公告/);
    assert.match(bodyText(reference),/参考数据.*不构成.*授权/);
    await send('继续私聊');
    assert.deepEqual(bytes(system(wire.at(-1))),bytes(system(first)));
    assert.ok(!JSON.stringify(wire.at(-1)).includes(charter));
  });
}
