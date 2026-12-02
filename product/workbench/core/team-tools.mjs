// Each action keeps its own admission, validation and receipt. Only the public
// tool and its allowed actions are advertised to an engine.
const domains = {
  manage_group: ['action', '群目录、近期消息与成员管理；改动现有群请使用原 ID。', {
    list:'list_groups', read_recent:'read_group_recent', create:'create_group', update:'update_group', delete:'delete_group',
  }],
  manage_duty: ['action', '查职责、在原 ID 上调整、试跑或处理建议；新职责可指定负责人。', {
    list:'list_duties', create:'schedule_task', update:'manage_duty', pause:'manage_duty', resume:'manage_duty',
    delete:'manage_duty', run_now:'run_duty_now', decide_suggestion:'decide_duty_suggestion',
  }],
  manage_task: ['action', '后台派单、查状态、停止或撤回。随单 files 为本会话交付或用户选中的文件。', {
    assign:'assign_task', status:'task_status', cancel:'cancel_task',
  }],
  inspect_work: ['scope', '按可见范围查工作；概览优先用 topic、summary、outline，追问时再查原文。', {
    self:'read_my_work', bot:'get_bot_work', deliverables:'list_team_deliverables',
  }],
  memory: ['action', '按主题管理本人记忆。', {list:'list_memories',save:'save_memory',delete:'delete_memory'}],
};
const deferred = new Set(['manage_bot','manage_group','manage_duty','memory','group_post']);
const names = new Map(Object.entries(domains).flatMap(([domain,[,,actions]]) =>
  Object.values(actions).map(name=>[name,domain])));
export const teamToolName = name => names.get(name) || name;
const primary = ['team_roster','manage_bot','manage_group','group_post','manage_duty','delegate_to_bot','manage_task','inspect_work','memory'];
const selfScope = {inspect_work:['self'],memory:['list']};
const specialist = {team_roster:true, inspect_work:true, delegate_to_bot:true, manage_task:['assign','status'],
  group_post:true, manage_duty:true, memory:true};
const group = {team_roster:true,inspect_work:true,delegate_to_bot:true,manage_task:['assign','status'],
  manage_group:['update','read_recent'],memory:true};
const invalid = message => Object.assign(Error(message),{code:'E_TEAM_ACTION'});

function aggregate(name, available, selection) {
  const [key,description,handlers]=domains[name];
  const actions=Object.keys(handlers).filter(action=>available.has(handlers[action]) && (selection===true || selection.includes(action)));
  if (!actions.length) return;
  const properties = { [key]:{type:'string',enum:actions} };
  for(const action of actions){
    for(const [field,{description:hint,...type}] of Object.entries(available.get(handlers[action]).inputSchema.properties)){
      if(field===key) continue;
      properties[field]=type;
    }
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
  return {name,description,readonlyActions,effect:readonlyActions.length===actions.length?'read':'write',
    defer:deferred.has(name),inputSchema:{type:'object',properties,required:[key],additionalProperties:false},
    admit(input){const {handler,args}=resolve(input);return handler.admit(args);},
    execute(input){const {handler,args}=resolve(input);return handler.execute(args);},
  };
}

export function selectTeamTools({b,ctx,tools,engineNames,direct}) {
  const background=ctx.nested || ctx.assignment || ctx.duty || ctx.synthesis || (ctx.userInitiated===false && !ctx.groupReply);
  const allowed=background ? selfScope : ctx.group ? group : direct && b.id==='kbot' ?
    Object.fromEntries(primary.map(name=>[name,true])) : direct ? specialist : selfScope;
  const available=new Map(tools.map(t=>[t.name,t]));
  const result=tools.filter(t=>engineNames.has(t.name) ||
    (t.name==='request_assignment_input' && ctx.assignment && !ctx.nested) ||
    (t.name==='resume_assignment' && !background && ctx.userInitiated!==false));
  for(const name of primary) {
    if(!allowed[name]) continue;
    const tool=domains[name]?aggregate(name,available,allowed[name]):available.get(name);
    if(tool) result.push({...tool,...(name==='team_roster'?{readOnly:true}:{}),defer:deferred.has(name)});
  }
  return result;
}
