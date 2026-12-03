import { open, stat } from 'node:fs/promises';
import { extname } from 'node:path';

const images = { '.png':'png', '.gif':'gif', '.jpg':'jpeg', '.jpeg':'jpeg', '.webp':'webp', '.svg':'svg+xml' };
const text = /^\.(?:md|markdown|txt|html?|py|js|mjs|cjs|ts|sh|ps1|bat|jsonl?|log|ya?ml|toml|css|xml)$/i;
const maxText = 48000;

export async function previewFile(path, validate, redact) {
  const ext = extname(path).toLowerCase(), image = images[ext];
  if (!image && !text.test(ext)) throw Error('此文件格式暂不支持预览');
  const file = await open(path, 'r');
  try {
    const opened = await file.stat({bigint:true});
    const current = await stat(validate(), {bigint:true});
    if (!opened.isFile() || opened.dev !== current.dev || opened.ino !== current.ino)
      throw Error('文件已变更，请重新选择文件');
    if (image && opened.size > 12n * 1024n * 1024n) throw Error('图片超过 12 MB，请使用系统应用查看');
    const size = Number(opened.size);
    const buffer = Buffer.alloc(image ? size : Math.min(size, 4 * maxText));
    let offset = 0;
    while (offset < buffer.length) {
      const {bytesRead} = await file.read(buffer, offset, buffer.length-offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    const bytes = buffer.subarray(0, offset);
    if (image) return {source:'data:image/'+image+';base64,'+bytes.toString('base64')};
    const partial = offset < size;
    const content = new TextDecoder('utf-8',{fatal:true}).decode(bytes,{stream:partial});
    if (content.includes('\0')) throw Error('此文件缺少可预览的 UTF-8 文本');
    return {text:redact(content).slice(0,maxText), more:partial || content.length>maxText};
  } finally {
    await file.close();
  }
}
