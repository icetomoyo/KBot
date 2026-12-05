const phaseStates = new Map(Object.entries({
  waiting: 'asking', streaming: 'streaming', thinking: 'thinking', connecting: 'loading',
  delegating: 'listening', compact: 'computing',
}));

const toolStates = new Map(Object.entries({
  read_file: 'reading', read_document: 'reading', web_fetch: 'reading', list_files: 'reading',
  inspect_work: 'reading', team_roster: 'reading', mcp_describe: 'reading',
  search_files: 'searching', web_search: 'searching', mcp_search: 'searching',
  run_command: 'running', skill: 'loading', group_post: 'sending', delegate_to_bot: 'listening',
  write_file: 'writing', edit_file: 'writing', multi_edit: 'writing', insert_after_anchor: 'writing',
}));
const sourceFile = /\.(?:[cm]?[jt]sx?|py|rb|go|rs|c|h|cpp|hpp|cs|java|kt|swift|sh|ps1|sql|css|html|vue|svelte)$/i;
const automaticStates = new Set(['idle', 'working', 'coding', ...phaseStates.values(), ...toolStates.values()]);
export const isAutomaticAvatarState = state => automaticStates.has(state);
export const attentionReactions = ['curious', 'shy', 'happy', 'playful'];
export function avatarStateUsage(state) {
  if (state==='turntable' || state==='dragging') return '在形象工作室互动时展示';
  if (state==='logo') return '紧凑外观摘要中的定格';
  if (['angry','scared','bored','showcase'].includes(state)) return '可在私聊中主动点播';
  if (['spawning','powering-down'].includes(state)) return '同事加入或归档时展示';
  if (['finished','error','blocked','celebrating','notifying','alerting'].includes(state)) return '根据工作结果与提醒展示';
  if (['radar','progress','orbit'].includes(state)) return '工作台会自动展示';
  if (isAutomaticAvatarState(state)) return '工作台会自动展示';
  if (['humming','drowsy','sleeping','waking'].includes(state)) return '前台私聊闲置或唤醒时展示';
  if (attentionReactions.includes(state)) return '靠近空闲头像时展示';
  if (state === 'greeting') return '切到空闲私聊时展示';
  if (state === 'uploading') return '文件拖入空闲私聊时展示';
  if (state === 'receiving') return '在空闲私聊中添加附件时展示';
  return '可在私聊头像小剧场播放';
}

export function planFraction(plan) {
  const items=plan?.items;
  return items?.length ? items.filter(i=>i.status==='completed').length/items.length : null;
}
export function avatarState(phase, label = '', steps = [], actorId, plan) {
  if (phase==='connecting' && plan?.items?.some(i=>i.status==='in_progress')) return 'progress';
  if (phaseStates.has(phase)) return phaseStates.get(phase);
  if (phase !== 'tool') return 'working';
  const step = steps.findLast(s => s.actorId === actorId && s.status === '执行中');
  // The Host can announce a tool before its structured step arrives.
  const tool = step?.tool ?? /^正在调用 (\w+)$/.exec(label)?.[1];
  const state = toolStates.get(tool);
  if (state==='searching' && step) {
    const actorSteps=steps.filter(s=>s.actorId===actorId);
    const previous=actorSteps[actorSteps.lastIndexOf(step)-1];
    const crossSource=previous?.status==='已完成' && previous.tool!==tool && toolStates.get(previous.tool)==='searching';
    if (crossSource || actorSteps.some(s=>s!==step && s.status==='执行中' && toolStates.get(s.tool)==='searching')) return 'radar';
  }
  if (state === 'writing' && sourceFile.test(step?.target ?? '')) return 'coding';
  if (!tool) {
    if (/^读取/.test(label)) return 'reading';
    if (/^(?:联网)?搜索/.test(label)) return 'searching';
    if (/^(?:执行命令|运行)/.test(label)) return 'running';
  }
  return state ?? 'working';
}
