import { mkdir, readdir } from 'node:fs/promises';
import { join, normalize, relative } from 'node:path';
import { setImmediate as yieldToHost } from 'node:timers/promises';
import { deliveryInfo } from './bot-work.mjs';

import { internalWorkspaceName, localWorkspaceFile } from './path-policy.mjs';

// A private chat can browse the named Bot's workspace. A group only sees files
// already shared with that chat. Browsing never creates a work or a reply link.
export function conversationFiles(store, root, guard, redact) {
  function workspaceFor(chat) {
    if (typeof chat !== 'string' || !store.one(
      "SELECT 1 FROM chats JOIN bots USING(id) WHERE id=? AND kind='direct'",chat
    )) return null;
    return join(root,'bots',chat,'workspace');
  }
  const localFile=(workspace,path)=>localWorkspaceFile(workspace,path,guard,redact);
  async function openDirectory(chat) {
    const workspace=workspaceFor(chat);
    if (!workspace || store.one('SELECT 1 FROM archived_bots WHERE id=?',chat))
      throw Error('请从当前 Bot 的私聊打开工作目录');
    function checkedDirectory() {
      const dir=guard(workspace);
      if (relative(workspace,dir)!=='') throw Error('Bot 工作目录指向了其他位置');
      return dir;
    }
    await mkdir(checkedDirectory(),{recursive:true});
    return checkedDirectory();
  }
  async function list(chat) {
    const workspace = workspaceFor(chat), directories = workspace ? [workspace] : [];
    const files = new Map();
    const key = path => process.platform==='win32' ? normalize(path).toLowerCase() : path;
    let visited = 0;
    while (directories.length) {
      const dir = directories.pop();
      let entries;
      try {
        if (relative(dir,guard(dir))!=='') continue;
        entries = await readdir(dir,{withFileTypes:true});
      } catch (err) {
        if (['ENOENT','ENOTDIR','EPERM','EACCES','E_PRIVATE_PATH','E_PATH_ALIAS'].includes(err.code)) continue;
        throw err;
      }
      for (const entry of entries) {
        if (++visited % 32 === 0) await yieldToHost();
        if (internalWorkspaceName(entry.name)) continue;
        const path = join(dir,entry.name);
        if (entry.isDirectory()) directories.push(path);
        if (entry.isFile()) {
          const row = localFile(workspace,path);
          if (row) files.set(key(path),row);
        }
      }
    }
    const recorded = store.all(`SELECT path FROM files WHERE chat=?
      UNION SELECT l.ref FROM reply_links l JOIN visible_messages m ON m.seq=l.seq WHERE m.chat=? AND l.kind='files'`,chat,chat);
    for (const {path} of recorded) {
      if (++visited % 32 === 0) await yieldToHost();
      if (files.has(key(path))) continue;
      const info = deliveryInfo(path,guard,redact);
      if (info) files.set(key(path),{path,modified:info.modified});
    }
    return [...files.values()].sort((a,b)=>b.modified-a.modified || a.path.localeCompare(b.path));
  }
  return {list,openDirectory,resolveFile:(chat,path)=>localFile(workspaceFor(chat),path)?.path};
}
