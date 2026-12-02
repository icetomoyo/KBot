import { posix } from 'node:path';
import { crc32 } from 'node:zlib';
import JSZip from 'jszip';
import { SaxesParser } from 'saxes';

const xmlBudget = 10 * 1024 * 1024;
const invalid = message => Object.assign(Error(message),{code:'E_DOC_PARSE'});
const children = (node,name) => (node?.children || []).filter(c=>c.name===name);
const child = (node,name) => children(node,name)[0];
function descendants(node,name) {
  const found=[];
  function visit(n) {
    if(n.name===name) found.push(n);
    else for(const c of n.children) visit(c);
  }
  if(node) visit(node);
  return found;
}
function xml(bytes) {
  const parser = new SaxesParser(), root={children:[]}, stack=[root];
  let nodes=0;
  parser.on('doctype',()=>{throw invalid('不支持含 DTD 的办公文档。');});
  parser.on('opentag',tag=>{
    if(++nodes>300000 || stack.length>120) throw invalid('文档 XML 结构超限。');
    const node={name:tag.name.split(':').at(-1),attrs:tag.attributes,children:[],text:''};
    stack.at(-1).children.push(node);
    stack.push(node);
  });
  const content=text=>{stack.at(-1).text+=text;};
  parser.on('text',content);
  parser.on('cdata',content);
  parser.on('closetag',()=>stack.pop());
  const utf16=bytes[0]===255 && bytes[1]===254 ? 'utf-16le' : bytes[0]===254 && bytes[1]===255 ? 'utf-16be' : 'utf-8';
  parser.write(new TextDecoder(utf16,{fatal:true}).decode(bytes)).close();
  return root.children[0];
}
function checkDirectory(bytes) {
  // Bound JSZip's central-directory allocation before it constructs entry objects.
  let end=bytes.length-22;
  const min=Math.max(0,end-65535);
  while(end>=min && !(bytes.readUInt32LE(end)===0x06054b50 && end+22+bytes.readUInt16LE(end+20)===bytes.length)) end--;
  if(end<min || bytes.readUInt32LE(end+4)!==0) throw invalid('ZIP 已损坏或使用了不支持的分卷格式。');
  let pos=bytes.readUInt32LE(end+16),entries=0;
  if(pos+bytes.readUInt32LE(end+12)!==end) throw invalid('ZIP 目录已损坏。');
  while(pos<end) {
    if(++entries>5000 || pos+46>end || bytes.readUInt32LE(pos)!==0x02014b50) throw invalid('ZIP 项数超限或目录已损坏。');
    pos+=46+bytes.readUInt16LE(pos+28)+bytes.readUInt16LE(pos+30)+bytes.readUInt16LE(pos+32);
  }
  if(pos!==end || entries!==bytes.readUInt16LE(end+10)) throw invalid('ZIP 条目不完整。');
}
async function xmlArchive(bytes) {
  checkDirectory(bytes);
  const zip=await JSZip.loadAsync(bytes);
  let remaining=xmlBudget;
  async function get(path,optional=false) {
    const entry=zip.file(path);
    if(!entry) {
      if(optional) return null;
      throw invalid('缺少办公文档组成文件：'+path);
    }
    if(entry._data.uncompressedSize>remaining) throw invalid('办公文档解压文本超过 10 MiB。');
    const raw=await new Promise((resolve,reject)=>{
      const stream=entry.internalStream('nodebuffer'), chunks=[];
      stream.on('data',chunk=>{
        remaining-=chunk.length;
        if(remaining<0) { stream.pause(); reject(invalid('办公文档解压文本超过 10 MiB。')); }
        else chunks.push(chunk);
      });
      stream.on('error',reject);
      stream.on('end',()=>resolve(Buffer.concat(chunks)));
      stream.resume();
    });
    if(crc32(raw)!==(entry._data.crc32>>>0)) throw invalid('办公文档 XML 校验失败。');
    return xml(raw);
  }
  async function relationships(path) {
    const filename=posix.join(posix.dirname(path),'_rels',posix.basename(path)+'.rels');
    const rels=await get(filename,true);
    return children(rels,'Relationship').filter(r=>r.attrs.TargetMode!=='External').map(r=>({
      id:r.attrs.Id,type:r.attrs.Type?.split('/').at(-1),
      path:posix.resolve('/',posix.dirname(path),r.attrs.Target).slice(1),
    }));
  }
  return {get,relationships,names:Object.keys(zip.files)};
}

