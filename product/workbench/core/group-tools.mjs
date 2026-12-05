import { basename } from 'node:path';

const memberList = { type: 'array', items: { type: 'string' }, description: '具名同事的 ID' };
// Only fixed, public diagnostics carry this code across an engine boundary.
export const groupError = message => Object.assign(Error(message), {code:'E_GROUP_ACTION'});
const titleKey = title => title.trim().normalize('NFKC').toLowerCase();

export function groupTools({mk,s,b,ctx,workspace,management,bot,work,changed,teamOperations}) {
  const privateRequest = ctx.chat === b.id && !ctx.nested && !ctx.assignment && !ctx.duty && !ctx.synthesis && ctx.userInitiated!==false;
  const workspaceAdmin = privateRequest && b.id === 'kbot';
  const groups = () => s.all("SELECT id,title,members,owner,charter FROM chats WHERE kind='group'")
    .map(g => ({...g,members:JSON.parse(g.members)}));
  function counts(id) {
    return s.one(`SELECT count(*) AS messages, max(seq) AS latestMessage,
      (SELECT count(*) FROM duties WHERE chat=?) AS duties FROM messages WHERE chat=?`,id,id);
  }
  function find(id) {
    const g = groups().find(group => group.id === id);
    if (!g || (!workspaceAdmin && (!g.members.includes(b.id) || (!privateRequest && ctx.chat !== id))))
      throw groupError('当前会话不能管理该群。请在本人与用户的私聊中查找并核对原群 ID。');
    if (!workspaceAdmin && g.owner!==b.id) throw groupError('仅现任群主可修改群设置。');
    return g;
  }
  function joined(id) {
    const g = groups().find(row => row.id === id && row.members.includes(b.id));
    if (!g) throw groupError('未加入此群。请核对群 ID，或请用户通过主 Bot 将你加入原群。');
    return g;
  }
  function people(ids) { return ids.map(id => bot(id)?.name || id).join('、'); }
  function creation(a) {
    if (!Array.isArray(a.members) || !a.title?.trim()) throw groupError('请指定群名和成员列表。');
    if (a.charter!==undefined && typeof a.charter!=='string') throw groupError('群公告须为文本。');
    const members = [...new Set(a.includeSelf === false ? a.members.filter(id => id !== b.id) : [...a.members,b.id])];
    if (!members.length || members.some(id=>!bot(id))) throw groupError('请选择有效群成员。');
    const matches = groups().filter(g => titleKey(g.title) === titleKey(a.title));
    if (matches.length) {
      const [g] = matches;
      if (matches.length === 1 && (workspaceAdmin || g.members.includes(b.id)) &&
          (a.charter===undefined || g.charter===a.charter.trim()) && g.members.length === members.length && members.every(id => g.members.includes(id))) return {existing:g.id,noChange:true,label:g.title};
      if (!workspaceAdmin && !matches.some(match=>match.members.includes(b.id)))
        throw groupError('工作台已有同名群，且你未加入该群。请改用更具体的群名新建，或请用户通过主 Bot 将你加入原群。');
      if (!workspaceAdmin && !matches.some(match=>match.owner===b.id)) throw groupError('已有同名群，请与该群群主核对或使用其他群名。');
      throw groupError('已有同名群。请核对原群 ID 和成员，用 manage_group.update 修改原群。');
    }
    return {members,label:a.title + ' · 成员：' + people(members) + (a.charter?' · 公告：'+a.charter:'')};
  }
  function mutation(a, deletion) {
    if (deletion && !workspaceAdmin) throw groupError('删除群聊请在与主 Bot 的私聊中办理。');
    const g = find(a.group);
    const expected = {title:g.title,members:g.members,owner:g.owner,charter:g.charter};
    const identity = g.title + '（' + g.id + '）';
    if (deletion) {
      const stats = counts(g.id);
      return {expected,stats,confirm:true,label:identity + ' · 成员：' + people(g.members) +
        ' · 将删除 ' + stats.messages + ' 条消息、' + stats.duties + ' 项职责及群工作记录'};
    }
    const add = a.addMembers ?? [], remove = a.removeMembers ?? [];
    if (![add,remove].every(Array.isArray) || add.some(id => remove.includes(id)))
      throw groupError('请分别指定要增加和移除的成员。');
    if (!add.length && !remove.length && a.title===undefined && a.charter===undefined && a.owner===undefined) throw groupError('请指定要修改的群设置。');
    const members = [...new Set([...g.members.filter(id => !remove.includes(id)), ...add])];
    const title = (a.title ?? g.title).trim();
    if (!title || !members.length || members.some(id => !bot(id))) throw groupError('请指定有效群名与成员。');
    if (a.owner!==undefined && !members.includes(a.owner)) throw groupError('群主必须是所选成员。');
    if (a.charter!==undefined && typeof a.charter!=='string') throw groupError('群公告须为文本。');
    const charter=(a.charter ?? g.charter).trim();
    const noChange = (a.owner===undefined || a.owner===g.owner) && charter===g.charter && title === g.title && members.length === g.members.length && members.every((id,i)=>id===g.members[i]);
    const settingChanges=[];
    if(a.owner!==undefined && a.owner!==g.owner) settingChanges.push('群主 → '+people([a.owner]));
    if(charter!==g.charter) settingChanges.push('公告 → '+(charter || '清空'));
    return {expected,title,members,owner:a.owner,charter,noChange,settingChanges,
      label:[identity + ' → ' + title,'成员：'+people(members),...settingChanges].join(' · ')};
  }
  function recipients(a) {
    const g=joined(a.group), ids=a.notifyMembers ?? [];
    if(!Array.isArray(ids) || ids.some(id=>id===b.id || !g.members.includes(id) || !bot(id)))
      throw groupError('通知对象必须是群内其他有效成员');
    if(ids.length && !privateRequest) throw groupError('仅在用户直接私聊中可邀请群成员回应');
    return [...new Set(ids)];
  }
  function attachments(a) {
    if ((a.files !== undefined && !Array.isArray(a.files)) ||
        (a.file !== undefined && typeof a.file !== 'string')) throw groupError('请提供有效的文件路径。');
    const files=[...(a.file === undefined ? [] : [a.file]), ...(a.files || [])];
    if (files.some(path=>typeof path!=='string' || !path.trim())) throw groupError('请提供有效的文件路径。');
    return [...new Set(files)];
  }
  return [
    mk('read_group_recent','read','读取本人所在群的近期公开发言和附件名。',{group:'群 ID',limit:{type:'integer'}},a=>{
      joined(a.group);
      if(!privateRequest && ctx.chat!==a.group) throw groupError('只能从当前群或本人私聊查看群消息');
      const limit=Math.min(30,Math.max(1,Math.trunc(a.limit)||15));
      const rows=s.all(`SELECT m.seq,m.author,m.stamp,substr(m.body,1,800) AS body,p.layout
        FROM messages m LEFT JOIN message_parts p ON p.seq=m.seq WHERE m.chat=?
        ORDER BY m.seq DESC LIMIT ?`,a.group,limit);
      return rows.reverse().map(({seq,author,stamp,body,layout})=>{
        const links=s.all("SELECT ref FROM reply_links WHERE seq=? AND kind='files'",seq).map(({ref})=>basename(ref));
        const parts=JSON.parse(layout||'[]');
        const attachments=parts.filter(p=>['file','image'].includes(p?.kind)).map(p=>basename(p.label||p.value));
        const excerpt=parts.length?parts.map(p=>typeof p==='string'?p:(p.kind==='bot' || p.kind==='all')?'@'+p.label:
          '['+basename(p.label||p.value)+']').join('').slice(0,800):body;
        return {author,stamp,body:excerpt,attachments:[...new Set([...links,...attachments])]};
      });
    },['group']),
    mk('list_groups','internal','查询群 ID、名称、成员和记录数。默认只列本人加入的群；主 Bot 私聊可用 workspace 范围查找已有群，目录不含消息正文。',
      {scope:{type:'string',enum:['joined','workspace']},query:'按群名筛选'}, async a => {
        if (a.scope === 'workspace' && !workspaceAdmin) throw groupError('全工作台群目录仅在与主 Bot 的私聊中可查。');
        return groups().filter(g => (a.scope === 'workspace' || g.members.includes(b.id)) &&
          (!a.query || titleKey(g.title).includes(titleKey(a.query))))
          .map(g => ({...g,charter:g.members.includes(b.id)?g.charter:undefined,joined:g.members.includes(b.id),...counts(g.id)}));
      },[]),
    {...mk('create_group','write','新建群。默认把建群的同事本人加入；用户明确要求仅为别人建群时可排除自己。同名已有群请操作原群。',
      {title:'群名',charter:'群公告',members:memberList,includeSelf:{type:'boolean',description:'默认 true'}}, async (a,plan) => {
        const fresh = creation(a);
        if (plan.noChange && fresh.existing !== plan.existing)
          throw groupError('同名群已有变化，请重新核对。');
        if (fresh.existing) return fresh.existing;
        const id = s.createGroup(a.title,fresh.members,{creator:b.id,charter:a.charter});
        changed();
        return id;
      },['title','members']),prepare:creation},
    {...mk('update_group','write','按现有群 ID 改名、邀请、加入或退出。仅传成员增减量，保留原群和历史。',
      {group:'现有群 ID',title:'新群名',owner:'群主 ID',charter:'群公告',addMembers:memberList,removeMembers:memberList}, async (a,plan) => {
        if (plan.noChange) {
          const fresh = mutation(a,false);
          if (!fresh.noChange) throw groupError('群成员或名称已有变化，请重新核对。');
          return {id:a.group,title:fresh.title,members:fresh.members,changed:false};
        }
        find(a.group);
        management.updateGroup({id:a.group,title:plan.title,members:plan.members,owner:plan.owner,charter:plan.charter,expected:plan.expected},
          {fromCurrentGroup:a.group === ctx.chat && !ctx.nested});
        return {id:a.group,title:plan.title,members:plan.members};
      },['group']),prepare:a=>mutation(a,false)},
    {...mk('delete_group','write','在用户私聊中按 ID 删除指定群及其记录。两个同名群逐一核对，只删除用户确认的群。',
      {group:'要删除的群 ID'}, async (a,plan) => {
        if (JSON.stringify(mutation(a,true)) !== JSON.stringify(plan))
          throw groupError('群成员或群记录已有变化，请重新核对后删除。');
        await management.deleteGroup(a.group);
        return '已删除群 ' + a.group;
      }),prepare:a=>mutation(a,true)},
    {...mk('group_post','write','群交付。notifyMembers 只读评审；派单用 manage_task。',
      {group:'群 ID',text:'正文',file:'交付路径',files:{type:'array',items:{type:'string'}},notifyMembers:{type:'array',items:{type:'string'}},summarize:{type:'boolean'}}, async a => {
        const g = joined(a.group);
        if(typeof a.text!=='string' || !a.text.trim()) throw groupError('请输入群消息');
        let invited=[];
        const post=seq=>{
          invited=recipients(a);
          if(invited.length) teamOperations.notifyGroup(g.id,b.id,seq,invited,a.summarize);
        };
        const files=attachments(a);
        if (files.length) await work.postFiles(ctx,b.id,g.id,a.text,files,workspace,privateRequest,()=>{ctx.signal.throwIfAborted();joined(g.id);},post);
        else s.atomic(()=>post(s.append(g.id,b.id,a.text).lastInsertRowid));
        changed();
        if (!invited.length) return '已发布';
        const names=[...new Set(files.map(path=>basename(path)))];
        return '已发布到「'+g.title+'」，已安排'+people(invited)+'在群内回应。'+
          (names.length?'已共享：'+names.join('、')+'。':'')+'请直接向用户汇报，无需再调用 delegate_to_bot 或轮询。';
      },['group','text']),prepare:a=>({label:[joined(a.group).title,...attachments(a).map(path=>basename(path)),people(recipients(a))].filter(Boolean).join(' · ')})},
  ];
}
