import { open, stat } from 'node:fs/promises';
import { basename, extname, isAbsolute } from 'node:path';
import { officeType } from './file-types.js';

const imageTypes = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
};
export async function describePath(path) {
  if (typeof path !== 'string' || !isAbsolute(path)) throw Error('请选择本机文件或目录');
  const info = await stat(path);
  const ref = {
    kind: info.isDirectory() ? 'folder' : 'file',
    label: basename(path) || path,
    value: path,
  };
  const type = imageTypes[extname(path).toLowerCase()];
  const format=info.isFile() && officeType(path);
  if(format) ref.documentType=format;
  if (!type || info.isDirectory()) return ref;
  if (!info.isFile() || info.size > 12 * 1024 * 1024) throw Error('请选择小于 12 MB 的图片');
  const f = await open(path);
  try {
    const header = Buffer.alloc(12);
    await f.read(header, 0, 12, 0);
    if (
      !(
        header.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) ||
        header.readUInt16BE(0) === 0xffd8 ||
        /^GIF8[79]a/.test(header.toString('ascii')) ||
        (header.toString('ascii', 0, 4) === 'RIFF' && header.toString('ascii', 8, 12) === 'WEBP')
      )
    )
      throw Error('图片格式与内容不符');
    return {
      ...ref,
      kind: 'image',
      source: 'data:' + type + ';base64,' + (await f.readFile()).toString('base64'),
    };
  } finally {
    await f.close();
  }
}
export function clipboardPaths(clipboard) {
  if (process.platform !== 'win32') return [];
  const formats = clipboard.availableFormats();
  if (formats.includes('CF_HDROP')) {
    const bytes = clipboard.readBuffer('CF_HDROP');
    if (bytes.length >= 20 && bytes.readUInt32LE(16))
      return bytes
        .subarray(bytes.readUInt32LE(0))
        .toString('utf16le')
        .split('\0')
        .filter(isAbsolute);
  }
  if (formats.includes('FileNameW'))
    return clipboard.readBuffer('FileNameW').toString('utf16le').split('\0').filter(isAbsolute);
  return [];
}
