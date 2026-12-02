export function teamWorkTools({mk,s,work,pending,publicBot,ctx,b,bot,assignments,waiting,dutyActions}) {
  const files={type:'array',items:{type:'string'},description:'随单只读的绝对路径：用户在本条消息选择的文件，或指定的原会话交付文件'};
  const triggerFields={
    kind:{type:'string',enum:['timer','watch','schedule']},seconds:{type:'integer'},
    firstAt:'可选首次执行时间',frequency:{type:'string',enum:['daily','weekdays','weekly']},
    time:'本机时间 HH:MM',weekday:{type:'integer',minimum:0,maximum:6,description:'0 周日'},
    path:'观察文件或目录的绝对路径',missed:{type:'string',enum:['merge','skip']},
  };
  function visibleDuties() {
    const personal=ctx.chat===b.id && !ctx.nested && !ctx.assignment && !ctx.duty;
    const limited=ctx.nested || ctx.assignment || ctx.duty;
    const where=personal ? (b.id==='kbot'?'1=1':'(bot=? OR createdBy=?)') : limited?'chat=? AND bot=?':'chat=?';
    const params=personal ? (b.id==='kbot'?[]:[b.id,b.id]) : limited?[work.audience(ctx).chat,b.id]:[ctx.chat];
    return s.all('SELECT id,bot,chat,goal,kind,period,calendar,path,missed,enabled,state,due FROM duties WHERE '+where,...params);
  }
  const dutyError=message=>Object.assign(Error(message),{code:'E_DUTY_ACTION'});
  function planDuty(a) {
    const row=visibleDuties().find(d=>d.id===a.id);
    if(!row) throw dutyError('当前范围找不到该职责，请用 list_duties 核对 ID。');
    if(!['update','pause','resume','delete'].includes(a.action)) throw dutyError('请选择编辑、暂停、恢复或删除。');
    const {id,action,...changes}=a;
    if((action==='update')!==!!Object.keys(changes).length) throw dutyError('编辑时只传需要变更的字段；暂停、恢复、删除只需 ID。');
    const name=({update:'编辑',pause:'暂停',resume:'恢复',delete:'删除'})[action];
    const changeText=action==='update'?' → '+Object.values(changes).join(' · '):'';
    return {label:name+' · '+(bot(row.bot)?.name||'原负责人')+' · '+row.goal+changeText+'（'+id+'）',
      expected:JSON.stringify([row.bot,row.chat,row.goal,row.enabled,row.kind,row.period,row.calendar,row.path,row.missed]),
      noChange:action==='pause'&&!row.enabled || action==='resume'&&!!row.enabled};
  }
  return [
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
    mk('list_bots', 'internal', '查询同事 ID、能力、当前状态、近期工作与交付索引。可用 get_bot_work 核实可见记录。', {}, async () =>
      JSON.stringify(
        work.roster(s.all('SELECT * FROM bots WHERE id NOT IN (SELECT id FROM archived_bots)').map(publicBot),pending,true,ctx)
      )
    ),
    mk('read_my_work','read','核对本人历史工作与发言。仅按本次委托范围反馈。',{chatId:'可选会话 ID',query:'可选关键词',limit:{type:'integer'}},args=>
      JSON.stringify(work.readOwn(b.id,args,ctx)),[]),
    mk('list_team_deliverables','read','按同事或文件名查已登记的交付。概览用 topic、summary 和 outline；追问某节时再定位该节或请作者核实。',
      {botId:'可选同事 ID',query:'文件名关键词'},args=>JSON.stringify(work.deliverables(args,20,ctx)),[]),
    mk('assign_task','write','派给具名同事一件独立的后台任务。工作台自动把专员回执及文件送回原会话，群外专员也可交回，无需另发消息。快问快答用 delegate_to_bot。',
      {botId:'接单人 ID',goal:'目标和限制',material:'可选材料',files,summarize:{type:'boolean',description:'用户要求你收齐同事结果后亲自汇总时传 true；同一轮多份派单只会汇总一次'},imageRefs:{type:'array',items:{type:'string'}}},
      args=>assignments.assign(ctx,b.id,args),['botId','goal']),
    mk('get_bot_work','read','按同事 ID 查可见工作与交付。汇报近况优先用 topic、summary、outline；细节可请负责同事核实或按章节查阅。',{botId:'同事 ID，可从 list_bots 获取'},({botId})=>{
      const target = bot(botId);
      if (!target) throw Error('找不到这位同事，请先核对同事名册');
      return JSON.stringify(work.inspect(ctx,b.id,target));
    }),
    mk(
      'schedule_task',
      'write',
      '新增独立职责。修改原有目标、频率或简报要求请用 manage_duty。可给同事指派。',
      {goal:'职责目标',botId:'可选负责人 ID',...triggerFields,separate:{type:'boolean',description:'用户明确需要在相同触发时间并行保留另一项独立职责时设 true'}},
      a=>{
        const target=a.botId && a.botId!==b.id ? assignments.target(a.botId) : null;
        return dutyActions.create({...a,chat:target?.id || (ctx.nested?b.id:ctx.chat),bot:target?.id||b.id,createdBy:b.id});
      },
      ['goal', 'kind']
    ),
    mk('list_duties','read','核对可管理的职责 ID、目标、触发条件和状态。同名或同时间的职责按 ID 区分。',{},()=>JSON.stringify(visibleDuties())),
    {...mk('manage_duty','write','就地编辑、暂停、恢复或删除指定 ID 的职责。更新 goal 时保留仍然适用的原要求，未传的字段保持原值。删除永久移除；仅停止执行请用暂停。',
      {id:'list_duties 返回的原职责 ID',action:{type:'string',enum:['update','pause','resume','delete']},goal:'调整后的完整职责说明',...triggerFields},
      async (a,plan)=>{
        const fresh=planDuty(a);
        if(fresh.expected!==plan.expected) throw dutyError('该职责在确认期间已变化，请重新核对后操作。');
        if(!fresh.noChange) {
          const {action,...patch}=a;
          if(action==='update') await dutyActions.update(patch);
          else if(action==='delete') dutyActions.remove(a.id);
          else dutyActions.toggle({id:a.id,enabled:action==='resume'});
        }
        return {id:a.id,action:a.action,duty:visibleDuties().find(d=>d.id===a.id)??null};
      },['id','action']),prepare:planDuty}
  ];
}
