export function teamWorkTools({mk,s,work,pending,publicBot,ctx,b,bot,assignments,createDuty}) {
  return [
    mk('list_bots', 'internal', '查询同事 ID、能力、当前状态、近期工作与交付索引。可用 get_bot_work 核实可见记录。', {}, async () =>
      JSON.stringify(
        work.roster(s.all('SELECT * FROM bots WHERE id NOT IN (SELECT id FROM archived_bots)').map(publicBot),pending,true,ctx)
      )
    ),
    mk('read_my_work','read','核对本人历史工作与发言。仅按本次委托范围反馈。',{chatId:'可选会话 ID',query:'可选关键词',limit:{type:'integer'}},args=>
      JSON.stringify(work.readOwn(b.id,args)),[]),
    mk('list_team_deliverables','read','按同事或文件名查已登记的交付。概览用 topic、summary 和 outline；追问某节时再定位该节或请作者核实。',
      {botId:'可选同事 ID',query:'文件名关键词'},args=>JSON.stringify(work.deliverables(args,20,ctx)),[]),
    mk('assign_task','write','派给具名同事一件独立的后台任务，办完回报原会话。快问快答用 delegate_to_bot。',
      {botId:'接单人 ID',goal:'目标和限制',material:'可选材料',imageRefs:{type:'array',items:{type:'string'}}},
      args=>assignments.assign(ctx,b.id,args),['botId','goal']),
    mk('get_bot_work','read','按同事 ID 查可见工作与交付。汇报近况优先用 topic、summary、outline；细节可请负责同事核实或按章节查阅。',{botId:'同事 ID，可从 list_bots 获取'},({botId})=>{
      const target = bot(botId);
      if (!target) throw Error('找不到这位同事，请先核对同事名册');
      return JSON.stringify(work.inspect(ctx,b.id,target));
    }),
    mk(
      'schedule_task',
      'write',
      '建立长期职责。可指定负责同事 botId，由该同事在自己的私聊履职。',
      {
        goal: '职责目标',
        botId:'可选负责人 ID',
        kind: { type: 'string', enum: ['timer', 'watch','schedule'] },
        seconds: { type: 'integer' },
        firstAt: '首次到点的 ISO 日期时间，可含时区',
        frequency: {type:'string',enum:['daily','weekdays','weekly']}, time:'本机时间 HH:MM',
        weekday:{type:'integer',minimum:0,maximum:6,description:'weekly 时指定；0 周日，1 周一'},
        path: '观察的文件或目录绝对路径',
        missed: { type: 'string', enum: ['merge', 'skip'] },
      },
      (a) => {
        const target=a.botId && a.botId!==b.id ? assignments.target(a.botId) : null;
        return createDuty({ ...a, chat:target?.id||ctx.chat, bot:target?.id||b.id });
      },
      ['goal', 'kind']
    ),
    mk(
      'list_duties',
      'read',
      '查看本人负责的职责。主 Bot 可查看团队职责的负责人、目标与状态。',
      {},
      async () =>
        JSON.stringify(
          b.id === 'kbot'
            ? s.all('SELECT bot,goal,enabled,state,due FROM duties')
            : s.all('SELECT goal,enabled,state,due FROM duties WHERE bot=?', b.id)
        )
    )
  ];
}
