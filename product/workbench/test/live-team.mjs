import assert from 'node:assert/strict';
import {writeFile,readFile,realpath} from 'node:fs/promises';
import {join,relative,isAbsolute} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

export async function verifyTeam(ev,root) {
  console.log('本次真实桌面档案 '+root);
  process.env.KBOT_UI_CAPTURE_DIR=root;
  const doc=(name,text)=>writeFile(join(root,name),text,'utf8');
  const manifest='筹展清册.txt', supplement='运输复尺.txt', update='周四现场通告.txt';
  await doc(manifest,'河汀流动展｜筹展清册 HT-A38。周四上午进场，7 台沿线展柜、3 台环景展柜。场馆原图东入口净宽 103 cm。进场需满足柜体运输宽度另加 6 cm 的通行余量。运输状态下的实测柜宽由物流单独提供，本表没有该数据。若改约，备用周五货梯时段须另行预订。');
  const call=(op,arg)=>ev('window.kbot.call('+JSON.stringify(op)+','+JSON.stringify(arg)+')');
  const snap=id=>call('snapshot',id);
  const wait=async(fn,label,ms=180000)=>{
    const end=Date.now()+ms;
    while(Date.now()<end){const value=await fn();if(value)return value;await delay(350);}
    throw Error('桌面等待超时：'+label);
  };
  const send=async(text,file)=>{
    await wait(()=>ev('!document.querySelector("#delta")'),'上一轮结束');
    await ev('document.querySelector("#input").focus()');
    await ev.typeText(text);
    if(file){await ev.dropFiles([join(root,file)]);await wait(()=>ev('!!document.querySelector("#input .ref-file")'),'已插入附件');}
    await wait(()=>ev('!document.querySelector("#send").disabled'),'输入框就绪');
    await ev('document.querySelector("#send").click()');
  };
  const prior=await snap('kbot'), existing=prior.bots.find(b=>b.name==='现场专员');
  const connection=existing?.connection || await call('saveConnection',{builtin:'deepseek',model:'deepseek-flash',useEnvironment:true});
  const owner=await call('saveBot',{id:'kbot',name:'展务协调',role:'负责展务排期和原委托交付。关心展期承诺及关键时段的可用性。简洁表达自己的判断，遇到新依据及时核对。',connection,model:'deepseek-flash',mode:'full-access'});
  const worker=existing?.id || await call('saveBot',{name:'现场专员',role:'负责场地、运输实测与进场复核。重点考虑现场可行性和不可退订金。独立判断，明确证据的有效时间。',connection,model:'deepseek-flash',mode:'full-access'});
  const group=prior.chats.find(c=>c.title==='河汀布展群')?.id || await call('createGroup',{title:'河汀布展群',members:[owner,worker]});
  const into=async(id)=>{
    const button=JSON.stringify(id==='kbot'?'primaryBot':'chat-'+id);
    await wait(()=>ev('!!document.getElementById('+button+')'),'侧栏出现');
    await ev('document.getElementById('+button+').click()');
    await wait(()=>ev('document.querySelector("#speaker").dataset.chat === '+JSON.stringify(id)),'打开会话');
  };
  const finish=async(id,start,label)=>{
    await wait(async()=>{const s=await snap(id);return s.messages.length>start+1&&!s.busyChats.includes(id);},label);
  };
  const narrative=[];
  let outcome='进行中';
  async function preserve(){
    const sections=[...narrative,'','## 状态','',outcome];
    for(const [id,name] of [[owner,'原私聊'],[worker,'专员私聊'],[group,'原群']]){
      const s=await snap(id);sections.push('','## '+name);
      for(const m of s.messages){const author=s.bots.find(b=>b.id===m.author)?.name || ({user:'用户',system:'工作台'}[m.author]) || m.author;
        sections.push('','### '+author,'',m.body);}
    }
    await doc('真实桌面记录.md',sections.join('\n'));
  }
  try {
    await into(owner);
    if(!prior.messages.length) await send('请把河汀布展的进场核算交给现场专员独立办理。先把这份清册给他；缺哪份材料请他通过你回来问我，先别猜。补齐后请他把计算和未决事项写成一份简短的 Markdown 报告。最后由你在这里汇总，暂时只给我看。只用本次材料。',manifest);
    const question=await wait(async()=>{
      const s=await snap(owner), link=s.replyLinks.find(l=>l.kind==='assignment_input');
      if(link) return link;
      if(!s.busyChats.length && s.delegations.some(d=>d.helper===worker) && s.messages.some(m=>m.author===owner && /请.*提供|补充|补件/.test(m.body)))return {sync:true};
    },'原接单人提出具体缺件');
    console.log(question.sync ? '原接单人经同步咨询回问缺件' : '原单待补件 '+question.ref);
    await doc(supplement,'河汀流动展｜物流复尺 HT-B51。沿线柜含保护套宽 74 cm，环景柜含保护套宽 93 cm，两类均不允许拆保护套进场。数量与筹展清册一致。');
    if(!prior.messages.some(m=>m.author==='user'&&m.body.includes('物流的实测单到了'))) await send('物流的实测单到了，见附件。请让刚才的专员接着按清册和复尺核算，给我当前图纸条件下的结论，未实地确认的保留。请把简短报告存为 Markdown 文件，由你在私聊把意见和文件给我。',supplement);
    await wait(async()=>{
      const s=await snap(owner);
      if(question.sync && !s.busyChats.length && s.files.some(f=>f.path.endsWith('.md')) && s.messages.at(-1)?.author===owner) return true;
      const closed=s.replyLinks.find(l=>l.kind==='assignment'&&l.ref===question.ref);
      if(!closed)return;
      return !s.busyChats.length && s.messages.some(m=>m.seq>closed.seq && m.author===owner);
    },'原单回报和接单人汇总');
    const state=await snap(owner);
    const receipt=state.replyLinks.find(l=>l.kind==='assignment'&&l.ref===question.ref);
    const file=state.replyLinks.find(l=>(question.sync||l.seq===receipt?.seq)&&l.kind==='files'&&l.ref.endsWith('.md'));
    assert.ok(file,'专员没有随原单交付 Markdown 文件');
    const local=relative(await realpath(root),await realpath(file.ref));assert.ok(local&&!local.startsWith('..')&&!isAbsolute(local));
    const original=await readFile(file.ref,'utf8'); await doc('实际交付.md',original);
    narrative.push('# 河汀布展真实模型桌面验收','',question.sync?'初次补件经同步咨询返回。':'原单 ID：'+question.ref,'','原交付文件：'+local);
    const share='现在请把现场专员刚交付的这份报告作为文件转给「河汀布展群」，让大家看到这一个版本。';
    if(!state.messages.some(m=>m.author==='user'&&m.body===share)){
      assert.equal((await snap(group)).files.length,0);
      await ev.capture('01-原私聊汇总');
      await send(share);
    }
    await wait(async()=>(await snap(group)).files.length>0,'显式转发文件');
    await into(group);await wait(()=>ev('!!document.querySelector("#thread .file")'),'群附件可打开');
    await ev('document.querySelector("#thread .file").click()');
    await wait(()=>ev('document.querySelector("#delivery").open'),'打开群文件');
    const forwarded=(await snap(group)).files[0].path;
    assert.equal(await readFile(forwarded,'utf8'),original);
    await ev.capture('02-群内报告','#delivery');await ev('document.querySelector("#closeDelivery").click()');
    const before=(await snap(group)).messages;
    const prompt='展务协调和现场专员，请在群里来回讨论两轮。先由展务协调依据刚转的报告提出进场和备用时段的建议；再请现场专员查我随消息附的今早现场通告，用具体数据质询。然后请两位各回应对方一次。最后归纳已经同意的事项、仍有的不同意见，以及哪些事实还没有确认。不要为了一致省略分歧，也不用替我下单。';
    const sent=before.findIndex(m=>m.author==='user'&&m.body.startsWith(prompt));
    const start=sent<0?before.length:sent;
    await doc(update,'场馆现场通告 HT-C79（周四 07:10，晚于筹展原图）：东入口防护栏已安装，现场重新量得有效净宽 90 cm，周四全天保持。通行余量规定不变。周五货梯仍待物业签批，今天 10:00 前可以付不可退订金暂留时段；本通知不承诺批准时间。');
    if(sent<0) await send(prompt,update);
    await finish(group,start,'两位在原群完成讨论');
    const s=await snap(group);
    const replies=s.messages.slice(start).filter(m=>m.author===owner||m.author===worker);
    const turns=s.replyLinks.filter(l=>l.kind==='progress'&&replies.some(m=>m.seq===l.seq)).map(l=>JSON.parse(l.ref).route);
    narrative.push('','实际发言轮次：'+JSON.stringify(turns.map(r=>[r?.speaker,r?.round])));
    await ev.capture('03-原群讨论');
    assert.deepEqual(replies.map(m=>m.author),[owner,worker,owner,worker]);
    outcome='桌面流程完整；发言内容见下文。';
    console.log(outcome);
  }catch(e){outcome=e.message;throw e;}
  finally {await preserve();}
}
