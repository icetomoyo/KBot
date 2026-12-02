import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const maxText = 10 * 1024 * 1024;
const invalid = message => Object.assign(Error(message),{code:'E_DOC_PARSE'});

function parseDelimited(ext,bytes) {
  let text;
  try { text = new TextDecoder('utf-8',{fatal:true}).decode(bytes); }
  catch {
    try { text = new TextDecoder('gbk',{fatal:true}).decode(bytes); }
    catch { throw invalid('表格编码无效，请另存为 UTF-8 或 GBK 文本。'); }
  }
  if (Buffer.byteLength(text)>maxText || text.includes('\0')) throw invalid('表格不是有效文本或内容超过 10 MiB。');
  const delimiter=ext==='.tsv'?'\t':',';
  const rows=[];
  let i=0, totalColumns=0, cells=0;
  while(i<text.length) {
    const row=[];
    for(;;) {
      if(++cells>500_000 || row.length>=16384) throw invalid('表格单元格数量或列数超出可处理范围。');
      let value;
      if(text[i]==='"') {
        // Quoted fields may contain separators, escaped quotes and embedded newlines.
        const start=++i;
        for(;;) {
          const close=text.indexOf('"',i);
          if(close===-1) throw invalid('表格中的双引号未闭合。');
          i=close+1;
          if(text[i]!=='"') {
            value=text.slice(start,close).replaceAll('""','"');
            break;
          }
          i++;
        }
      } else {
        const start=i;
        while(i<text.length && text[i]!==delimiter && text[i]!=='\r' && text[i]!=='\n') i++;
        value=text.slice(start,i);
      }
      row.push(value);
      if(text[i]===delimiter) {i++;continue;}
      if(i<text.length && text[i]!=='\r' && text[i]!=='\n')
        throw invalid('表格字段结束后缺少分隔符。');
      if(text[i]==='\r') i++;
      if(text[i]==='\n') i++;
      break;
    }
    totalColumns=Math.max(totalColumns,row.length);
    rows.push(row);
  }
  return {sheets:[{name:ext==='.tsv'?'TSV':'CSV',rows,totalRows:rows.length,totalColumns}]};
}

async function parsePdf(bytes) {
  const {getDocument}=await import('pdfjs-dist/legacy/build/pdf.mjs');
  const resources=dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));
  const task=getDocument({data:Uint8Array.from(bytes),stopAtErrors:true,isEvalSupported:false,
    disableFontFace:true,useSystemFonts:false,useWorkerFetch:false,verbosity:0,
    cMapUrl:join(resources,'cmaps')+'/',cMapPacked:true,standardFontDataUrl:join(resources,'standard_fonts')+'/'});
  try {
    const pdf=await task.promise;
    if(pdf.numPages>500) throw invalid('PDF 超过 500 页，请分册提供。');
    const pages=[];
    let total=0, items=0;
    for(let i=1; i<=pdf.numPages; i++) {
      const page=await pdf.getPage(i), parts=[];
      for await(const chunk of page.streamTextContent()) {
        for(const item of chunk.items) {
          if(typeof item.str!=='string') continue;
          total+=Buffer.byteLength(item.str)+1;
          if(total>maxText || ++items>500_000) throw invalid('PDF 文本层过大，请缩小文档范围。');
          parts.push(item.str, item.hasEOL?'\n':' ');
        }
      }
      pages.push(parts.join('').trim());
      page.cleanup();
    }
    const scanned=pages.every(text=>text.replace(/\s/g,'').length<2);
    return {pages:pages.map(text=>scanned?[text,'此 PDF 疑似扫描件/图片版，文本层为空或文字过少。'].filter(Boolean).join('\n')
      : text || '此页未提取到文字（可能为扫描页或空白页）。')};
  } catch(error) {
    if(error.code==='E_DOC_PARSE') throw error;
    throw invalid(error.name==='PasswordException'?'PDF 已加密，请先解锁。':'PDF 已损坏或文本层无法解析。');
  } finally { await task.destroy(); }
}

export async function parseTextDocument(ext,bytes) {
  if(ext==='.pdf') return parsePdf(bytes);
  if(ext==='.csv' || ext==='.tsv') return parseDelimited(ext,bytes);
  throw invalid('不支持此文档类型。');
}
