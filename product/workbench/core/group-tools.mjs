import { basename } from 'node:path';

const memberList = { type: 'array', items: { type: 'string' }, description: '具名同事的 ID' };
// Only fixed, public diagnostics carry this code across an engine boundary.
const groupError = message => Object.assign(Error(message), {code:'E_GROUP_ACTION'});
const titleKey = title => title.trim().normalize('NFKC').toLowerCase();

export function groupTools({mk,s,b,ctx,management,bot,work,changed}) {
  const privateRequest = ctx.chat === b.id && !ctx.nested && !ctx.assignment && !ctx.duty;
  const groups = () => s.all("SELECT id,title,members FROM chats WHERE kind='group'")
    .map(g => ({...g,members:JSON.parse(g.members)}));
  function counts(id) {
    return s.one(`SELECT count(*) AS messages, max(seq) AS latestMessage,
      (SELECT count(*) FROM duties WHERE chat=?) AS duties FROM messages WHERE chat=?`,id,id);
  }
  function find(id) {
    const g = groups().find(group => group.id === id);
    if (!g || (!privateRequest && (!g.members.includes(b.id) || ctx.chat !== id)))
      throw groupError('当前会话不能管理该群。请在本人与用户的私聊中查找并核对原群 ID。');
    return g;
  }
  function joined(id) {
    const g = groups().find(row => row.id === id && row.members.includes(b.id));
    if (!g) throw groupError('未加入此群。请在用户私聊里核对原群并用 update_group 加入。');
    return g;
  }
  function people(ids) { return ids.map(id => bot(id)?.name || id).join('、'); }
  function creation(a) {
    if (!Array.isArray(a.members) || !a.title?.trim()) throw groupError('请指定群名和成员列表。');
    const members = [...new Set(a.includeSelf === false ? a.members.filter(id => id !== b.id) : [...a.members,b.id])];
    if (!members.length || members.some(id=>!bot(id))) throw groupError('请选择有效群成员。');
    const matches = groups().filter(g => titleKey(g.title) === titleKey(a.title));
    if (matches.length) {
      const [g] = matches;
      if (matches.length === 1 && (privateRequest || g.members.includes(b.id)) &&
          g.members.length === members.length && members.every(id => g.members.includes(id))) return {existing:g.id,noChange:true,label:g.title};
      throw groupError('已有同名群。请用 list_groups 核对原群 ID 和成员，用 update_group 修改原群。');
    }
    return {members,label:a.title + ' · 成员：' + people(members)};
  }
  function mutation(a, deletion) {
    if (deletion && !privateRequest) throw groupError('删除群聊请在与用户的私聊中办理。');
    const g = find(a.group);
    const expected = {title:g.title,members:g.members};
    const identity = g.title + '（' + g.id + '）';
    if (deletion) {
      const stats = counts(g.id);
      return {expected,stats,confirm:true,label:identity + ' · 成员：' + people(g.members) +
        ' · 将删除 ' + stats.messages + ' 条消息、' + stats.duties + ' 项职责及群工作记录'};
    }
    const add = a.addMembers ?? [], remove = a.removeMembers ?? [];
    if (![add,remove].every(Array.isArray) || add.some(id => remove.includes(id)))
      throw groupError('请分别指定要增加和移除的成员。');
    if (!add.length && !remove.length && a.title === undefined) throw groupError('请指定要改的群名或成员。');
    const members = [...new Set([...g.members.filter(id => !remove.includes(id)), ...add])];
    const title = (a.title ?? g.title).trim();
    if (!title || !members.length || members.some(id => !bot(id))) throw groupError('群名和有效成员不能为空。');
    const noChange = title === g.title && members.length === g.members.length && members.every((id,i)=>id===g.members[i]);
    return {expected,title,members,noChange,
      label:identity + ' → ' + title + ' · 成员：' + people(members)};
  }
  return [
    mk('list_groups','internal','查询群 ID、名称、成员和记录数。默认只列本人加入的群；用户私聊可用 workspace 范围查找已有群，目录不含消息正文。',
      {scope:{type:'string',enum:['joined','workspace']},query:'按群名筛选'}, async a => {
        if (a.scope === 'workspace' && !privateRequest) throw groupError('全工作台群目录仅在与用户的私聊中可查。');
        return groups().filter(g => (a.scope === 'workspace' || g.members.includes(b.id)) &&
          (!a.query || titleKey(g.title).includes(titleKey(a.query))))
          .map(g => ({...g,joined:g.members.includes(b.id),...counts(g.id)}));
      },[]),
    {...mk('create_group','write','新建群。默认把建群的同事本人加入；用户明确要求仅为别人建群时可排除自己。同名已有群请操作原群。',
      {title:'群名',members:memberList,includeSelf:{type:'boolean',description:'默认 true'}}, async (a,plan) => {
        const fresh = creation(a);
        if (plan.noChange && fresh.existing !== plan.existing)
          throw groupError('同名群已有变化，请重新核对。');
        if (fresh.existing) return fresh.existing;
        const id = s.createGroup(a.title,fresh.members);
        changed();
        return id;
      },['title','members']),prepare:creation},
    {...mk('update_group','write','按现有群 ID 改名、邀请、加入或退出。仅传成员增减量，保留原群和历史。',
      {group:'现有群 ID',title:'新群名',addMembers:memberList,removeMembers:memberList}, async (a,plan) => {
        if (plan.noChange) {
          const fresh = mutation(a,false);
          if (!fresh.noChange) throw groupError('群成员或名称已有变化，请重新核对。');
          return {id:a.group,title:fresh.title,members:fresh.members,changed:false};
        }
        find(a.group);
        management.updateGroup({id:a.group,title:plan.title,members:plan.members,expected:plan.expected},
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
    {...mk('group_post','write','以本人身份给已加入的群发消息。用户要求转发文件时，file 传本会话交付索引中的路径，群收到当前版本的附件。仅投递消息。',
      {group:'群 ID',text:'正文',file:'可选，用户指定的本会话交付文件路径'}, async a => {
        const g = joined(a.group);
        if (a.file) await work.postFile(ctx,b.id,g.id,a.text,a.file,()=>{ctx.signal.throwIfAborted();joined(g.id);});
        else s.append(g.id,b.id,a.text);
        changed();
        return '已发布';
      },['group','text']),prepare:a=>({label:[joined(a.group).title,a.file && basename(a.file)].filter(Boolean).join(' · ')})},
  ];
}
