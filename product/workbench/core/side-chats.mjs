import {mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {workspacePathGuard,readablePathGuard} from './path-policy.mjs';

export function sideChats({s,root,host,bot,engineFor,connection,privatePaths,work,auth,event,active,usage}) {
  const opened=new Map(), runs=new Map();
  s.db.exec('CREATE TABLE IF NOT EXISTS side_messages(id INTEGER PRIMARY KEY,chat TEXT NOT NULL,session TEXT NOT NULL,role TEXT NOT NULL,text TEXT NOT NULL)');
  function check(chat) {
    const owner=bot(chat), binding=s.sessionBinding(chat,chat);
    if(!owner || owner.engine!=='kodax' || !host || !binding) throw Error('旁聊仅支持 KodaX 私聊');
    return {owner,binding};
  }
  async function open(chat) {
    const {owner,binding}=check(chat);
    let parent=binding.get();
    if(!parent) {
      if(active.has(chat)) throw Error('请等待主线会话就绪');
      const workspace=join(root,'bots',chat,'workspace');
      mkdirSync(workspace,{recursive:true});
      const {session}=await host.command('session.create',{projectRoot:workspace,title:owner.name,policy:{tools:[]}});
      if(!binding.get() && !active.has(chat)) binding.save(session.id);
      else await host.command('session.delete',{sessionId:session.id});
      parent=binding.get();
      if(!parent) throw Error('主线正在启动，请稍后重试');
    }
    const {session}=await host.openSideChat({sessionId:parent});
    opened.set(chat,{parent,id:session.id});
    const run=runs.get(session.id);
    return {id:session.id,messages:s.all('SELECT role,text FROM side_messages WHERE session=? ORDER BY id',session.id),
      running:!!run,partial:run?.partial || '',approval:run?.approval?.label};
  }
  function side({chat,id}) {
    const {owner,binding}=check(chat);
    const entry=opened.get(chat);
    if(entry?.id!==id || entry.parent!==binding.get()) throw Error('旁聊已切换，请重新打开');
    return owner;
  }
  function stop(v) {side(v);runs.get(v.id)?.controller.abort();}
  function decide(v) {side(v);runs.get(v.id)?.approval?.settle(v.allow===true);}
  async function send(v) {
    const owner=side(v),{chat,id,text}=v;
    if(typeof text!=='string' || !text.trim() || runs.has(id)) throw Error('请输入内容并等待上一轮结束');
    const current=connection(owner),engine=engineFor(owner),controller=new AbortController();
    const run={chat,controller,partial:'',done:Promise.withResolvers()},notify=()=>event({type:'side_activity',chat,id,partial:run.partial,approval:run.approval?.label});
    runs.set(id,run);
    const store=(role,text)=>s.run('INSERT INTO side_messages(chat,session,role,text) VALUES(?,?,?,?)',chat,id,role,auth.redact(text));
    const workspace=join(root,'bots',chat,'workspace'), guard=workspacePathGuard(workspace,privatePaths),readable=readablePathGuard(workspace,privatePaths);
    const scope=auth.scope();
    const stream=scope.stream(chunk=>{run.partial+=chunk;notify();});
    try {
      if ((await host.openSideChat({sessionId:opened.get(chat).parent})).session.id!==id) throw Error('主线分支已改变，请重新打开旁聊');
      store('user',text);
      const answer=await engine.runTurn({side:true,bot:owner,connection:current,workspace,workbenchRoot:root,
        sessionBinding:{get:()=>id,forget:()=>{throw Error('旁聊已失效，请重新打开');}},signal:controller.signal,
        tools:engine.nativeTools().filter(t=>['read','glob','grep'].includes(t.name)),
        assertHostPath:(input,write,recursive)=>{const path=guard(input,recursive);readable(path);work.assertAudience(path,{chat,chain:[chat]});return path;},
        redact:scope.redact,redactStream:scope.stream,messages:[{role:'user',content:text}],
        requestPermission:(item,signal)=>new Promise((resolve,reject)=>{
          const abort=()=>{run.approval=null;reject(Error('已停止'));};
          signal.throwIfAborted(); signal.addEventListener('abort',abort,{once:true});
          run.approval={label:auth.redact(item.request.toolName+' '+(item.request.inputPreview || '')),settle:allow=>{
            signal.removeEventListener('abort',abort);run.approval=null;notify();resolve({type:allow?'allow_once':'reject'});
          }};notify();
        }),
        onEvent:e=>{if(e.type==='usage') usage.events(chat,owner,'chat',current)(e);
          if(e.type==='text_delta')stream.push(e.text);}
      });
      store('assistant',answer);
    } catch(error){store('system',controller.signal.aborted?'已停止':error.message);throw error;}
    finally {run.done.resolve();runs.delete(id);event({type:'side_finished',chat,id});}
  }
  function close(){const tasks=[...runs.values()];for(const task of tasks)task.controller.abort();return tasks.length ? Promise.all(tasks.map(r=>r.done.promise)) : null;}
  return {open,send,stop,decide,close,assertIdle(chat){if([...runs.values()].some(r=>r.chat===chat))throw Error('请先停止旁聊');}};
}
