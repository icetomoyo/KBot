const keys={skill:'enabledSkills',mcp:'enabledMcp'};
const invalid=message=>Object.assign(Error(message),{code:'E_BOT_ACTION'});
export function botCapabilities(s,bot,discover,integrations,changed) {
  const read=(key,id)=>JSON.parse(s.one('SELECT v FROM settings WHERE k=?',key+':'+id)?.v || '[]');
  const names=(kind,id)=>read(keys[kind],id);
  const put=(kind,id,values)=>s.run('INSERT OR REPLACE INTO settings VALUES(?,?)',keys[kind]+':'+id,JSON.stringify([...new Set(values)].sort()));
  const servers=()=>Object.keys(integrations.visible().servers || {});
  const mark=()=>s.run("INSERT OR REPLACE INTO settings VALUES('botCapabilityVersion','1')");
  let ready=Promise.resolve();
  if (!s.one("SELECT 1 FROM settings WHERE k='botCapabilityVersion'")) {
    if (!s.historicalBots.length) mark();
    else ready=Promise.resolve(integrations.ready).then(async()=>{
      const rows=await Promise.all(s.historicalBots.map(async id=>[id,(await discover(id)).skills]));
      s.atomic(()=>{
        for(const [id,skills] of rows) {
          const disabled=read('disabledSkills',id);
          put('skill',id,skills.map(x=>x.name).filter(name=>!disabled.includes(name)));
          put('mcp',id,servers());
        }
        mark();
      });
    });
  }
  async function catalog(id) {
    await ready;
    const all=await discover(id), enabled=names('skill',id);
    return {...all,skills:all.skills.map(skill=>({...skill,disabled:!enabled.includes(skill.name)}))};
  }
  async function plan(id,kind,{set,add=[],remove=[]}) {
    if(!Object.hasOwn(keys,kind) || !bot(id)) throw invalid('同事或能力类型不存在');
    await ready;
    const available=kind==='skill'?(await discover(id)).skills.map(s=>s.name):servers();
    if((set!==undefined && (!Array.isArray(set) || add.length || remove.length)) ||
      ![add,remove].every(Array.isArray) || add.some(n=>remove.includes(n))) throw invalid('请指定一组有效且不冲突的能力变更');
    const requested=[...(set || []),...add,...remove];
    if(requested.some(n=>!available.includes(n))) throw invalid('指定的技能或 MCP 服务不在该同事的可用目录中');
    const before=names(kind,id);
    const after=[...new Set(set ?? [...before.filter(n=>!remove.includes(n)),...add])].sort();
    return {id,kind,before,after,added:after.filter(n=>!before.includes(n)),removed:before.filter(n=>!after.includes(n))};
  }
  function write(change) {
    if(JSON.stringify(names(change.kind,change.id))!==JSON.stringify(change.before)) throw invalid('能力设置已变化，请重新核对');
    put(change.kind,change.id,change.after);
  }
  async function update(id,kind,patch) {
    const change=await plan(id,kind,patch);
    write(change);changed();
  }
  function forget(kind,name) {
    for(const {id} of s.all('SELECT id FROM bots')) {
      const current=names(kind,id);
      if(current.includes(name)) put(kind,id,current.filter(n=>n!==name));
    }
  }
  function maps() {
    const ids=s.all('SELECT id FROM bots').map(b=>b.id);
    const result=Object.fromEntries(Object.values(keys).map(key=>[key,Object.fromEntries(ids.map(id=>[id,[]]))]));
    for(const {k,v} of s.all("SELECT k,v FROM settings WHERE k GLOB 'enabledSkills:*' OR k GLOB 'enabledMcp:*'")) {
      const [key,id]=k.split(':');
      if(Object.hasOwn(result[key],id)) result[key][id]=JSON.parse(v);
    }
    return result;
  }
  return {ready,names,catalog,plan,write,update,forget,maps};
}
