import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, open, readdir, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { parseOfficeXml } from './document-ooxml.mjs';
import { parseTextDocument } from './document-text.mjs';

const formats=new Set(['.docx','.pptx','.xlsx','.csv','.tsv','.pdf']);
export const isOfficeDocument=path=>typeof path==='string' && formats.has(extname(path).toLowerCase());
const fileLimit=30*1024*1024, cacheLimit=20*1024*1024, outputLimit=16000;
const invalid=message=>Object.assign(Error(message),{code:'E_DOC_PARSE'});
const identity=s=>[s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs].join(':');
async function boundedRead(fd,size) {
  const data=Buffer.alloc(Number(size));
  let at=0;
  while(at<data.length) {
    const {bytesRead}=await fd.read(data,at,data.length-at,at);
    if(!bytesRead) throw invalid('文件在读取期间发生变化，请重新选择。');
    at+=bytesRead;
  }
  return data;
}
function integer(value,defaultValue,min,max) {
  if(value===undefined) return defaultValue;
  if(!Number.isSafeInteger(value) || value<min || value>max) throw invalid('页码、工作表或读取范围无效。');
  return value;
}
function letter(n) {
  let s='';
  for(n++;n;n=Math.floor((n-1)/26)) s=String.fromCharCode(65+(n-1)%26)+s;
  return s;
}
function select(data,ext,opts) {
  let text,details,more;
  if(data.pages) {
    const totalPages=data.pages.length;
    const start=integer(opts.pageStart,1,1,totalPages), end=integer(opts.pageEnd,Math.min(start+2,totalPages),start,totalPages);
    text=data.pages.slice(start-1,end).map((s,i)=>ext==='.docx'?s:'## 第 '+(start+i)+' 页\n\n'+s).join('\n\n');
    more=end<totalPages;
    details={totalPages,pageStart:start,pageEnd:end};
  } else {
    const sheet=opts.sheet===undefined ? data.sheets[0] : typeof opts.sheet==='number'
      ? data.sheets[opts.sheet-1] : data.sheets.find(s=>s.name===opts.sheet);
    if(!sheet) throw invalid('找不到指定工作表。可先不传 sheet 查看工作表名称。');
    const totalRows=sheet.totalRows ?? sheet.rows.length;
    const totalColumns=sheet.totalColumns ?? sheet.rows.reduce((n,r)=>Math.max(n,r?.length || 0),0);
    const offset=integer(opts.offset,0,0,Math.max(0,totalRows-1));
    const limit=integer(opts.limit,200,1,200);
    const rows=sheet.rows.slice(offset,offset+limit);
    const visibleColumns=rows.reduce((n,r)=>Math.max(n,r?.length || 0),0);
    const clean=v=>String(v ?? '').replaceAll('|','\\|').replace(/\r?\n/g,' ');
    const line=r=>'| '+r.join(' | ')+' |';
    const headers=Array.from({length:visibleColumns},(_,i)=>letter(i));
    const range=rows.length?'，当前第 '+(offset+1)+'–'+(offset+rows.length)+' 行':'';
    text='## '+sheet.name+'\n\n共 '+totalRows+' 行、'+totalColumns+' 列'+range+'。\n\n'+
      (rows.length?[line(['行',...headers]),line(Array(visibleColumns+1).fill('---')),
        ...rows.map((r,i)=>line([offset+i+1,...(r || []).map(clean)]))].join('\n'):'');
    more=offset+rows.length<totalRows;
    details={sheets:data.sheets.map(s=>s.name),sheet:sheet.name,totalRows,totalColumns,offset,nextOffset:more?offset+rows.length:null};
  }
  const textOffset=integer(opts.textOffset,0,0,Math.max(0,text.length-1));
  const nextTextOffset=textOffset+outputLimit<text.length ? textOffset+outputLimit : null;
  return {...details,text:text.slice(textOffset,textOffset+outputLimit),more:!!nextTextOffset || more,nextTextOffset};
}
async function cachedFile(path) {
  let fd;
  try {
    const item=await lstat(path,{bigint:true});
    if(!item.isFile() || item.nlink!==1n || item.size>cacheLimit) return;
    fd=await open(path,'r');
    if(identity(await fd.stat({bigint:true}))!==identity(item)) return;
    const raw=await boundedRead(fd,item.size);
    const data=JSON.parse(raw.toString('utf8'));
    if(Array.isArray(data?.pages) || Array.isArray(data?.sheets)) return data;
  } catch { /* Rebuild an absent or incomplete cache from the guarded source. */ }
  finally { await fd?.close(); }
}
async function trimCache(dir) {
  const paths=(await readdir(dir)).filter(n=>/^[a-f0-9]{64}(?:\.json|\.[a-f0-9-]{36}\.tmp)$/.test(n));
  const files=[];
  for(const name of paths) {
    const path=join(dir,name),s=await lstat(path).catch(()=>null);
    if(!s?.isFile()) continue;
    if(name.endsWith('.tmp')) {
      if(Date.now()-s.mtimeMs>86400000) await unlink(path).catch(()=>{});
    } else files.push({path,size:s.size,stamp:s.mtimeMs});
  }
  files.sort((a,b)=>b.stamp-a.stamp);
  let total=0;
  for(const [index,item] of files.entries()) {
    total+=item.size;
    if(index>=32 || total>64*1024*1024) await unlink(item.path).catch(()=>{});
  }
}
export function documentExtractor({guard,cacheDir}) {
  const pending=new Map();
  return async function extract(opts) {
    const source=guard(opts.path), ext=extname(source).toLowerCase();
    if(!formats.has(ext)) throw invalid('请选择 PDF、Word、Excel、PPT、CSV 或 TSV 文件。');
    const fd=await open(source,'r');
    try {
      const info=await fd.stat({bigint:true});
      if(!info.isFile() || info.size>fileLimit) throw invalid('请选择不超过 30 MiB 的普通文档文件。');
      async function verify() {
        if(identity(info)!==identity(await stat(guard(opts.path),{bigint:true}))) throw invalid('文件已变更，请重新选择。');
      }
      await verify();
      const key=createHash('sha256').update('v1\0'+source+'\0'+identity(info)).digest('hex');
      async function load() {
        await mkdir(cacheDir,{recursive:true,mode:0o700});
        if(!(await lstat(cacheDir)).isDirectory()) throw invalid('文档缓存目录不可用。');
        const dest=join(cacheDir,key+'.json');
        const cached=await cachedFile(dest);
        if(cached) return cached;
        const bytes=await boundedRead(fd,info.size);
        await verify();
        let doc;
        try { doc=['.docx','.xlsx','.pptx'].includes(ext) ? await parseOfficeXml(ext,bytes) : await parseTextDocument(ext,bytes); }
        catch(error) {
          if(error.code==='E_DOC_PARSE') throw error;
          throw invalid('无法解析文档。请确认文件完整、格式正确且未加密。');
        }
        const json=JSON.stringify(doc);
        if(Buffer.byteLength(json)>cacheLimit) throw invalid('文档解析结果超出缓存大小上限。');
        const tmp=join(cacheDir,key+'.'+randomUUID()+'.tmp');
        try { await writeFile(tmp,json,{mode:0o600,flag:'wx'}); await rename(tmp,dest); }
        finally { await unlink(tmp).catch(()=>{}); }
        await trimCache(cacheDir);
        return doc;
      }
      let value=pending.get(key);
      if(!value) {
        value=load().finally(()=>pending.delete(key));
        pending.set(key,value);
      }
      const doc=await value;
      await verify();
      return select(doc,ext,opts);
    } finally { await fd.close(); }
  };
}
