import assert from 'node:assert/strict';
import {join} from 'node:path';
import {readFile,writeFile} from 'node:fs/promises';

// Only the provider is scripted. The installed Host still reads the materials,
// persists the assignment, assembles the synthesis input and delivers the file.
const examples = [
  {name:'码头验收', owner:'KBot', worker:'验收专员', material:'交货单登记 21 台，等待签收单。', question:'请补一份签收单。', evidence:'签收 18 台，另外 3 台尚无签字。'},
  {name:'苗圃排期', owner:'排期协调员', worker:'园务专员', material:'计划周五开放东区，等待现场意见。', question:'请补一份现场记录。', evidence:'东区已就绪，西区仍须等霜冻解除。'},
];

export function handoffFixture(root) {
  let item, group, owner, worker;
  const path = name => join(root,item.name+name);
  const report = () => '# '+item.name+'\n'+(item.material+'\n').repeat(28)+'\n保留意见：'+item.evidence;
  function reply(body,history,tool) {
    if (!item) return;
    const last=history.at(-1), user=String(history.findLast(m=>m.role==='user')?.content);
    const lastTool=history.at(-2)?.tool_calls?.[0]?.function?.name;
    const result=String(last.content);
    if (history.some(m=>m.role==='system' && JSON.stringify(m.content).includes('为当前群'))) {
      return {content:JSON.stringify({members:[owner],discussion:true})};
    }
    if (user.includes('请按原委托汇总')) {
      if (item===examples[1] && last.role!=='tool' && body.tools?.some(t=>t.function.name==='read') && user.includes(item.name+'.md'))
        return tool('read',{path:path('.md')});
      return {content:(last.role==='tool'?result:user).includes(item.evidence) ? '最终交付，保留意见：'+item.evidence : '汇总缺少末尾异议'};
    }
    if (body.model==='handoff-worker') {
      if (last.role==='tool' && lastTool==='request_assignment_input') return {content:item.question};
      if (last.role==='tool' && lastTool==='read') {
        if (result.includes(item.evidence)) return tool('write',{path:path('.md'),content:report()});
        if (result.includes(item.material)) return tool('request_assignment_input',{question:item.question});
        return {content:'未读到预期材料'};
      }
      if (last.role==='tool' && lastTool==='write') return {content:item===examples[1]?'核对完成，详见交付报告。':report()};
      const attached=user.match(/只读随单文件：(\[[^\n]+\])/);
      return tool('read',{path:attached?JSON.parse(attached[1])[0]:path('-材料.txt')});
    }
    if (last.role==='tool') {
      if (lastTool==='inspect_work') {
        const entries=JSON.parse(result);
        return entries.length ? tool('read',{path:entries[0].path}) : {content:'本群当前没有这份交付'};
      }
      if (lastTool==='read') return {content:result.includes(item.evidence)?'群内核实：'+item.evidence:'未核实'};
      if (lastTool==='group_post') return {content:'已转交群聊'};
      return {content:'已办理'};
    }
    if (user.includes('查看本群交付')) return tool('inspect_work',{scope:'deliverables',query:item.name});
    if (user.includes('转给项目群')) return tool('group_post',{group,text:item.name+'定稿',file:path('.md')});
    if (user.includes('这份是补件')) return tool('resume_assignment',{material:'核对这份新增明细',files:[path('-补件.txt')]});
    if (user.includes('请专员核实')) return tool('manage_task',{action:'assign',botId:worker,goal:item.name+'核对后给我结论，保留异议',material:user,summarize:true});
    throw Error('未识别的桌面验证输入 '+user.slice(0,120));
  }
  async function verify(ev,until,baseUrl) {
    const call=(op,arg)=>ev('window.kbot.call('+JSON.stringify(op)+','+JSON.stringify(arg)+')');
    const chat=async id=>{
      const button=id==='kbot'?'primaryBot':'chat-'+id;
      await until(()=>ev('!!document.getElementById('+JSON.stringify(button)+')'),'侧栏缺少会话');
      await ev('document.getElementById('+JSON.stringify(button)+').click()');
      await until(()=>ev('document.querySelector("#speaker").dataset.chat === '+JSON.stringify(id)),'没有切换到目标会话');
    };
    const send=async (text,file)=>{
      await until(()=>ev('!document.querySelector("#delta")'),'上一轮尚未结束');
      await ev('document.querySelector("#input").focus()');
      await ev.typeText(text);
      if(file) {
        await ev.dropFiles([file]);
        await until(()=>ev('document.querySelector("#input .ref-file")?.dataset.reference==='+JSON.stringify(file)),'补件没有进入输入框');
      }
      await until(()=>ev('!document.querySelector("#send").disabled'),'消息尚未就绪');
      await ev('document.querySelector("#send").click()');
    };
    const waitText=async(id,actor,text)=>until(async()=>{
      const snap=await call('snapshot',id);
      return snap.messages.some(m=>m.author===actor && m.body.includes(text));
    },'未见预期答复 '+text);
    const connections={};
    for(const model of ['handoff-owner','handoff-worker']) connections[model]=await call('saveConnection',{name:model,protocol:'openai',baseUrl,model,apiKey:'local-fixture'});
    const setup=(name,model,id)=>call('saveBot',{id,name,mode:'full-access',connection:connections[model],model});
    for(const sample of examples) {
      item=sample;
      owner=await setup(item.owner,'handoff-owner',item.owner==='KBot'?'kbot':undefined);
      worker=await setup(item.worker,'handoff-worker');
      group=await call('createGroup',{title:item.name+'项目群',members:[owner,worker]});
      await writeFile(path('-材料.txt'),item.material);
      await writeFile(path('-补件.txt'),item.evidence);
      await chat(owner);
      await send('请专员核实，草稿只在私聊。收齐后由你汇总。材料 '+path('-材料.txt'));
      await waitText(owner,owner,item.question);
      const waiting=(await call('snapshot',owner)).replyLinks.filter(l=>l.kind==='assignment_input');
      assert.equal(waiting.length,1);
      await send('这份是补件，请继续。',path('-补件.txt'));
      await waitText(owner,owner,'最终交付，保留意见：'+item.evidence);
      const completed=await call('snapshot',owner);
      assert.deepEqual(completed.replyLinks.filter(l=>l.kind==='assignment').map(l=>l.ref),[waiting[0].ref]);
      assert.equal(completed.messages.filter(m=>m.author==='user').length,2);
      if(item===examples[1]) {
        const summarySeq=completed.messages.findLast(m=>m.author===owner && m.body.includes(item.evidence)).seq;
        const activity=JSON.parse(completed.replyLinks.find(l=>l.seq===summarySeq&&l.kind==='activity').ref);
        assert.ok(activity.some(step=>step.tool==='read_file' && step.status==='已完成'),'汇总未实际读取交付附件');
      }
      await until(()=>ev('document.querySelector("#thread").innerText.includes('+JSON.stringify('最终交付，保留意见：'+item.evidence)+')'),'私聊未显示最终汇总');
      await ev.capture(item.name+'-原私聊');
      assert.equal(await readFile(path('.md'),'utf8'),report());
      await chat(group);
      await send('查看本群交付：'+item.name);
      await waitText(group,owner,'本群当前没有这份交付');
      await chat(owner);
      await send('请把定稿转给项目群');
      await waitText(owner,owner,'已转交群聊');
      await chat(group);
      await until(()=>ev('!!document.querySelector("#thread .file")'),'群没有可打开的附件');
      await ev('document.querySelector("#thread .file").click()');
      await until(()=>ev('document.querySelector("#delivery").open && document.querySelector("#deliveryBody").textContent.includes('+JSON.stringify(item.evidence)+')'),'群内实际文件缺少保留意见');
      await ev.capture(item.name+'-共享版本','#delivery');
      await ev('document.querySelector("#closeDelivery").click()');
      await send('查看本群交付：'+item.name);
      await waitText(group,owner,'群内核实：'+item.evidence);
      console.log(JSON.stringify({desktop:true,case:item.name,owner:item.owner,worker:item.worker,opened:path('.md'),reservation:item.evidence}));
    }
  }
  return {reply,verify};
}
