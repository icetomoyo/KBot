// Each action keeps its own admission, validation and receipt. Only the public
// tool and its allowed actions are advertised to an engine.
const domains = {
  manage_group: ['action', '群目录、消息与成员。', {
    list:'list_groups', read_recent:'read_group_recent', create:'create_group', update:'update_group', delete:'delete_group',
  }],
  manage_duty: ['action', '长期职责及建议。', {
    list:'list_duties', create:'schedule_task', update:'manage_duty', pause:'manage_duty', resume:'manage_duty',
    delete:'manage_duty', run_now:'run_duty_now', decide_suggestion:'decide_duty_suggestion',
  }],
  manage_task: ['action', '后台派单。cancel 仅传 taskId/chatId/botId 之一。', {
    assign:'assign_task', status:'task_status', read_report:'read_assignment_report', cancel:'cancel_task',
  }],
  inspect_work: ['scope', '工作与交付。', {
    self:'read_my_work', bot:'get_bot_work', deliverables:'list_team_deliverables',
  }],
  memory: ['action', '本人记忆。', {list:'list_memories',save:'save_memory',delete:'delete_memory'}],
};
const deferred = new Set(['manage_bot','manage_group','manage_duty','memory','group_post']);
const names = new Map(Object.entries(domains).flatMap(([domain,[,,actions]]) =>
  Object.values(actions).map(name=>[name,domain])));
export const teamToolName = name => names.get(name) || name;
const primary = ['team_roster','manage_bot','manage_group','group_post','manage_duty','delegate_to_bot','manage_task','inspect_work','memory'];
const selfScope = {inspect_work:['self'],memory:['list']};
const specialist = {team_roster:true, inspect_work:true, delegate_to_bot:true, manage_task:['assign','status'],
  manage_group:['list','read_recent','create','update'], group_post:true, manage_duty:true, memory:true};
const group = {team_roster:true,inspect_work:true,delegate_to_bot:true,manage_task:['assign','status'],
  manage_group:['update','read_recent'],memory:true};
const invalid = message => Object.assign(Error(message),{code:'E_TEAM_ACTION'});
// Keep semantic hints next to their fields. Group the remaining fields by
// action once in the tool description instead of repeating a JSON description per field.
const fieldHints={
  manage_group:{scope:'默认 joined',includeSelf:'默认 true'},
  manage_duty:{triggers:'完整规则数组，编辑时沿用原规则 id',time:'本机 HH:MM',at:'epoch ms',firstAt:'epoch ms 或 ISO 日期时间',
    weekday:'0=周日',separate:'同名或规则重叠时仍另建',choice:'决定'},
  manage_task:{files:'随单只读文件路径',summarize:'收齐后汇总'},
};

function aggregate(name, available, selection) {
  const [key,description,handlers]=domains[name];
  const actions=Object.keys(handlers).filter(action=>available.has(handlers[action]) && (selection===true || selection.includes(action)));
  if (!actions.length) return;
  const properties = { [key]:{type:'string',enum:actions} };
  const fields = new Map();
  for (const action of actions) {
    for (const [field,schema] of Object.entries(available.get(handlers[action]).inputSchema.properties)) {
      if (field === key || (name==='manage_duty' && handlers[action]==='manage_duty' && action!=='update' && field!=='id')) continue;
      if (!fields.has(field)) fields.set(field,{schema,owners:[]});
      fields.get(field).owners.push(action);
    }
  }
  const groups=new Map();
  for (const [field,{schema,owners}] of fields) {
    const subset=owners.length<actions.length ? owners.join('/') : '';
    const {description:original,...type}=schema;
    if (name==='manage_group' && field==='scope' && selection!==true) type.enum=['joined'];
    const hint=fieldHints[name]?.[field];
    if (hint) type.description=subset?'('+subset+') '+hint:hint;
    else if (subset && !['botId','chatId','group','id','query','topic','content','limit'].includes(field)) {
      if(!groups.has(subset)) groups.set(subset,[]);
      groups.get(subset).push(field);
    }
    properties[field]=type;
  }
  // list_groups calls its optional directory filter scope; inspect_work owns
  // that discriminator only within its own domain.
  function resolve(input) {
    if (!input || !actions.includes(input[key])) throw invalid('本轮不能办理该操作，请核对可用动作。');
    const action=input[key], handler=available.get(handlers[action]);
    const args={...input};
    if(!Object.hasOwn(handler.inputSchema.properties,key)) delete args[key];
    for(const k of Object.keys(args)) if(!Object.hasOwn(handler.inputSchema.properties,k)) throw invalid('该动作不支持参数 '+k);
    for(const k of handler.inputSchema.required || []) if(args[k]==null) throw invalid('该动作缺少参数 '+k);
    return {handler,args};
  }
  const readonlyActions=actions.filter(a=>['read','internal'].includes(available.get(handlers[a]).effect));
  const usage=[...groups].map(([subset,items])=>subset+'('+items.join(',')+')').join(' ');
  return {name,description:usage?description+' '+usage:description,readonlyActions,effect:readonlyActions.length===actions.length?'read':'write',
    defer:deferred.has(name),inputSchema:{type:'object',properties,required:[key],additionalProperties:false},
    admit(input,...options){const {handler,args}=resolve(input);return handler.admit(args,...options);},
    execute(input){const {handler,args}=resolve(input);return handler.execute(args);},
  };
}

export function selectTeamTools({b,ctx,groupOwner,tools,engineNames,direct}) {
  const background=ctx.nested || ctx.assignment || ctx.duty || ctx.synthesis || (ctx.userInitiated===false && !ctx.groupReply);
  const coordinating=ctx.goalWake && ctx.longGoal && !ctx.nested && !ctx.assignment;
  const allowed=coordinating ? {...selfScope,team_roster:true,inspect_work:true,manage_task:['assign','status','read_report'],delegate_to_bot:true} : background ? selfScope : ctx.group ?
    (groupOwner ? group : {...group,manage_group:['read_recent']}) : direct && b.id==='kbot' ?
    Object.fromEntries(primary.map(name=>[name,true])) : direct ? specialist : selfScope;
  const available=new Map(tools.map(t=>[t.name,t]));
  const result=tools.filter(t=>engineNames.has(t.name) ||
    (ctx.duty && !ctx.nested && (['duty_submit_suggestion','duty_mark_quiet','duty_verify_state'].includes(t.name) || ctx.group && t.name==='read_group_recent')) ||
    (t.name==='request_assignment_input' && ctx.assignment && !ctx.nested) ||
    (t.name==='resume_assignment' && !background && ctx.userInitiated!==false));
  for(const name of primary) {
    if(!allowed[name]) continue;
    const tool=domains[name]?aggregate(name,available,allowed[name]):available.get(name);
    if(tool) result.push({...tool,...(name==='team_roster'?{readOnly:true}:{}),defer:deferred.has(name)});
  }
  return result;
}
