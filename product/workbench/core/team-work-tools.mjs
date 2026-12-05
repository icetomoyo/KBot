import { dutyTrigger } from './duty-description.mjs';
import { changesDutyTriggers, inputRules } from './duties.mjs';
import { triggerDefinition } from './duty-triggers.mjs';

const describeRules=(input,previous)=>dutyTrigger({triggers:inputRules(input,previous).map(triggerDefinition)});

export function dutyListProgress(result,previous) {
  const rows=JSON.parse(result);
  const snapshot=new Map(rows.map(row=>[row.id,JSON.stringify(row)]));
  const target=rows.length+' 条职责，'+rows.filter(row=>row.enabled).length+' 条启用';
  if(!previous) return {snapshot,target};
  let added=0,updated=0;
  for(const [id,value] of snapshot){
    if(!previous.has(id)) added++;
    else if(previous.get(id)!==value) updated++;
  }
  const removed=previous.size+added-snapshot.size;
  const change=[added && '新增 '+added+' 条', updated && '变更 '+updated+' 条', removed && '移出 '+removed+' 条'].filter(Boolean).join('，');
  return {snapshot,target,change};
}

export function teamWorkTools({mk,s,work,ctx,b,bot,assignments,waiting,dutyActions,teamOperations}) {
  const files={type:'array',items:{type:'string'},description:'随单只读的绝对路径：用户在本条消息选择的文件，或指定的原会话交付文件'};
  const text={type:'string'}, weekday={type:'integer',minimum:0,maximum:6};
  const weekdays={type:'array',items:weekday};
  const ruleFields={
    kind:{type:'string',enum:['timer','watch','schedule','once']},seconds:{type:'number'},
    firstAt:{anyOf:[{type:'number'},text],description:'epoch ms 或 ISO 日期时间'},frequency:{type:'string',enum:['daily','weekdays','weekly']},
    time:text,times:{type:'array',items:text,description:'本机 HH:MM'},weekday,weekdays,path:text,at:{type:'number',description:'epoch ms'},
    window:{type:'object',properties:{start:text,end:text,weekdays},required:['start','end'],description:'本机 HH:MM 起止'},
  };
  const triggerFields={...ruleFields,
    triggers:{type:'array',minItems:1,maxItems:10,items:{type:'object',properties:{id:text,...ruleFields},required:['kind']}},
    missed:{type:'string',enum:['merge','skip']},
  };
  function visibleDuties() {
    const personal=ctx.chat===b.id && !ctx.nested && !ctx.assignment && !ctx.duty && !ctx.synthesis && ctx.userInitiated!==false;
    const limited=ctx.nested || ctx.assignment || ctx.duty;
    const where=personal ? (b.id==='kbot'?'1=1':'bot=? AND chat=?') : limited?'chat=? AND bot=?':'chat=?';
    const params=personal ? (b.id==='kbot'?[]:[b.id,b.id]) : limited?[work.audience(ctx).chat,b.id]:[ctx.chat];
    return s.all('SELECT id,bot,chat,goal,kind,period,calendar,path,triggers,missed,enabled,state,due FROM duties WHERE '+where,...params)
      .map(row=>({...row,triggers:JSON.parse(row.triggers)}));
  }
  const dutyError=message=>Object.assign(Error(message),{code:'E_DUTY_ACTION'});
  function ownedDuty(id) {
    const row=visibleDuties().find(d=>d.id===id);
    if(!row) throw dutyError('当前范围找不到该职责，请用 manage_duty.list 核对 ID。');
    return row;
  }
  function runDetails(id) {
    const duty=ownedDuty(id);
    return {label:'试跑 · '+(bot(duty.bot)?.name || duty.bot)+' · '+duty.goal,expected:teamOperations.dutyVersion(duty)};
  }
  function planDuty(a) {
    const row=ownedDuty(a.id);
    if(!['update','pause','resume','delete'].includes(a.action)) throw dutyError('请选择编辑、暂停、恢复或删除。');
    const {id,action,...changes}=a;
    if((action==='update')!==!!Object.keys(changes).length) throw dutyError('编辑时只传需要变更的字段；暂停、恢复、删除只需 ID。');
    const name=({update:'编辑',pause:'暂停',resume:'恢复',delete:'删除'})[action];
    const ruleChange=changesDutyTriggers(changes);
    const descriptions=[changes.goal,ruleChange && describeRules(changes,row.triggers),
      changes.missed && (changes.missed==='skip'?'错过跳过':'错过合并')].filter(Boolean);
    const changeText=descriptions.length?' → '+descriptions.join(' · '):'';
    const fields=[changes.goal!=null && '职责说明',ruleChange && '触发条件',changes.missed!=null && '错过策略'].filter(Boolean);
    return {label:name+' · '+(bot(row.bot)?.name||'原负责人')+' · '+row.goal+changeText+'（'+id+'）',
      progressLabel:name+'长期职责'+(fields.length?'（'+fields.join('、')+'）':''), owner:bot(row.bot)?.name||'原负责人', goal:row.goal,
      expected:teamOperations.dutyVersion(row),
      noChange:action==='pause'&&!row.enabled || action==='resume'&&!!row.enabled};
  }
  return [
    ...(ctx.longGoal && !ctx.nested && !ctx.assignment ? [
      mk('read_assignment_report','read','按派单 ID 分页读取本目标专员的最终交付。', {taskId:'本目标的派单 ID',offset:{type:'integer',minimum:0}},
        ({taskId,offset=0})=>{
          if(!Number.isSafeInteger(offset) || offset<0)throw Error('无效的正文偏移量');
          const report=s.one(`SELECT m.body FROM bot_work w JOIN messages m ON m.seq=w.replySeq AND m.author=w.bot AND m.chat=w.chat
            WHERE w.id=? AND w.goal_id=? AND w.state='已回复'`,taskId,ctx.longGoal.id);
          if(!report)throw Error('当前目标没有这份可读取的最终交付');
          const end=offset+4000;
          return JSON.stringify({text:report.body.slice(offset,end),nextOffset:end<report.body.length?end:null});
        },['taskId'])
    ]:[]),
    mk('task_status','read','查看可见的派单与运行回合状态。',{},()=>teamOperations.status(ctx,b.id)),
    {...mk('cancel_task','write','撤回排队或待补件派单，或停止一个正在运行的回合。',
      {taskId:'派单 ID',chatId:'会话 ID',botId:'同事 ID'},(a,plan)=>teamOperations.cancel(ctx,b.id,a,plan),[]),
      prepare:a=>teamOperations.cancellation(ctx,b.id,a)},
    {...mk('run_duty_now','write','立即在其负责人会话试跑一次。',{id:'职责 ID'},({id},plan)=>{
      ownedDuty(id);
      return {...teamOperations.runDuty(id,plan.expected),
        message:'试跑已受理。请告知用户已交给负责人，结果会出现在负责人的会话。无需轮询、睡眠、代跑或再次委托。'};
    }),prepare:({id})=>runDetails(id)},
    {...mk('decide_duty_suggestion','write','处理旧式职责建议。带具体选项的建议须由用户在原会话的建议卡中回答。',{id:'职责 ID',topic:'主题',choice:{type:'string',enum:['接受','忽略','拒绝']}},
      ({id,topic,choice})=>{ownedDuty(id);dutyActions.suggestion({duty:id,topic,choice});return {topic,choice};}),
      prepare:({id,topic,choice})=>{
        ownedDuty(id);
        if(typeof topic!=='string' || !['接受','忽略','拒绝'].includes(choice) ||
          !s.one("SELECT 1 FROM suggestions WHERE duty=? AND topic=? AND state='待决定'",id,topic))
          throw dutyError('请核对待决定的建议和处理方式。');
        if(s.one('SELECT 1 FROM suggestion_forms WHERE duty=? AND topic=?',id,topic))
          throw dutyError('请用户在原会话的建议卡中选择具体答案。');
        return {label:choice+'建议 · '+topic};
      }},
    ...(ctx.assignment && !ctx.assignment.supplemented && !ctx.nested ? [
      mk('request_assignment_input','internal','后台派单缺少资料时，列出一个具体问题，由原接单同事向用户询问，保留原派单等待续办。调用后结束本轮。',
        {question:'需要用户补充哪份资料或核实什么'},({question})=>{
          if(typeof question!=='string' || !question.trim() || question.length>1200) throw Error('请简要说明需要补充什么资料');
          ctx.assignment.question=question.trim();
          return '已登记待补问题，请结束本轮等待材料。';
        })
    ] : []),
    ...(waiting.length ? [
      mk('resume_assignment','internal','当用户提供补件时，沿原授权将对应材料交还原专员。无关新话题正常回答。多份待办须指定派单 ID。',
        {id:'原派单 ID（只有一份时可省略）',material:'本次补件原文或文件引用',files,imageRefs:{type:'array',items:{type:'string'}}},
        args=>assignments.resume(ctx,b.id,args),[])
    ] : []),
    mk('read_my_work','read','核对本人历史工作与发言。仅按本次委托范围反馈。',{chatId:'可选会话 ID',query:'可选关键词',limit:{type:'integer'}},args=>
      JSON.stringify(work.readOwn(b.id,args,ctx)),[]),
    mk('list_team_deliverables','read','按同事或文件名查已登记的交付。概览用 topic、summary 和 outline；追问某节时再定位该节或请作者核实。',
      {botId:'可选同事 ID',query:'文件名关键词'},args=>JSON.stringify(work.deliverables(args,20,ctx)),[]),
    mk('assign_task','write','派给具名同事一件独立的后台任务。工作台自动把专员回执及文件送回原会话，群外专员也可交回，无需另发消息。快问快答用 delegate_to_bot。',
      {botId:'接单人 ID',goal:'目标和限制',...(ctx.longGoal && {reworkOf:'返工时必填原派单 ID，修改任务描述也要沿用'}),...(ctx.longGoal && b.id==='kbot' && {
        autonomous:{type:'boolean',description:'启动专员独立子目标'},tokenBudget:{type:'integer',minimum:1,description:'子目标预算，计入总额度'}
      }),material:'可选材料',files,summarize:{type:'boolean',description:'用户要求你收齐同事结果后亲自汇总时传 true；同一轮多份派单只会汇总一次'},imageRefs:{type:'array',items:{type:'string'}}},
      args=>assignments.assign(ctx,b.id,args),['botId','goal']),
    mk('get_bot_work','read','按同事 ID 查可见工作与交付。汇报近况优先用 topic、summary、outline；细节可请负责同事核实或按章节查阅。',{botId:'team_roster 中的同事 ID'},({botId})=>{
      const target = bot(botId);
      if (!target) throw Error('找不到这位同事，请先核对同事名册');
      return JSON.stringify(work.inspect(ctx,b.id,target));
    }),
    {...mk(
      'schedule_task',
      'write',
      '新增独立职责。修改原有目标、频率或简报要求请用 manage_duty。可给同事指派。',
      {goal:'职责目标',botId:'可选负责人 ID',...triggerFields,separate:{type:'boolean',description:'用户明确需要在相同触发时间并行保留另一项独立职责时设 true'}},
      a=>{
        if(a.botId && a.botId!==b.id && b.id!=='kbot') throw dutyError('只能创建本人职责');
        const target=a.botId && a.botId!==b.id ? assignments.target(a.botId) : null;
        return dutyActions.create({...a,chat:target?.id || (ctx.nested?b.id:ctx.chat),bot:target?.id||b.id,createdBy:b.id});
      },
      ['goal']
    ),prepare:a=>{
      if(!a.kind && a.triggers===undefined) throw dutyError('请指定单条规则的 kind 或完整 triggers 数组。');
      const owner=a.botId && a.botId!==b.id?assignments.target(a.botId):b;
      return {label:[owner.name,a.goal,describeRules(a)].join(' · ')};
    }},
    mk('list_duties','read','核对可管理的职责与待决定建议。',{},()=>JSON.stringify(visibleDuties().map(row=>({...row,
      suggestions:s.all("SELECT topic,body FROM suggestions WHERE duty=? AND state='待决定' ORDER BY topic",row.id)})))),
    {...mk('manage_duty','write','就地编辑、暂停、恢复或删除指定 ID 的职责。更新 goal 时保留仍然适用的原要求，未传的字段保持原值。删除永久移除；仅停止执行请用暂停。',
      {id:'原职责 ID',action:{type:'string',enum:['update','pause','resume','delete']},goal:'调整后的完整职责说明',...triggerFields},
      async (a,plan)=>{
        const fresh=planDuty(a);
        if(fresh.expected!==plan.expected) throw dutyError('该职责在确认期间已变化，请重新核对后操作。');
        if(!fresh.noChange) {
          const {action,...patch}=a;
          if(action==='update') await dutyActions.update(patch);
          else if(action==='delete') dutyActions.remove(a.id);
          else await dutyActions.toggle({id:a.id,enabled:action==='resume'});
        }
        return {id:a.id,action:a.action,duty:visibleDuties().find(d=>d.id===a.id)??null};
      },['id','action']),prepare:planDuty}
  ];
}
