import {isAbsolute} from 'node:path';
const imageBudget=4*1024*1024;

export function chatRedactor(redact,privatePaths) {
  return function safeText(text) {
    let safe=redact(text)
      .replace(/\b(Bearer|Basic)\s+[^\s,;]+/gi,'$1 [已隐藏]')
      .replace(/\b(?:sk-[\w-]{12,}|gh[pousr]_[\w-]{12,}|github_pat_[\w-]{12,})\b/g,'[已隐藏]')
      .replace(/((?:api[_-]?key|access[_-]?token|refresh[_-]?token|password|client[_-]?secret)\s*["']?\s*[:=]\s*)("(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*'|[^\s"',;&}]+)/gi,
        (_match,key,value)=>key+(/^["']/.test(value)?value[0]+'[已隐藏]'+value[0]:'[已隐藏]'));
    for(const path of privatePaths) safe=safe.replaceAll(path,'[本机路径]').replaceAll(path.replaceAll('\\','/'),'[本机路径]');
    return safe;
  };
}

export function chatState(s,changed,publicText,safeText,clock) {
  function preview(text) {
    return Array.from(publicText(safeText(text)).replace(/\s+/g,' ').trim()).slice(0,60).join('');
  }
  function rows() {
    return s.all(`SELECT c.*,p.chat IS NOT NULL AS pinned,p.position AS pinPosition,
      m.stamp AS lastMessageAt,m.body,COALESCE(r.markedUnread,0) AS markedUnread,
      COALESCE(d.preview,'') AS draftPreview,
      (SELECT COUNT(*) FROM visible_messages v WHERE v.chat=c.id AND v.seq>COALESCE(r.lastReadSeq,0)
        AND v.author<>'user') AS unreadCount
      FROM chats c LEFT JOIN pinned_chats p ON p.chat=c.id
      LEFT JOIN chat_read_state r ON r.chat=c.id
      LEFT JOIN chat_drafts d ON d.chat=c.id
      LEFT JOIN visible_messages m ON m.seq=(SELECT seq FROM visible_messages WHERE chat=c.id ORDER BY stamp DESC,seq DESC LIMIT 1)
      WHERE c.id NOT IN (SELECT id FROM archived_bots)
      ORDER BY pinned DESC,p.position ASC,CASE WHEN p.chat IS NOT NULL THEN c.rowid END DESC,m.stamp DESC,m.seq DESC,c.rowid DESC`)
      .map(({body,...c})=>({...c,pinned:!!c.pinned,markedUnread:!!c.markedUnread,
        members:JSON.parse(c.members),hasDraft:!!c.draftPreview,draftPreview:preview(c.draftPreview),lastMessagePreview:preview(body)}));
  }
  function draft(chat,knownEpoch) {
    const d=s.one(`SELECT d.parts,d.speaker,d.omittedImages FROM chat_drafts d JOIN chats c ON c.id=d.chat
      WHERE d.chat=? AND c.draftEpoch IS NOT ?`,chat,knownEpoch??null);
    return d?{[chat]:{...d,parts:JSON.parse(d.parts)}}:{};
  }
  function saveDraft({chat,parts,speaker='',epoch}) {
    const c=s.one('SELECT kind,members,draftEpoch FROM chats WHERE id=? AND id NOT IN (SELECT id FROM archived_bots)',chat);
    if(!c || (epoch!==undefined && epoch!==c.draftEpoch))return false;
    if(!Array.isArray(parts))throw Error('草稿内容无效');
    if(c.kind!=='group' || !JSON.parse(c.members).includes(speaker))speaker='';
    const saved=[];
    let imageBytes=0,omittedImages=0;
    for(const p of parts){
      if(typeof p==='string'){saved.push(safeText(p));continue;}
      if(!['file','folder','bot','all','mcp','skill','image'].includes(p?.kind) || typeof p.value!=='string')
        throw Error('草稿引用无效');
      const ref={kind:p.kind,value:safeText(p.value),label:safeText(p.label??p.value)};
      if(p.kind==='file' && typeof p.documentType==='string')ref.documentType=safeText(p.documentType);
      if(p.kind==='image'){
        if(typeof p.data!=='string' || typeof p.thumb!=='string')throw Error('草稿图片无效');
        const size=Buffer.byteLength(p.data)+Buffer.byteLength(p.thumb);
        if(imageBytes+size>imageBudget){omittedImages++;continue;}
        if(!/^iVBORw0KGg[A-Za-z0-9+/]*={0,2}$/.test(p.data) ||
          !/^data:image\/jpeg;base64,[A-Za-z0-9+/=]{1,48000}$/.test(p.thumb))throw Error('草稿图片无效');
        imageBytes+=size;
        ref.data=p.data;
        ref.thumb=p.thumb;
        if(typeof p.sourcePath==='string' && isAbsolute(p.sourcePath) && safeText(p.sourcePath)===p.sourcePath)
          ref.sourcePath=p.sourcePath;
      }
      saved.push(ref);
    }
    const summary=preview(saved.map(p=>typeof p==='string'?p:p.label).join(' ')) || (omittedImages?'图片超出草稿上限':'');
    if(!summary && !speaker)s.run('DELETE FROM chat_drafts WHERE chat=?',chat);
    else s.run(`INSERT INTO chat_drafts(chat,parts,speaker,updatedAt,preview,omittedImages) VALUES(?,?,?,?,?,?)
      ON CONFLICT(chat) DO UPDATE SET parts=excluded.parts,speaker=excluded.speaker,updatedAt=excluded.updatedAt,
      preview=excluded.preview,omittedImages=excluded.omittedImages`,chat,JSON.stringify(saved),speaker,clock(),summary,omittedImages);
    changed();
    return true;
  }
  function sent(chat) {
    s.run('DELETE FROM chat_drafts WHERE chat=?',chat);
    s.run('UPDATE chats SET draftEpoch=draftEpoch+1 WHERE id=?',chat);
    writeRead({chat});
  }
  function writeRead({chat,unread=false,seq}) {
    if(!s.one('SELECT 1 FROM chats WHERE id=?',chat))throw Error('找不到对话');
    if(seq!==undefined && (!Number.isSafeInteger(seq) || seq<0))throw Error('已读消息位置无效');
    const latest=unread?0:s.one('SELECT COALESCE(MAX(seq),0) AS seq FROM visible_messages WHERE chat=?',chat).seq;
    s.run(`INSERT INTO chat_read_state(chat,lastReadSeq,markedUnread) VALUES(?,?,?)
      ON CONFLICT(chat) DO UPDATE SET lastReadSeq=MAX(lastReadSeq,excluded.lastReadSeq),
      markedUnread=excluded.markedUnread`,chat,Math.min(seq??latest,latest),Number(unread));
  }
  return {rows,markChatRead(request){writeRead(request);changed();},saveDraft,draft,sent};
}
