import {relative,sep,win32} from 'node:path';
import {foldedNoteIds,processSummary,progressForReplies} from './work-summary.mjs';

const stamp=time=>new Date(time).toISOString();
const referenceNames={file:'文件',folder:'目录',image:'图片',mcp:'MCP',skill:'技能'};

function displayPath(value,root) {
  const local=relative(root,value).split(sep).join('/');
  const workspace=/^bots\/[^/]+\/workspace\/(.+)$/.exec(local);
  return workspace ? workspace[1] : win32.basename(value);
}

function reference(part,root) {
  if(typeof part==='string')return part;
  const name=part.label || part.value || '';
  if(part.kind==='bot' || part.kind==='all')return '@'+name;
  if(part.kind==='file' || part.kind==='folder')return '〔'+referenceNames[part.kind]+' · '+displayPath(part.value,root)+'〕';
  if(part.kind==='image')return '〔图片 · '+win32.basename(name)+'〕';
  return '〔'+(referenceNames[part.kind] || '引用')+' · '+name+'〕';
}

// Cover quoted local paths with spaces and children of already-masked private directories.
const quotedPath=/(["'\x60])(?:[a-z]:[\\/]|\\\\|\/(?!\/)|file:\/\/|\[本机路径\][\\/])[^\r\n]*?\1/gi;
const webLinks=/(https?:\/\/[^\s<>"'\x60），。；]+)/gi;
const pathStart=/(?:file:\/\/|[a-z]:[\\/]|\\\\|\[本机路径\][\\/]|(?<![\p{L}\p{N}_/])\/(?=[^/\s]+\/))/u;
const pathChars=/[^\r\n<>"'\x60()[\]），。；：、,;]*/;
// An extension gives an unquoted filename a natural end, including after spaces in its name.
const localPath=new RegExp(pathStart.source+'(?:'+pathChars.source+'?\\.[a-z0-9]{1,12}(?=\\s|$)|'+pathChars.source+')','giu');
function sharedText(value,safeText) {
  return safeText(value)
    .replace(quotedPath,(_path,quote)=>quote+'[本机路径]'+quote)
    .split(webLinks).map((part,index)=>index%2
      ? part.replace(/^(https?:\/\/)[^/?#]*@/i,'$1').replace(/([?&](?:token|secret|key)=)[^&#)\s]*/gi,'$1[已隐藏]')
      : part.replace(localPath,'[本机路径]')).join('');
}

export function chatExport(s,safeText,clock,root) {
  return function exportChat({chat,includeWorklog=false}) {
    const room=s.one('SELECT * FROM chats WHERE id=?',chat);
    if(!room)throw Error('找不到对话');
    const names=new Map(s.all('SELECT id,name FROM deleted_bots UNION ALL SELECT id,name FROM bots').map(b=>[b.id,b.name]));
    const author=id=>names.get(id) || ({user:'你',system:'工作台'})[id] || id;
    const messages=s.all('SELECT m.seq,m.author,m.body,m.stamp,p.layout FROM visible_messages m LEFT JOIN message_parts p USING(seq) WHERE m.chat=? ORDER BY m.seq',chat);
    const links=s.all(`SELECT l.seq,l.kind,CASE WHEN l.kind IN ('activity','progress','files') THEN l.ref END AS ref
      FROM reply_links l JOIN visible_messages m USING(seq) WHERE m.chat=?`,chat);
    const progress=progressForReplies(room,messages,links);
    const folded=foldedNoteIds(progress.values());
    const activity=new Map(links.filter(l=>l.kind==='activity').map(l=>[l.seq,JSON.parse(l.ref)]));
    const files=new Map();
    for(const {seq,kind,ref} of links)if(kind==='files') {
      if(!files.has(seq))files.set(seq,[]);
      files.get(seq).push(displayPath(ref,root));
    }
    const topics=s.all("SELECT cutoffSeq,createdAt FROM chat_checkpoints WHERE chat=? AND kind='new_topic' ORDER BY cutoffSeq,createdAt",chat);
    const now=stamp(clock());
    const lines=['# '+room.title,'','类型：'+(room.kind==='group'?'群聊':'私聊'),
      '成员：'+['你',...JSON.parse(room.members).map(author)].join('、'),'导出时间：'+now,''];
    let nextTopic=0;
    function insertTopics(before) {
      while(nextTopic<topics.length && topics[nextTopic].cutoffSeq<before) {
        lines.push('---','','## 新话题 · '+stamp(topics[nextTopic++].createdAt),'');
      }
    }
    for(const m of messages) {
      if(folded.has(m.seq))continue;
      insertTopics(m.seq);
      const body=m.author==='user' && m.layout ? JSON.parse(m.layout).map(part=>reference(part,root)).join('') : m.body;
      lines.push('### '+author(m.author)+' · '+stamp(m.stamp),'',body,'');
      if(files.has(m.seq))lines.push('交付文件：'+files.get(m.seq).join('、'),'');
      if(includeWorklog===true) {
        const summary=processSummary(progress.get(m.seq),activity.get(m.seq));
        if(summary)lines.push('> 工作过程：'+summary,'');
      }
    }
    insertTopics(Infinity);
    const title=sharedText(room.title,safeText).replace(/[<>:"/\\|?*\x00-\x1f]/g,'_').slice(0,80).trim()
      .replace(/^\.+/,'').replace(/^(con|prn|aux|nul|com[1-9]|lpt[1-9])\./i,'_$&') || '会话';
    return {suggestedName:title+'-'+now.slice(0,10)+'.md',markdown:sharedText(lines.join('\n'),safeText)};
  };
}
