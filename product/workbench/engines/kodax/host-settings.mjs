import {join} from 'node:path';
import {createCustomProvider,createStoredProviderApiKeyReader,getModelCapabilities,isProviderName} from '@kodax-ai/kodax/llm';
import {readItem,sessionUsage,statsPages} from './host-runtime.mjs';
import {nativeSkills} from './host-skills.mjs';
import {profile} from './host-turn.mjs';
import {connectionRouteName,normalizeBaseUrl,providerDisplayNames} from './index.mjs';

function config(c) {
  const caps=isProviderName(c.provider) && getModelCapabilities(c.provider,c.model);
  const preset=caps?.reasoningProfile?.reasoningPreset;
  return {name:connectionRouteName(c),model:c.model,
    baseUrl:c.baseUrl.replace(/\/+$/,''),protocol:c.protocol,imageInput:c.imageInput || caps?.multimodalSupport==='full' || caps?.multimodalSupport==='image-input',
    ...(caps?.contextWindow && {contextWindow:caps.contextWindow}),...(caps?.maxOutputTokens && {maxOutputTokens:caps.maxOutputTokens}),
    ...(preset?{reasoningPreset:preset}:{reasoning:c.reasoning?{efforts:['off','low','medium','high'],default:'medium'}:'none'})};
}

function verifyFailure(error) {
  if (error?.code === 'unconfigured') return Error('连接没有可用的 API Key');
  const status = Number.isInteger(error?.httpStatus) && error.httpStatus >= 400 && error.httpStatus <= 599 ? error.httpStatus : undefined;
  const prefix = status ? `模型连接测试失败（HTTP ${status}）` : '模型连接测试失败';
  let reason;
  if (status === 401) reason = '请检查此连接的 API 密钥是否有效';
  else if (status === 403) reason = '请核对账号是否有权使用此服务和模型';
  else if (status === 402) reason = '请在供应商处核对余额与模型配额';
  else if (status === 429 || error?.code === 'rate_limited') reason = '模型服务限流，请降低请求频率，稍后再试';
  else if (status === 404) reason = '请检查模型 ID、服务地址和兼容协议';
  else if (status === 413) reason = '请求过大，请减少材料或缩短对话';
  else if (status >= 500 || error?.code === 'server_error') reason = '模型服务暂时不可用，请检查供应商状态';
  else if (error?.code === 'unauthorized') reason = '请检查此连接的 API 密钥是否有效';
  else if (error?.code === 'timeout') reason = '连接超时，请检查网络和服务状态';
  else if (error?.code === 'network') reason = '请检查网络并确认服务正在运行';
  else reason = '请检查模型服务地址、协议和连接设置';
  return Error(`${prefix}。${reason}。`);
}

