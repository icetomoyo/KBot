import {createHash,randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {createCustomProvider,createStoredProviderApiKeyReader,getModelCapabilities,getProvider,isProviderName,
  registerModelProvider,runWithProviderCredential,verifyProviderCredential} from '@kodax-ai/kodax/llm';
import {readItem,sessionUsage,statsPages} from './host-runtime.mjs';
import {nativeSkills} from './host-skills.mjs';
import {profile} from './host-turn.mjs';

function config(c) {
  const hash=createHash('sha256').update(JSON.stringify([c.id,c.protocol,new URL(c.baseUrl).href])).digest('hex');
  const caps=isProviderName(c.provider) && getModelCapabilities(c.provider,c.model);
  const preset=caps?.reasoningProfile?.reasoningPreset;
  return {name:'kbot-connection-'+hash,apiKeyEnv:'KBOT_'+hash.toUpperCase(),model:c.model,
    baseUrl:c.baseUrl.replace(/\/+$/,''),protocol:c.protocol,imageInput:c.imageInput || caps?.multimodalSupport==='full' || caps?.multimodalSupport==='image-input',
    ...(caps?.contextWindow && {contextWindow:caps.contextWindow}),...(caps?.maxOutputTokens && {maxOutputTokens:caps.maxOutputTokens}),
    ...(preset?{reasoningPreset:preset}:{reasoning:c.reasoning?{efforts:['off','low','medium','high'],default:'medium'}:'none'})};
}

export async function profileAdapter(root,engine) {
  const host=await profile(root);
  const query=(method,params={})=>host.call(method,params);
  const {command}=host;
  const reader=createStoredProviderApiKeyReader(join(root,'kodax-host','auth.json'));
  const presets=engine.listProviders();
  const providers=(await query('provider.list')).items.flatMap(item=>{
    const preset=presets.find(p=>p.id===item.name);
    return preset?[{...preset,models:item.models,defaultModel:item.model}]:[];
  });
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
    const builtin=isProviderName(c.provider) && providers.some(p=>p.id===c.provider && new URL(p.baseUrl).href===new URL(c.baseUrl).href && p.protocol===c.protocol);
    const provider=builtin?getProvider(c.provider):createCustomProvider({...config(c),name:'kbot-probe-'+randomUUID()});
    const dispose=builtin?undefined:registerModelProvider(provider.name,()=>provider);
    try {
      if(!c.apiKey)throw Error('连接没有可用的 API Key');
      const result=await runWithProviderCredential(provider.name,c.apiKey,()=>verifyProviderCredential(provider.name,{timeoutMs:30000}));
      if(!result.ok)throw Error(result.message || '模型连接测试失败');
    } finally {dispose?.();}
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
  return {...engine,discoverSkillCatalog:skills.discoverSkillCatalog,listProviders:()=>providers,hostSettings:{goalCharge:host.goalCharge,goalGet:host.goalGet,goalCreate:host.goalCreate,goalPause:host.goalPause,goalResume:host.goalResume,goalClear:host.goalClear,resolveTurn:host.resolveTurn,lineageGet:host.lineageGet,historyRead:host.historyRead,selectBranch:host.selectBranch,forkSession:host.forkSession,openSideChat:host.openSideChat,compact,diagnostics,longItems,readItem:(sessionId,itemId,part)=>readItem(host.client,sessionId,itemId,part),skillsHome:skills.home,migrateSkillLinks:skills.migrateLinks,query,command,savedKey,syncConnection,forget,retireRunProviders,verifyConnection,
    route:c=>c.credentialSource==='env'?c.provider:config(c).name,efforts:id=>efforts.get(id)}};
}
