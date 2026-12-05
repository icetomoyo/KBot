import {renameSync} from 'node:fs';
import {rm} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {dirname,join} from 'node:path';
import {botWorkspaceDirectory} from './path-policy.mjs';

export function chatManagement(s, active, changed, reset, beforeClear, lifecycle, clock, root) {
  const chat = (id) => s.one('SELECT * FROM chats WHERE id=?', id);
  function idle(id) {
    if (active.has(id)) throw Error('请先停止本对话的工作，结束后再操作');
  }
  function idleBot(id) {
    idle(id);
    if ([...active.values()].some(task=>task.participants.has(id)))
      throw Error('同事正在处理委托，请先结束当前工作');
  }
  function clear(id) {
    // Clearing history revokes the original audience. The local file may still exist.
    s.run(`INSERT OR IGNORE INTO retired_delivery_paths(path)
      SELECT path FROM files WHERE chat=?
      UNION ALL SELECT l.ref FROM messages m JOIN reply_links l USING(seq) WHERE m.chat=? AND l.kind='files'
      UNION ALL SELECT j.value FROM bot_work w,json_each(w.outputs) j WHERE w.chat=?`,id,id,id);
    beforeClear(id);
    s.run('DELETE FROM chat_read_state WHERE chat=?',id);
    s.run('DELETE FROM chat_drafts WHERE chat=?',id);
    s.run('UPDATE chats SET draftEpoch=draftEpoch+1 WHERE id=?',id);
    s.run('DELETE FROM assignment_usage WHERE work IN (SELECT id FROM bot_work WHERE chat=?)',id);
    for (const table of ['bot_work','messages','chat_checkpoints', 'tool_notes', 'delegations', 'files', 'inflight','queued_inputs'])
      s.run('DELETE FROM ' + table + ' WHERE chat=?', id);
  }
  // Called inside the same transaction that updates the room's membership.
  function nextOwner(room, ids, requested, archivedName) {
    if (requested !== undefined) {
      if (!ids.includes(requested)) throw Error('群主必须是所选成员');
      return requested;
    }
    if (ids.includes(room.owner)) return room.owner;
    const successor=ids.includes('kbot') ? 'kbot' : s.one(`SELECT j.value AS id FROM json_each(?) j
      LEFT JOIN messages m ON m.chat=? AND m.author=j.value
      GROUP BY j.key ORDER BY MAX(m.stamp) DESC,j.key LIMIT 1`,JSON.stringify(ids),room.id)?.id ?? null;
    if (room.owner) {
      const note=archivedName ? archivedName+' 已归档。' : '';
      s.append(room.id,'system',note+(successor
        ? '原群主已离开，群主已自动变更为 '+s.one('SELECT name FROM bots WHERE id=?',successor).name
        : '原群主已离开，群内暂无成员。'));
    }
    return successor;
  }
  function updateGroup({id,title,members,owner,charter,expected}, {fromCurrentGroup = false} = {}) {
    s.atomic(() => {
      const old = chat(id);
      if (old?.kind !== 'group') throw Error('请选择群聊');
      if (title===undefined) title=old.title;
      if (members===undefined) members=JSON.parse(old.members);
      if (charter===undefined) charter=old.charter;
      if (!Array.isArray(members) || typeof charter!=='string') throw Error('群成员或公告无效');
      // The active turn already chose its speakers. Additions take effect next turn.
      if (!fromCurrentGroup || JSON.parse(old.members).some(id => !members.includes(id))) idle(id);
      if (expected && (old.title !== expected.title || old.members !== JSON.stringify(expected.members) ||
          ['owner','charter'].some(key=>Object.hasOwn(expected,key) && old[key]!==expected[key])))
        throw Error('群设置刚刚发生了变化，请重新打开群成员后再保存。');
      const ids = [...new Set(members)];
      if (
        !title?.trim() || !ids.length ||
        ids.some(
          (b) =>
            !s.one('SELECT id FROM bots WHERE id=? AND id NOT IN (SELECT id FROM archived_bots)', b)
        )
      )
        throw Error('请选择有效群成员和群名');
      for (const removed of JSON.parse(old.members).filter((b) => !ids.includes(b))) {
        s.run("UPDATE duties SET enabled=0,state='已暂停' WHERE chat=? AND bot=?", id, removed);
        s.run('DELETE FROM suggestions WHERE chat=? AND bot=?', id, removed);
      }
      s.run('UPDATE chats SET title=?,members=?,owner=?,charter=? WHERE id=?',title.trim(),JSON.stringify(ids),nextOwner(old,ids,owner),charter.trim(),id);
      if (old.members !== JSON.stringify(ids)) s.run("UPDATE queued_inputs SET paused='群成员已变更' WHERE chat=?",id);
    });
    changed();
    return id;
  }
  const pinnedIds=()=>s.all('SELECT chat FROM pinned_chats ORDER BY position').map(row=>row.chat);
  const writePositions=ids=>ids.forEach((id,index)=>s.run('UPDATE pinned_chats SET position=? WHERE chat=?',index,id));
  return {
    updateGroup,
    setChatPinned({id,pinned,index}) {
      s.atomic(()=>{
        if (id==='kbot' || !chat(id) || typeof pinned!=='boolean' || s.one('SELECT 1 FROM archived_bots WHERE id=?',id))
          throw Error('请选择有效的同事私聊或群聊');
        const ids=pinnedIds(),current=ids.indexOf(id);
        if(current>=0) ids.splice(current,1);
        if(pinned) {
          if(current>=0 && index===undefined)return;
          if(index!==undefined && (!Number.isInteger(index) || index<0 || index>ids.length))
            throw Error('请选择有效的置顶位置');
          ids.splice(index ?? 0,0,id);
          s.run('INSERT OR IGNORE INTO pinned_chats(chat) VALUES(?)',id);
        } else s.run('DELETE FROM pinned_chats WHERE chat=?',id);
        writePositions(ids);
      });
      changed();
    },
    reorderPinnedChats(ids) {
      s.atomic(()=>{
        const present=new Set(pinnedIds());
        if(!Array.isArray(ids) || ids.length!==present.size || !ids.every(id=>present.delete(id)) || present.size)
          throw Error('置顶列表已变化，请重新排序');
        writePositions(ids);
      });
      changed();
    },
    clearChat(id) {
      if (!chat(id)) throw Error('找不到对话');
      if (s.one('SELECT 1 FROM archived_bots WHERE id=?',id)) throw Error('归档会话只读，请先恢复同事');
      idle(id);
      s.atomic(() => clear(id));
      changed();
      return reset({ chatId: id });
    },
    deleteGroup(id) {
      if (chat(id)?.kind !== 'group') throw Error('只能删除群聊');
      idle(id);
      s.atomic(() => {
        clear(id);
        s.run('DELETE FROM suggestions WHERE chat=?', id);
        s.run('DELETE FROM duties WHERE chat=?', id);
        s.run('DELETE FROM chats WHERE id=?', id);
      });
      changed();
      return reset({ chatId: id });
    },
    archiveBot(id) {
      if (id === 'kbot') throw Error('常驻主 Bot 不能归档');
      const peer=s.one('SELECT name FROM bots WHERE id=?',id);
      if (!peer) throw Error('找不到同事');
      idleBot(id);
      if(s.one('SELECT 1 FROM archived_bots WHERE id=?',id))return;
      s.atomic(() => {
        const groups=s.all("SELECT * FROM chats WHERE kind='group' AND EXISTS(SELECT 1 FROM json_each(members) WHERE value=?)",id);
        groups.forEach(g=>idle(g.id));
        s.run('INSERT INTO archived_bots(id,archivedAt,previousGroups) VALUES(?,?,?)', id, clock(),
          JSON.stringify(groups.map(({id,title})=>({id,title}))));
        s.run(`INSERT INTO archived_receipt_sessions(chat,session)
          SELECT chat,kodax_session_id FROM kodax_sessions WHERE chat=?`,id);
        s.run('DELETE FROM pinned_chats WHERE chat=?',id);
        for (const g of groups) {
          const remaining=JSON.parse(g.members).filter(b=>b!==id);
          s.run('UPDATE chats SET members=?,owner=? WHERE id=?',JSON.stringify(remaining),nextOwner(g,remaining,undefined,peer.name),g.id);
        }
        for (const g of groups) s.run("UPDATE queued_inputs SET paused='群成员已变更' WHERE chat=?",g.id);
        s.run("UPDATE duties SET enabled=0,state='已暂停' WHERE bot=?", id);
        s.run("DELETE FROM suggestions WHERE bot=? AND state='待决定'", id);
      });
      lifecycle?.(id,'archived');
      changed();
      return reset({ botId: id });
    },
    restoreBot(id) {
      const row=s.one(`SELECT b.name,a.previousGroups,
        (SELECT count(*) FROM duties WHERE bot=b.id AND enabled=0) AS pausedDutyCount
        FROM archived_bots a JOIN bots b ON b.id=a.id WHERE a.id=?`,id);
      if(!row)return;
      s.run('DELETE FROM archived_bots WHERE id=?', id);
      lifecycle?.(id,'restored');
      changed();
      return {id,name:row.name,pausedDutyCount:row.pausedDutyCount,previousGroups:JSON.parse(row.previousGroups)};
    },
    async deleteBot({id,deleteWorkspace=false}) {
      if(id==='kbot') throw Error('常驻主 Bot 不能删除');
      idleBot(id);
      const peer=s.one('SELECT b.name FROM bots b JOIN archived_bots a ON a.id=b.id WHERE b.id=?',id);
      if(!peer) throw Error('只能永久删除已归档的同事');
      if(typeof deleteWorkspace!=='boolean') throw Error('请选择是否清理工作区');
      const workspace=deleteWorkspace && botWorkspaceDirectory(root,id);
      if(s.one(`SELECT 1 FROM bot_work WHERE (bot=? OR requester=?) AND state IN ('进行中','排队中','待补件')
        UNION ALL SELECT 1 FROM delegations WHERE (owner=? OR helper=?) AND status='进行中' LIMIT 1`,id,id,id,id))
        throw Error('同事还有未结束的工作或委托，请先恢复并结束工作');
      const sessionId=s.sessionBinding(id,id)?.get();
      s.atomic(()=>{
        clear(id);
        s.run('DELETE FROM branch_edits WHERE chat=?',id);
        s.run('DELETE FROM goals WHERE chat_id=? OR bot_id=?',id,id);
        s.run('DELETE FROM duties WHERE chat=? OR bot=?',id,id);
        s.run('DELETE FROM suggestions WHERE chat=? OR bot=?',id,id);
        s.run('DELETE FROM bot_memories WHERE bot=?',id);
        s.run('DELETE FROM settings WHERE k IN (?,?,?)','enabledSkills:'+id,'disabledSkills:'+id,'enabledMcp:'+id);
        s.run('INSERT INTO deleted_bots(id,name,deletedAt) VALUES(?,?,?)',id,peer.name,clock());
        s.run('DELETE FROM archived_bots WHERE id=?',id);
        s.run('DELETE FROM chats WHERE id=?',id);
        s.run('DELETE FROM bots WHERE id=?',id);
      });
      changed();
      const result={id,name:peer.name,workspaceDeleted:false};
      const warnings=[];
      if(workspace) {
        let target=workspace;
        try {
          if(botWorkspaceDirectory(root,id)!==workspace) throw Error('目录已发生变化');
          // Detach the verified directory from its writable parent before the asynchronous removal.
          const detached=join(dirname(dirname(workspace)),'.deleted-workspace-'+randomUUID());
          renameSync(workspace,detached);
          target=detached;
          await rm(target,{recursive:true});
          result.workspaceDeleted=true;
        } catch(error){warnings.push('工作区清理未完成（'+target+'）：'+error.message);}
      }
      try { await reset({botId:id},sessionId); }
      catch(error){warnings.push('引擎会话清理失败：'+error.message);}
      if(warnings.length) result.warning=warnings.join('。');
      return result;
    },
  };
}
