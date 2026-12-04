import {validate} from './validate-integrations.mjs';
import {isDeepStrictEqual} from 'node:util';

// A local owner connection can read complete server configs. Renderer data only contains empty secret fields.
export function hostIntegrations(auth,host,legacy,guard) {
  let servers={},skills={};
  let queue=Promise.resolve();
  const serialize=fn=>{
    const next=queue.then(fn);
    queue=next.catch(()=>{});
    return next;
  };
  const read=async()=>{
    const {items}=await host.query('mcp.server.list');
    servers=Object.fromEntries(items.map(({name,config})=>[name,config]));
    for(const config of Object.values(servers))
      for(const value of [...Object.values(config.headers||{}),...Object.values(config.env||{})])auth.protect(value);
  };
  const masked=config=>Object.fromEntries(Object.entries(config).map(([name,server])=>[name,{...server,
    ...Object.fromEntries(['env','headers'].filter(k=>server[k]).map(k=>[k,Object.fromEntries(Object.keys(server[k]).map(n=>[n,'']))]))}]));
  function restore(input){
    return Object.fromEntries(Object.entries(input).map(([name,server])=>{
      const old=servers[name],next={...server};
      for(const field of ['env','headers'])if(server[field]){
        next[field]={...server[field]};
        for(const [key,value] of Object.entries(next[field])){
          if(value===''){
            if(!old?.[field]?.[key])throw Error('请填写凭据值，或移除该项');
            if(!['type','url','command','args','cwd'].every(k=>isDeepStrictEqual(server[k],old[k])))
              throw Error('服务地址或命令改变后，请重新填写凭据');
            next[field][key]=old[field][key];
          }
          auth.protect(next[field][key]);
        }
      }
      return [name,next];
    }));
  }
  async function save(input){
    validate(input);
    const next=restore(input.servers||{});
    const updates=Object.entries(next).filter(([name,config])=>!isDeepStrictEqual(config,servers[name]));
    const removed=Object.keys(servers).filter(name=>!Object.hasOwn(next,name));
    for(const [name,config] of updates){
      const result=await host.query('mcp.server.validate',{name,config});
      if(!result.ok)throw Error(auth.redact(result.error||'MCP 配置无效'));
    }
    try{
      for(const [name,config] of updates)await host.command('mcp.server.upsert',{name,config});
      for(const name of removed)await host.command('mcp.server.remove',{name});
      if(updates.length||removed.length)await host.command('mcp.server.reload',{});
    }finally{await read();}
    skills=await host.migrateSkillLinks(input.skills||{},guard);
  }
  const ready=serialize(async()=>{
    await read();
    const previous=legacy.resolved();
    skills=previous.skills||{};
    if(Object.keys(previous.servers||{}).length || Object.keys(skills).length){
      await save({skills,servers:{...servers,...previous.servers}});
      legacy.save({skills,servers:{}});
    }
  });
  const visible=()=>({skills,servers:masked(servers)});
  return {ready,backup:include=>({version:1,servers:include?servers:masked(servers)}),save:input=>serialize(async()=>{
    await save(typeof input==='function'?input(visible()):input);
    legacy.save({skills,servers:{}});
  }),visible,resolved:visible};
}
