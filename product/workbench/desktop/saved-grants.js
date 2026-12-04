export function savedGrants(container,call,action,botId){
  const panel=document.createElement('details'),title=document.createElement('summary'),list=document.createElement('div');
  title.textContent=botId?'此同事的会话授权':'已保存的授权';
  panel.append(title,list);container.append(panel);
  async function refresh(){
    const {items,revision}=await call('listGrants',botId?{botId}:{});
    if(!panel.isConnected)return;
    list.replaceChildren();
    if(!items.length)list.textContent='暂无已保存的授权';
    for(const item of items){
      const row=document.createElement('div'),button=document.createElement('button');
      row.className='settingrow';
      row.append((item.persistence==='persistent'?'永久允许':'本会话允许')+' · '+(item.label || item.toolName || item.id));
      button.type='button';button.textContent='撤销';
      button.onclick=action(async()=>{await call('revokeGrant',{grantId:item.id,ifRevision:revision});await refresh();});
      row.append(button);list.append(row);
    }
  }
  panel.ontoggle=()=>{if(panel.open)void refresh().catch(error=>{list.textContent=error.message;});};
}
