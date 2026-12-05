export function chatManagement(s, active, changed, reset, beforeClear, lifecycle) {
  const chat = (id) => s.one('SELECT * FROM chats WHERE id=?', id);
  function idle(id) {
    if (active.has(id)) throw Error('请先停止本对话的工作，结束后再操作');
  }
  function clear(id) {
    beforeClear(id);
    for (const table of ['bot_work','messages','chat_checkpoints', 'tool_notes', 'delegations', 'files', 'inflight','queued_inputs'])
      s.run('DELETE FROM ' + table + ' WHERE chat=?', id);
  }
  function updateGroup({ id, title, members, expected }, {fromCurrentGroup = false} = {}) {
    const old = chat(id);
    if (old?.kind !== 'group') throw Error('请选择群聊');
    // The active turn already chose its speakers. Additions take effect next turn.
    if (!fromCurrentGroup || JSON.parse(old.members).some(id => !members.includes(id))) idle(id);
    if (expected && (old.title !== expected.title || old.members !== JSON.stringify(expected.members)))
      throw Error('群名或成员刚刚发生了变化，请重新打开群成员后再保存。');
    const ids = [...new Set(members)];
    if (
      !title?.trim() ||
      !ids.length ||
      ids.some(
        (b) =>
          !s.one('SELECT id FROM bots WHERE id=? AND id NOT IN (SELECT id FROM archived_bots)', b)
      )
    )
      throw Error('请选择有效群成员和群名');
    s.atomic(() => {
      for (const removed of JSON.parse(old.members).filter((b) => !ids.includes(b))) {
        s.run("UPDATE duties SET enabled=0,state='已暂停' WHERE chat=? AND bot=?", id, removed);
        s.run('DELETE FROM suggestions WHERE chat=? AND bot=?', id, removed);
      }
      s.run('UPDATE chats SET title=?,members=? WHERE id=?', title.trim(), JSON.stringify(ids), id);
      if (old.members !== JSON.stringify(ids)) s.run("UPDATE queued_inputs SET paused='群成员已变更' WHERE chat=?",id);
    });
    changed();
    return id;
  }
  return {
    updateGroup,
    setChatPinned({id,pinned}) {
      if (id==='kbot' || !chat(id) || typeof pinned!=='boolean' || s.one('SELECT 1 FROM archived_bots WHERE id=?',id))
        throw Error('请选择有效的同事私聊或群聊');
      if (pinned) s.run('INSERT OR IGNORE INTO pinned_chats(chat) VALUES(?)',id);
      else s.run('DELETE FROM pinned_chats WHERE chat=?',id);
      changed();
    },
    clearChat(id) {
      if (!chat(id)) throw Error('找不到对话');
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
      if (!s.one('SELECT id FROM bots WHERE id=?', id)) throw Error('找不到同事');
      const groups = s
        .all("SELECT * FROM chats WHERE kind='group'")
        .filter((g) => JSON.parse(g.members).includes(id));
      idle(id);
      groups.forEach((g) => idle(g.id));
      if ([...active.values()].some((a) => a.participants.has(id)))
        throw Error('同事正在处理委托，请先结束当前工作');
      if(s.one('SELECT 1 FROM archived_bots WHERE id=?',id))return;
      s.atomic(() => {
        s.run('INSERT OR IGNORE INTO archived_bots VALUES(?)', id);
        for (const g of groups)
          s.run(
            'UPDATE chats SET members=? WHERE id=?',
            JSON.stringify(JSON.parse(g.members).filter((b) => b !== id)),
            g.id
          );
        for (const g of groups) s.run("UPDATE queued_inputs SET paused='群成员已变更' WHERE chat=?",g.id);
        s.run("UPDATE duties SET enabled=0,state='已暂停' WHERE bot=?", id);
        s.run("DELETE FROM suggestions WHERE bot=? AND state='待决定'", id);
      });
      lifecycle?.(id,'archived');
      changed();
      return reset({ botId: id });
    },
    restoreBot(id) {
      if(!s.run('DELETE FROM archived_bots WHERE id=?', id).changes)return;
      lifecycle?.(id,'restored');
      changed();
    },
  };
}
