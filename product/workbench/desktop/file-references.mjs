import { open, stat } from 'node:fs/promises';
import { basename, extname, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import plist from 'simple-plist';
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
function localPath(value, platform) {
  if (typeof value !== 'string') return '';
  if (/^file:\/\//i.test(value)) {
    try { value = fileURLToPath(value, {windows: platform === 'win32'}); }
    catch { return ''; }
  }
  const absolute = platform === 'win32' ? /^(?:[a-z]:[\\/]|\\\\[^\\]+\\[^\\]+)/i : /^\//;
  return absolute.test(value) && !value.includes('\0') ? value : '';
}

function uriPaths(bytes, platform) {
  return [...new Set(bytes.toString('utf8').split(/\r?\n/).map(line => localPath(line.trim(), platform)).filter(Boolean))];
}

export function pastedPaths(text = '', uriList = '', platform = process.platform) {
  const uris = uriPaths(uriList, platform);
  if (uris.length) return uris;
  const paths = text.trim().split(/\r?\n/).map(line => localPath(line.trim().replace(/^"(.*)"$/, '$1'), platform));
  return paths.every(Boolean) ? [...new Set(paths)] : [];
}

// Electron 45 exposes standard MIME types and named OS formats on ClipboardItem.
export async function clipboardBytes(items, name) {
  const raw='electron application/osclipboard;format="'+name+'"';
  for (const item of items) {
    const type=item.types.find(type=>type===name || type===raw);
    if (type) return Buffer.from(await (await item.getType(type)).arrayBuffer());
  }
  return Buffer.alloc(0);
}

export async function clipboardPaths(items, platform = process.platform, readFileDropList) {
  const valid = paths => [...new Set(paths.map(path => localPath(path, platform)).filter(Boolean))];
  const uris = uriPaths(await clipboardBytes(items,'text/uri-list'), platform);
  if (uris.length) return uris;
  if (platform === 'linux') return uriPaths(await clipboardBytes(items,'x-special/gnome-copied-files'), platform);
  if (platform === 'darwin') {
    const bytes = await clipboardBytes(items,'NSFilenamesPboardType');
    if (bytes.length && bytes.length < 4 * 1024 * 1024) {
      try {
        const list = plist.parse(bytes);
        const paths = Array.isArray(list) ? valid(list) : [];
        if (paths.length) return paths;
      } catch { /* Some producers only provide public.file-url. */ }
    }
    return uriPaths(await clipboardBytes(items,'public.file-url'), platform);
  }
  if (platform !== 'win32') return [];
  const bytes = await clipboardBytes(items,'CF_HDROP');
  if (bytes.length >= 20 && bytes.readUInt32LE(16)) {
    const offset = bytes.readUInt32LE(0);
    if (offset >= 20 && offset < bytes.length) {
      const paths = valid(bytes.subarray(offset).toString('utf16le').split('\0'));
      if (paths.length) return paths;
    }
  }
  // Electron reads named formats. Explorer's standard CF_HDROP is numeric (15),
  // and its legacy FileNameW companion contains only the first item.
  const paths = valid(readFileDropList?.() ?? []);
  if (paths.length) return paths;
  return valid((await clipboardBytes(items,'FileNameW')).toString('utf16le').split('\0'));
}
