import {basename,extname} from 'node:path';
import {deliveryInfo,fileOutline} from './bot-work.mjs';

const count = (value,defaultLimit) => Number.isInteger(value) ? Math.max(1,Math.min(100,value)) : defaultLimit;
const keyword = value => typeof value==='string' ? value.trim().slice(0,256) : '';

// Only the desktop user sees the cross-chat index. Model tools apply their own chat audience.
export function desktopSearch(s,guard,redact) {
  function searchMessages({query,chatId=null,botId=null,limit}={}) {
    const term=keyword(query);
    if (!term) return [];
    const pattern='%'+term.replace(/[\\%_]/g,c=>'\\'+c)+'%';
    const hits=[];
    const sql=`SELECT m.chat,c.title AS chatTitle,m.seq,m.author,COALESCE(b.name,d.name,
        CASE m.author WHEN 'user' THEN '你' WHEN 'system' THEN '工作台' ELSE m.author END) AS authorName,m.stamp,m.body
      FROM visible_messages m JOIN chats c ON c.id=m.chat LEFT JOIN bots b ON b.id=m.author LEFT JOIN deleted_bots d ON d.id=m.author
      WHERE m.body LIKE ? ESCAPE '\\' AND (m.author<>'system' OR length(m.body)<=4096)
        AND (? IS NULL OR m.chat=?) AND (? IS NULL OR m.author=?) ORDER BY m.stamp DESC,m.seq DESC`;
    for(const {body,chatTitle,authorName,...row} of s.db.prepare(sql).iterate(pattern,chatId,chatId,botId,botId)) {
      // Mask the full body first: slicing through a credential could otherwise expose fragments.
      const text=redact(body), at=text.toLowerCase().indexOf(term.toLowerCase());
      if(at<0) continue;
      const end=at+term.length+40;
      hits.push({...row,chatTitle:redact(chatTitle),authorName:redact(authorName),
        snippet:(at>40?'…':'')+text.slice(Math.max(0,at-40),end)+(end<text.length?'…':'')});
      if(hits.length===count(limit,30)) break;
    }
    return hits;
  }
  function listDeliverables({query,botId=null,ext,limit}={}) {
    const term=keyword(query).toLowerCase(), filter=keyword(ext).toLowerCase().replace(/^\./,'');
    const sql=`WITH records AS (
      SELECT chat,bot,path,stamp,topic,summary FROM team_outputs
      UNION ALL SELECT w.chat,w.bot,f.value,COALESCE(w.ended,w.started),w.topic,w.summary
        FROM bot_work w JOIN chats c ON w.chat=c.id,json_each(w.outputs) f WHERE w.origin='delegation' AND c.kind='group'
      UNION ALL SELECT f.chat,NULL,f.path,NULL,'','' FROM files f
    ) SELECT r.*,c.title AS chatTitle,COALESCE(b.name,d.name) AS botName FROM records r JOIN chats c ON r.chat=c.id
      LEFT JOIN bots b ON b.id=r.bot LEFT JOIN deleted_bots d ON d.id=r.bot WHERE (? IS NULL OR r.bot=?) ORDER BY r.stamp DESC,r.path`;
    const hits=[],seen=new Set();
    for(const row of s.db.prepare(sql).iterate(botId,botId)) {
      const name=basename(row.path), suffix=extname(name).toLowerCase();
      if(filter && suffix!=='.'+filter) continue;
      const info=deliveryInfo(row.path,guard,redact);
      if(!info) continue;
      const key=process.platform==='win32'?info.canonical.toLowerCase():info.canonical;
      if(seen.has(key)) continue;
      const outline=fileOutline(row.path,guard,redact),topic=redact(row.topic).slice(0,200),summary=redact(row.summary).slice(0,300);
      if(term && ![name,topic,summary,outline].some(v=>v.toLowerCase().includes(term))) continue;
      seen.add(key);
      hits.push({...row,name,ext:suffix,size:info.size,topic,summary,outline,
        chatTitle:redact(row.chatTitle),botName:row.botName ? redact(row.botName) : null});
      if(hits.length===count(limit,50)) break;
    }
    return hits;
  }
  function validateDelivery({chat=null,path}={}) {
    const record=typeof path==='string' && s.one(`SELECT 1 FROM (
      SELECT chat FROM files WHERE path=?
      UNION ALL SELECT m.chat FROM reply_links l JOIN messages m ON m.seq=l.seq WHERE l.kind='files' AND l.ref=?
      UNION ALL SELECT w.chat FROM bot_work w,json_each(w.outputs) f WHERE f.value=?
    ) WHERE (? IS NULL OR chat=?) LIMIT 1`,path,path,path,chat,chat);
    const info=record && deliveryInfo(path,guard,redact);
    if(!info) throw Error('交付文件不可用，请选择当前会话已登记且可读的文件。');
    return info.canonical;
  }
  return {searchMessages,listDeliverables,validateDelivery};
}