function inlineText(node) {
  if(!node) return '';
  if(node.name==='t' || node.name==='v') return node.text;
  if(node.name==='tab') return '\t';
  if(node.name==='br' || node.name==='cr') return '\n';
  if(node.name==='rPh') return ''; // skip phonetic annotations in rich spreadsheet strings
  return node.children.map(inlineText).join('');
}
const escapeCell=v=>String(v ?? '').replaceAll('|','\\|').replace(/\r?\n/g,' ');
function table(rows) {
  if(!rows.length) return '';
  const lines=rows.map(r=>'| '+r.map(escapeCell).join(' | ')+' |');
  return [lines[0],'| '+rows[0].map(()=> '---').join(' | ')+' |',...lines.slice(1)].join('\n');
}
async function word(zip) {
  const doc=await zip.get('word/document.xml');
  const body=child(doc,'body');
  if(!body) throw invalid('Word 文档缺少正文。');
  const styles=new Map();
  for(const style of children(await zip.get('word/styles.xml',true),'style')) {
    const outline=child(child(style,'pPr'),'outlineLvl')?.attrs['w:val'];
    const name=child(style,'name')?.attrs['w:val'] || '';
    const level=outline!==undefined ? Number(outline)+1 : Number(/(?:heading|标题)\s*(\d)/i.exec(name)?.[1]);
    if(level>=1 && level<=9) styles.set(style.attrs['w:styleId'],level);
  }
  const blocks=[];
  function walk(node) {
    if(node.name==='p') {
      const props=child(node,'pPr'),style=child(props,'pStyle')?.attrs['w:val'] || '';
      const level=styles.get(style) || Number(/^(?:heading|标题)\s*(\d)$/i.exec(style)?.[1]) || Number(child(props,'outlineLvl')?.attrs['w:val'])+1;
      const text=inlineText(node);
      if(text.trim()) blocks.push((level>=1 && level<=9?'#'.repeat(Math.min(6,level))+' ':'')+text);
    } else if(node.name==='tbl') {
      blocks.push(table(children(node,'tr').map(tr=>children(tr,'tc').map(tc=>descendants(tc,'p').map(inlineText).join(' ')))));
    } else for(const c of node.children) walk(c);
  }
  walk(body);
  return {pages:[blocks.join('\n\n')]};
}
async function presentation(zip) {
  const file='ppt/presentation.xml', manifest=await zip.get(file,true);
  const rels=await zip.relationships(file);
  const entries=children(child(manifest,'sldIdLst'),'sldId');
  const paths=entries.length ? entries.map(s=>rels.find(r=>r.id===s.attrs['r:id'])?.path)
    : zip.names.filter(n=>/^ppt\/slides\/slide\d+\.xml$/.test(n)).sort((a,b)=>a.localeCompare(b,'en',{numeric:true}));
  if(!paths.length || paths.length>500 || paths.some(p=>!p) || new Set(paths).size!==paths.length)
    throw invalid('演示页数超限或幻灯片关系不完整。');
  const pages=[];
  for(const path of paths) {
    const slide=await zip.get(path);
    const lines=descendants(slide,'p').map(inlineText).filter(Boolean);
    const notesRel=(await zip.relationships(path)).find(r=>r.type==='notesSlide');
    const n=/slide(\d+)\.xml$/i.exec(path)?.[1];
    const notes=notesRel ? await zip.get(notesRel.path) : n && await zip.get('ppt/notesSlides/notesSlide'+n+'.xml',true);
    if(notes) {
      const paragraphs=descendants(notes,'sp').filter(sp=>!['sldNum','sldImg','ftr','dt','hdr'].includes(descendants(sp,'ph')[0]?.attrs.type))
        .flatMap(sp=>descendants(sp,'p').map(inlineText)).filter(Boolean);
      const text=paragraphs.length ? paragraphs.join('\n') : !descendants(notes,'sp').length && descendants(notes,'p').map(inlineText).join('\n');
      if(text) lines.push('**备注**\n'+text);
    }
    pages.push(lines.join('\n\n'));
  }
  return {pages};
}
function columnNumber(ref) {
  let value=0;
  for(const c of ref) value=value*26+c.charCodeAt(0)-64;
  return value;
}
async function workbook(zip) {
  const file='xl/workbook.xml', book=await zip.get(file), rels=await zip.relationships(file);
  const strings=children(await zip.get(rels.find(r=>r.type==='sharedStrings')?.path || 'xl/sharedStrings.xml',true),'si').map(inlineText);
  const metas=children(child(book,'sheets'),'sheet');
  if(!metas.length || metas.length>128) throw invalid('工作表数量超限或缺少工作表。');
  const sheets=[];
  let slots=0,cellChars=0;
  for(const meta of metas) {
    const rel=rels.find(r=>r.id===meta.attrs['r:id']);
    if(!meta.attrs.name || (rels.length && !rel)) throw invalid('工作表名称或引用无效。');
    const sheet=await zip.get(rel?.path || 'xl/worksheets/sheet'+meta.attrs.sheetId+'.xml');
    const rows=[];
    let totalColumns=0;
    for(const row of children(child(sheet,'sheetData'),'row')) {
      const r=row.attrs.r===undefined ? rows.length : Number(row.attrs.r)-1;
      if(!Number.isSafeInteger(r) || r<rows.length || r>=1048576) throw invalid('工作表行号无效或超限。');
      slots+=r-rows.length;
      const values=[];
      for(const c of children(row,'c')) {
        const col=c.attrs.r ? columnNumber(/^[A-Z]+/.exec(c.attrs.r)?.[0] || '')-1 : values.length;
        if(col<values.length || col>=16384) throw invalid('工作表列号无效或超限。');
        slots+=col-values.length+1;
        if(slots>500000) throw invalid('工作表单元格数量超限。');
        const v=child(c,'v')?.text;
        if(c.attrs.t==='s' && (!/^\d+$/.test(v) || strings[Number(v)]===undefined)) throw invalid('共享字符串引用无效。');
        const value=c.attrs.t==='s' ? strings[Number(v)] : c.attrs.t==='inlineStr' ? inlineText(child(c,'is')) :
          c.attrs.t==='b' ? v==='1'?'TRUE':'FALSE' : v ?? (child(c,'f')?'='+child(c,'f').text:'');
        cellChars+=value.length;
        if(cellChars>xmlBudget) throw invalid('展开的单元格文本超过 10 MiB。');
        while(values.length<col) values.push('');
        values.push(value);
      }
      if(slots>500000) throw invalid('工作表数据过于稀疏。');
      while(rows.length<r) rows.push(null);
      rows.push(values);totalColumns=Math.max(totalColumns,values.length);
    }
    sheets.push({name:meta.attrs.name,rows,totalRows:rows.length,totalColumns});
  }
  return {sheets};
}
export async function parseOfficeXml(ext,bytes) {
  const zip=await xmlArchive(bytes);
  return ext==='.docx' ? word(zip) : ext==='.pptx' ? presentation(zip) : workbook(zip);
}
