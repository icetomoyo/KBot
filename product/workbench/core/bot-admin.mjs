import { MODE_RANK, isDirectUserTurn } from './tool-policy.mjs';

const fields = {
  name:{type:'string'}, role:{type:'string'}, connection:{type:['string','null']}, model:{type:['string','null']},
  mode:{type:'string',enum:Object.keys(MODE_RANK)}, effort:{type:'string',description:'模型支持的思考强度或 default'},
  avatarShape:{type:'string'}, avatarColor:{type:'string'},
};
const actions = ['create','update','batch_update','archive','restore','set_defaults'];
const adminError = message => Object.assign(Error(message), {code:'E_BOT_ACTION'});
const names = {name:'姓名',role:'职责',connection:'连接',model:'模型',mode:'权限',effort:'思考强度',avatarShape:'头像形状',avatarColor:'头像颜色'};
const own = (o,k) => Object.hasOwn(o,k);

export function botAdministration({s,bot,work,modelSettings,pending,management,defaultNewBotMode,setDefaultNewBotMode,
  botCreation,prepareProfile,writeProfiles,saveBot}) {
  function tools(mk,b,ctx) {
    const canManage = () => b.id === 'kbot' && isDirectUserTurn(ctx,b) && !!bot(b.id);
    function roster(a) {
      const rows = s.all('SELECT b.*,a.id IS NOT NULL AS archived FROM bots b LEFT JOIN archived_bots a ON a.id=b.id WHERE a.id IS NULL OR ?',
        a.includeArchived === true ? 1 : 0);
      const profiles = rows.map(row => ({...modelSettings.publicBot(row),
        connection:modelSettings.connection(row,true)?.id || null,effort:row.effort,archived:!!row.archived,
        avatarShape:row.avatarShape,avatarColor:row.avatarColor}));
      return JSON.stringify({bots:work.roster(profiles,pending,true,ctx),
        ...(a.includeConnections ? {connections:modelSettings.availableModels()} : {}),
        ...(a.includeDefaults ? {defaultNewBotMode:defaultNewBotMode()} : {})});
    }
    function prepare(args) {
      if (!canManage()) throw adminError('同事管理仅限用户与主 Bot 的直接私聊。');
      const callerMode = bot(b.id).mode;
      const confirmMode = mode => MODE_RANK[mode] > MODE_RANK[callerMode];
      const {action} = args;
      if (!actions.includes(action)) throw adminError('请选择有效的同事管理动作');
      const patchOf = obj => Object.fromEntries(Object.keys(fields).filter(k=>own(obj,k)).map(k=>{
        const v=obj[k];
        if (typeof v!=='string' && !(v===null && ['connection','model'].includes(k))) throw adminError('设置值无效：'+names[k]);
        return [k,v];
      }));
      if (action==='set_defaults') {
        const mode=args.defaultNewBotMode;
        if (!own(MODE_RANK,mode)) throw adminError('请选择新建同事的默认权限');
        return {callerMode,before:defaultNewBotMode(),mode,confirm:confirmMode(mode),label:'新建同事默认权限 → '+mode};
      }
      if (action==='create') {
        const creation=botCreation(patchOf(args));
        return {callerMode,creation,confirm:confirmMode(creation.profile.mode),label:'创建'+creation.profile.name};
      }
      if (action==='archive' || action==='restore') {
        const target=action==='restore'
          ? s.one('SELECT b.* FROM bots b JOIN archived_bots a ON a.id=b.id WHERE b.id=?',args.botId??null)
          : bot(args.botId??null);
        if (!target || target.id==='kbot') throw adminError('请选择可操作的具名同事');
        return {callerMode,id:target.id,confirm:confirmMode(target.mode),label:(action==='archive'?'归档':'恢复')+target.name};
      }
      const items=action==='update'?[args]:args.items;
      if (!Array.isArray(items) || !items.length || new Set(items.map(i=>i?.botId)).size!==items.length)
        throw adminError('请列出同事 ID，且每位同事只出现一次');
      const changes=items.map(item=>{
        const old=bot(item?.botId??null);
        if (!old) throw adminError('找不到该具名同事');
        if (action==='batch_update' && Object.keys(item).some(k=>k!=='botId' && !own(fields,k)))
          throw adminError('批量更新包含不支持的字段');
        const patch=patchOf(item);
        if (!Object.keys(patch).length) throw adminError('请指定要修改的设置');
        if (own(patch,'connection') && patch.connection!==old.connection && !own(patch,'model')) patch.model=null;
        if (patch.model && !own(patch,'connection') && !old.connection) {
          const inherited=modelSettings.connection(old,true);
          if (inherited) patch.connection=inherited.id;
        }
        const before=old;
        const after=prepareProfile({...old,...patch});
        const describe=p=>Object.fromEntries(Object.keys(patch).map(k=>[k,p[k]]));
        return {botId:old.id,before:describe(before),after:describe(after),profile:after};
      });
      return {callerMode,changes,confirm:changes.some(i=>confirmMode(i.profile.mode)),
        label:changes.map(c=>c.profile.name+' · '+Object.entries(c.after).map(([k,v])=>names[k]+' → '+(v??'跟随默认')).join('、')).join('；')};
    }
    async function execute(args,plan) {
      const fresh=prepare(args);
      if (!plan || JSON.stringify(plan)!==JSON.stringify(fresh)) throw adminError('设置已变化，请重新核对后操作');
      switch(args.action) {
        case 'set_defaults':return setDefaultNewBotMode(plan.mode);
        case 'create':return saveBot(plan.creation.profile);
        case 'archive':await management.archiveBot(plan.id);return plan.id;
        case 'restore':management.restoreBot(plan.id);return plan.id;
        default:
          writeProfiles(plan.changes.map(c=>c.profile));
          return args.action==='update' ? args.botId : {items:plan.changes.map(({botId,before,after})=>({botId,before,after}))};
      }
    }
    const list=mk('team_roster','internal','查同事身份、模型、权限、状态与近期交付。',
      {includeArchived:{type:'boolean'},includeConnections:{type:'boolean'},includeDefaults:{type:'boolean'}},roster,[]);
    list.defer=false;
    if (!canManage()) return [list];
    return [list,{...mk('manage_bot','write','管理同事资料、头像与默认权限。',
      {action:{type:'string',enum:actions},botId:{type:'string'},...fields,
        items:{type:'array',items:{type:'object',description:'{botId,...update 字段}',properties:{botId:{type:'string'}},required:['botId']}},
        defaultNewBotMode:fields.mode},execute,['action']),prepare,defer:true}];
  }
  return {tools};
}
