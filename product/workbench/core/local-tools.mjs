import { opendir, readFile } from 'node:fs/promises';
import { dirname, join, relative, sep } from 'node:path';
import { readablePathGuard } from './path-policy.mjs';

export const schema = (fields, required = Object.keys(fields)) => ({
  type: 'object',
  properties: Object.fromEntries(
    Object.entries(fields).map(([k, v]) => [
      k,
      typeof v === 'string' ? { type: 'string', description: v } : v,
    ])
  ),
  required,
  additionalProperties: false,
});

export async function readPreview({ workspace, privatePaths = [], signal }, path, offset = 0, length = 48000) {
  const file = readablePathGuard(workspace, privatePaths)(path);
  const bytes = await readFile(file, { signal });
  try {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    if (!text.includes('\0')) return {
      text: text.slice(offset, offset + length), next: offset + length < text.length ? offset + length : null,
    };
  } catch (error) { if (!(error instanceof TypeError)) throw error; }
  throw Object.assign(Error('文件不是可读取的 UTF-8 文本'), { code: 'E_TEXT_UTF8' });
}

export async function completeNames({ workspace, privatePaths = [] }, query) {
  const guard = readablePathGuard(workspace, privatePaths);
  const root = guard('.');
  const directories = [root], matches = [];
  const needle = query.toLowerCase().replaceAll('\\', '/');
  let visited = 0, remainingChars = 16000;
  while (directories.length) {
    const path = directories.pop();
    try {
      const directory = await opendir(guard(relative(root, path) || '.'));
      for await (const entry of directory) {
        if (++visited > 2000) return matches;
        if (!entry.isFile() && !entry.isDirectory()) continue;
        const file = join(path, entry.name);
        const name = relative(root, file);
        try { guard(name); } catch { continue; }
        if (entry.isDirectory()) directories.push(file);
        if (!name.split(sep).join('/').toLowerCase().includes(needle)) continue;
        remainingChars -= JSON.stringify({ path: file }).length + 1;
        if (remainingChars < 0) return matches;
        matches.push(file);
        if (matches.length === 12) return matches;
      }
    } catch (error) {
      if (path === root || !['ENOENT','ENOTDIR','EACCES','EPERM','E_PRIVATE_PATH','E_WORKSPACE_PATH'].includes(error.code)) throw error;
    }
  }
  return matches;
}

export function skillTools({ workspace, privatePaths = [], skills = {}, signal }) {
  if (!Object.keys(skills).length) return [];
  return [{
    name: 'read_skill', effect: 'read',
    description: '读取已安装的技能说明；实际操作继续使用当前工具',
    inputSchema: schema({ name: { type: 'string', enum: Object.keys(skills) } }),
    async execute({ name }) {
      if (!Object.hasOwn(skills, name)) throw Error('未知技能');
      const entry = readablePathGuard(workspace, privatePaths)(skills[name]);
      const text = await readFile(entry, { encoding: 'utf8', signal });
      return '技能目录（相对资源从这里读取）：' + dirname(entry) + '\n\n' + text;
    },
  }];
}