export async function profileAdapter(root,engine) {
  const host=await profile(root);
  const query=(method,params={})=>host.call(method,params);
  const {command}=host;
  const reader=createStoredProviderApiKeyReader(join(root,'kodax-host','auth.json'));
  const providers=(await query('provider.list')).items.flatMap(item=>
    item.source==='builtin' && (item.protocol==='openai' || item.protocol==='anthropic') && item.baseUrl
      ? [{id:item.name,name:providerDisplayNames[item.name] || item.name,protocol:item.protocol,baseUrl:item.baseUrl,
        apiKeyEnv:item.apiKeyEnv || '',defaultModel:item.model,models:item.models}]
      : []);
  const listProviders=()=>providers.map(p=>({...p,environmentAvailable:Boolean(p.apiKeyEnv && process.env[p.apiKeyEnv]?.trim())}));
  const environmentCredential=(c,env=process.env)=>{
    const preset=providers.find(p=>p.id===c.provider && p.protocol===c.protocol && normalizeBaseUrl(p.baseUrl)===normalizeBaseUrl(c.baseUrl));
    return preset?.apiKeyEnv ? env[preset.apiKeyEnv]?.trim() || '' : '';
  };
  const efforts=new Map();
  async function loadEfforts(c){
    const name=c.credentialSource==='env'?c.provider:config(c).name;
    const models=providers.find(p=>p.id===c.provider)?.models ?? [c.model];
    const values=await Promise.all(models.map(async model=>[model,(await query('provider.reasoning.efforts',{provider:name,model})).items]));
    efforts.set(c.id,Object.fromEntries(values));
  }
  function savedKey(c) {
    const provider=createCustomProvider(config(c));
    return reader({profile:'default',provider:provider.name,connectionFingerprint:provider.getCredentialConnectionFingerprint()}) || '';
  }
  async function forgetName(name,remove) {
    try {
      await command('provider.key.remove',{provider:name});
      if(remove) await command('provider.custom.remove',{name});
    } catch(error){if(error.kodaxCode!=='not_found')throw error;}
  }
  async function recoveryAlias(c) {
    if(c.provider!=='deepseek')return;
    const name=config(c).name+'-chat';
    if((await query('provider.custom.list')).items.some(item=>item.name===name))return name;
  }
  async function forget(c,remove) {
    const alias=await recoveryAlias(c);
    if(alias)await forgetName(alias,remove);
    await forgetName(config(c).name,remove);
  }
  async function syncConnection(c) {
    const provider=config(c);
    if(c.credentialSource!=='env'){
      await command('provider.custom.upsert',{provider});
      if(c.apiKey){
        await command('provider.key.set',{provider:provider.name,key:c.apiKey});
        const alias=await recoveryAlias(c);
        if(alias)await command('provider.key.set',{provider:alias,key:c.apiKey});
      }
    } else await forget(c,true);
    await loadEfforts(c);
  }
  async function verifyConnection(c) {
    if (c.credentialSource === 'none') throw Error('连接没有可用的 API Key');
    const model = c.model?.trim() || undefined;
    let params;
    if (c.hostProvider) {
      if (c.apiKey !== undefined && !c.apiKey.trim()) throw Error('连接没有可用的 API Key');
      params = { provider: c.hostProvider, ...(model && { model }) };
    } else {
      const apiKey = c.apiKey?.trim();
      if (!apiKey) throw Error('连接没有可用的 API Key');
      const builtin = providers.find(p => p.id === c.provider && p.protocol === c.protocol && normalizeBaseUrl(p.baseUrl) === normalizeBaseUrl(c.baseUrl));
      params = builtin
        ? { provider: builtin.id, ...(model && { model }), apiKey }
        : { draft: config(c), ...(model && { model }), apiKey };
    }
    const result = await command('provider.verify', params);
    if (!result.ok) throw verifyFailure(result.error);
  }
  async function retireRunProviders(){
    const {items}=await query('provider.custom.list');
    for(const item of items)if(/^kbot-workbench-[a-f0-9]{64}(?:-chat)?$/.test(item.name))await forgetName(item.name,true);
  }
  async function compact(sessionId,onEvent,connection){
    const result=await command('session.compact',{sessionId});
    try{await sessionUsage(host.client,sessionId,null,onEvent,connection);}
    catch{onEvent?.({type:'stats_unavailable'});}
    return result;
  }
  async function longItems(sessionId){
    let items=[];
    const sub=await host.client.observeSession(sessionId,{onView:view=>{
      items=view.items.filter(i=>i.textTotal || i.tool?.outputSaved).map(i=>({id:i.id,label:i.tool?.name || i.type,
        total:i.textTotal,part:i.tool?.outputSaved?'output':'text'}));
    }});
    sub.close();return items;
  }
  async function diagnostics(sessionId){
    const {entries}=await query('host.logs');
    if(!sessionId)return {logs:entries};
    const [session,{stats},tools]=await Promise.all([query('session.diagnostics',{sessionId}),
      query('stats.get',{sessionId}),statsPages(host.client,'stats.tools',sessionId)]);
    return {logs:entries,session:session.diagnostics,stats,tools:tools.map(({name,state,result})=>({name,state,result}))};
  }
  const skills=await nativeSkills(root,query);
  return {...engine,discoverSkillCatalog:skills.discoverSkillCatalog,listProviders,environmentCredential,hostSettings:{goalCharge:host.goalCharge,goalGet:host.goalGet,goalCreate:host.goalCreate,goalPause:host.goalPause,goalResume:host.goalResume,goalClear:host.goalClear,resolveTurn:host.resolveTurn,lineageGet:host.lineageGet,historyRead:host.historyRead,selectBranch:host.selectBranch,forkSession:host.forkSession,openSideChat:host.openSideChat,compact,diagnostics,longItems,readItem:(sessionId,itemId,part)=>readItem(host.client,sessionId,itemId,part),skillsHome:skills.home,migrateSkillLinks:skills.migrateLinks,query,command,savedKey,syncConnection,forget,retireRunProviders,verifyConnection,
    route:c=>c.credentialSource==='env'?c.provider:config(c).name,efforts:id=>efforts.get(id)}};
}
