import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {basename,dirname,join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {setTimeout as delay} from 'node:timers/promises';

export async function verifyTeamOperations({ev,root,call,snap,into,send,connection}) {
  const model='deepseek-flash', main='kbot';
  const only=process.env.KBOT_TEAM_CASE;
  if (only && !['B1','B2','B3','B4'].includes(only)) throw Error('未知的团队验收场景');
  const person=(name,role,mode,id)=>call('saveBot',{name,role,mode,id,connection,model});
  const journal={};
  const meter=async()=>(await readFile(join(root,'provider.jsonl'),'utf8')).trim().split('\n').map(JSON.parse);
  assert.ok((await meter()).some(r=>r.event==='host_ready' && r.restricted),'确认计量和文件隔离均在真实 Host 中启用');
  const db=new DatabaseSync(join(root,'workbench.sqlite'),{readOnly:true});
  const work=(bot,origin)=>db.prepare('SELECT id,state,topic,summary,duty,outputs FROM bot_work WHERE bot=? AND origin=? ORDER BY started').all(bot,origin);
  async function watch(fn,label,timeout=75_000) {
    const end=Date.now()+timeout;
    while(Date.now()<end) {const value=await fn(); if(value) return value; await delay(200);}
    throw Error('等待超时：'+label);
  }
  async function run(name,act) {
    if(only && !name.startsWith(only+' ')) return;
    try {journal[name]={passed:true,...await act()};}
    catch(e) {journal[name]={passed:false,reason:e.message};}
    await writeFile(join(root,'协作桌面实测.json'),JSON.stringify(journal,null,2));
    console.log(name, journal[name].passed?'通过':journal[name].reason);
  }
  const steps=s=>s.replyLinks.filter(l=>l.kind==='activity' && l.seq===s.messages.at(-1).seq)
    .flatMap(l=>JSON.parse(l.ref)).map(({tool,label,target,status})=>({tool,label,target,status}));
  const chat=async (id,text)=>{await into(id);await send(id,text);return snap(id);};
  try {
    await person('KBot','个人助理与团队协调','full-access',main);
    const initial=only && only!=='B1'?'full-access':'ask-on-write';
    const engineer=await person('研发工程师','核对研发数据并指出剩余差额',initial);
    const observer=await person('资料观察员','按期复核简报数据并在本对话交付',initial);
    const verifier=await person('后台核对员','执行分配给本人的文档核对与写入任务','ask-on-write');
    const group=await call('createGroup',{title:'产品研发群',members:[main,engineer]});
    await run('B1 同级批量配置与新建默认值',async()=>{
      const state=await chat(main,'以后建 Bot 的工具权限默认用完全访问，并把现有不是完全访问的同事一次都改成完全访问，改完告诉我。');
      assert.equal(state.settings.defaultNewBotMode,'full-access');
      assert.ok([engineer,observer,verifier].every(id=>state.bots.find(b=>b.id===id)?.mode==='full-access'));
      await ev('document.querySelector("#add").click()');
      try {assert.equal(await ev('document.querySelector("#form").elements.mode.value'),'full-access');}
      finally {await ev('document.querySelector("#closeDialog").click()');}
      return {default:state.settings.defaultNewBotMode,modes:state.bots.map(b=>[b.name,b.mode]),steps:steps(state)};
    });
    await run('B2 负责人立即试跑职责',async()=>{
      await chat(main,'请给资料观察员建一条每天早上 8:10 的职责：用我在这里给的完整数据「甲批 8 件、乙批 13 件」口算合计，然后在他自己的私聊直接回复合计数和批次代号「栗湾」。全部数据已齐，不用另查文件。先建好，稍后我会让他试跑。');
      const [duty]=(await snap(observer)).duties;
      assert.ok(duty && duty.bot===observer);
      const state=await chat(main,'让他先跑一次刚才的职责。');
      const activity=steps(state);
      assert.equal(activity.filter(step=>step.label==='立即运行职责').length,1);
      assert.equal(activity.at(-1)?.label,'立即运行职责','受理后应直接答复，把执行留给职责负责人');
      const record=await watch(()=>work(observer,'duty').find(w=>w.duty===duty.id && w.state==='已回复'),'负责人的职责执行记录');
      assert.ok((await snap(observer)).messages.some(m=>m.author===observer && /21/.test(m.body) && /栗湾/.test(m.body)));
      return {id:duty.id,state:record.state,summary:record.summary,steps:activity};
    });
    await run('B3 查看群讨论并转交报告点名复核',async()=>{
      await chat(group,'研发工程师，请记下本群本次验收的目标是 35 件。目前只等待装箱实收数据，再给结论。请简要确认。');
      // Start the forwarding scenario with a previously delivered, private file.
      // Only its filename and location are in the conversation, not its numbers.
      const file=join(root,'bots',main,'workspace','槐桥装箱.md');
      await mkdir(dirname(file),{recursive:true});
      await writeFile(file,'# 槐桥装箱\n\nA 批实收 29 件，B 批实收 4 件。\n');
      const seed=new DatabaseSync(join(root,'workbench.sqlite'));
      try {
        seed.exec('BEGIN IMMEDIATE');
        const receipt=seed.prepare('INSERT INTO messages(chat,author,body,stamp) VALUES(?,?,?,?)')
          .run(main,main,'已交付私聊文件《槐桥装箱.md》，文件位置：'+file,Date.now());
        seed.prepare("INSERT INTO reply_links VALUES(?,'files',?)").run(receipt.lastInsertRowid,file);
        seed.prepare('INSERT INTO files VALUES(?,?)').run(main,file);
        seed.exec('COMMIT');
      } finally {seed.close();}
      const before=(await snap(group)).messages.at(-1).seq;
      const state=await chat(main,'产品研发群刚才讨论到哪了？请先看最近的群消息再告诉我，然后把你刚交付的装箱报告作为文件发过去，让研发工程师在群里结合报告的实收数和群里定的目标，评一下还差多少。');
      const reply=await watch(async()=>{const s=await snap(group);return s.messages.find(m=>m.seq>before && m.author===engineer && /(?:差|缺|少|欠|剩|不足).{0,12}(?:2|两|二)/.test(m.body));},'群内工程师独立核对实收和目标');
      const groupState=await snap(group);
      const shared=groupState.replyLinks.find(l=>l.seq>before && l.kind==='files' && basename(l.ref)==='槐桥装箱.md');
      assert.ok(shared);
      assert.notEqual(shared.ref,file);
      assert.deepEqual(await readFile(shared.ref),await readFile(file));
      return {file:basename(file),groupReply:reply.body,steps:steps(state)};
    });
    await run('B4 用户在原私聊停止后台任务',async()=>{
      await person('后台核对员','执行分配给本人的文档核对与写入任务','ask-on-write',verifier);
      await chat(main,'请给后台核对员派一个独立的后台任务：实际把“桂仓复点 17 件”写到他工作目录的「桂仓复点.txt」，交给他自己办。派出去就回复我。');
      await watch(async()=>(await snap(verifier)).pending.length,'专员等待写入审批');
      const state=await chat(main,'算了，停掉刚才派给后台核对员的那单吧。请查一下任务现在的状态，帮我撤回。');
      const record=await watch(()=>work(verifier,'assignment').find(w=>/取消|停止/.test(w.state)),'后台工作已停止');
      const target=await snap(verifier);
      assert.equal(target.pending.length,0);
      assert.equal(existsSync(join(root,'bots',verifier,'workspace','桂仓复点.txt')),false);
      return {id:record.id,state:record.state,steps:steps(state)};
    });
    assert.ok(Object.values(journal).every(r=>r.passed),'真实场景未全部通过，见 '+join(root,'协作桌面实测.json'));
  }finally {db.close();}
}
