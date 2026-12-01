import {
  readFile,
  realpath,
  open,
  opendir,
} from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { readablePathGuard } from './path-policy.mjs';
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const searchFileBytes = 256 * 1024;
const searchTotalBytes = 8 * 1024 * 1024;
const searchEntries = 2000;

const fileError = (code, message) => Object.assign(new Error(message), { code });
function within(root, path) {
  const rel = relative(root, path);
  return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

function decodeText(bytes) {
  try {
    const text = utf8.decode(bytes);
    if (!text.includes('\0')) return text;
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
  }
  throw fileError('E_TEXT_UTF8', '文件不是可读取的 UTF-8 文本');
}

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
export function localTools({ workspace, privatePaths = [], signal, redact, skills = {} }) {
  workspace = resolve(workspace);
  const target = readablePathGuard(workspace, privatePaths);
  const permitted = path => {
    try { target(path); return true; }
    catch { return false; }
  };

  async function search({ path = '.', query, mode = 'name', limit = 20 }, completion = false) {
    if (
      typeof query !== 'string' ||
      (!query && !completion) ||
      query.length > 256 ||
      !['name', 'content'].includes(mode) ||
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > 50
    ) {
      throw fileError('ERR_INVALID_ARG_VALUE', '请填写搜索词、搜索方式和结果上限');
    }
    const root = target(path);
    const directories = [root];
    const needle = query.toLowerCase();
    const matches = [];
    let remainingResultChars = 16000;
    function addMatch(match) {
      remainingResultChars -= JSON.stringify(match).length + 1;
      if (remainingResultChars < 0) {
        truncated = true;
        return false;
      }
      matches.push(match);
      return true;
    }
    let remainingEntries = searchEntries;
    let remainingBytes = searchTotalBytes;
    let skippedFiles = 0;
    let skippedDirectories = 0;
    let truncated = false;
    scan: while (directories.length) {
      signal?.throwIfAborted();
      const location = directories.pop();
      let directory;
      try {
        const actual = await realpath(location);
        if (!within(root, actual) || !permitted(actual)) continue;
        directory = await opendir(actual);
      } catch (error) {
        if (location === root || !['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM'].includes(error.code))
          throw error;
        skippedDirectories++;
        continue;
      }
      for await (const entry of directory) {
        signal?.throwIfAborted();
        if (
          remainingEntries-- === 0 ||
          matches.length === limit ||
          (mode === 'content' && remainingBytes === 0)
        ) {
          truncated = true;
          break scan;
        }
        const file = join(directory.path, entry.name);
        if (!permitted(file)) continue;
        if (entry.isDirectory()) {
          directories.push(file);
          if (!completion) continue;
        } else if (!entry.isFile()) continue;
        if (mode === 'name') {
          const candidate = completion ? relative(root, file).split(sep).join('/') : entry.name;
          if (candidate.toLowerCase().includes(needle) && !addMatch({ path: file })) break scan;
          continue;
        }
        try {
          const location = await realpath(file);
          if (!within(root, location) || !permitted(location)) continue;
          const handle = await open(location, 'r');
          try {
            const stat = await handle.stat();
            if (!stat.isFile() || stat.size > Math.min(searchFileBytes, remainingBytes)) {
              skippedFiles++;
              continue;
            }
            const bytes = Buffer.alloc(stat.size);
            const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
            remainingBytes -= bytesRead;
            const lines = decodeText(bytes.subarray(0, bytesRead)).split(/\r\n|\n|\r/);
            const index = lines.findIndex((line) => line.toLowerCase().includes(needle));
            if (index >= 0) {
              const line = lines[index];
              const from = Math.max(0, line.toLowerCase().indexOf(needle) - 60);
              if (
                !addMatch({
                  path: file,
                  line: index + 1,
                  excerpt: (redact ? redact(line) : line).slice(from, from + 240),
                })
              )
                break scan;
            }
          } finally {
            await handle.close();
          }
        } catch (error) {
          if (!['ENOENT', 'EACCES', 'EPERM', 'E_TEXT_UTF8'].includes(error.code)) throw error;
          skippedFiles++;
        }
      }
    }
    return JSON.stringify({ matches, truncated, skippedFiles, skippedDirectories });
  }

  return [
    ...(Object.keys(skills).length
      ? [
          {
            name: 'read_skill',
            effect: 'read',
            description: '读取已安装的技能说明；实际操作继续使用当前工具',
            inputSchema: schema({ name: { type: 'string', enum: Object.keys(skills) } }),
            async execute({ name }) {
              if (!Object.hasOwn(skills, name)) throw Error('未知技能');
              return readFile(target(skills[name]), { encoding: 'utf8', signal });
            },
          },
        ]
      : []),
    {
      name: 'read_file',
      effect: 'read',
      description: '读取用户文件，可用绝对路径或工作目录相对路径。长文件支持按字符分页。',
      inputSchema: schema(
        {
          path: '文件路径',
          offset: { type: 'integer', minimum: 0 },
          length: { type: 'integer', minimum: 1 },
        },
        ['path']
      ),
      execute: async ({ path, offset = 0, length = 48000 }) => {
        const s = decodeText(await readFile(target(path), { signal }));
        return JSON.stringify({
          text: s.slice(offset, offset + length),
          next: offset + length < s.length ? offset + length : null,
        });
      },
    },
    {
      name: 'search_files',
      effect: 'read',
      description:
        '在指定目录下按文件名或 UTF-8 正文搜索字面词，忽略大小写。每个文件最多返回一处结果。',
      inputSchema: schema(
        {
          path: '起始目录，默认为当前工作目录',
          query: { type: 'string', minLength: 1, maxLength: 256, description: '搜索词' },
          mode: {
            type: 'string',
            enum: ['name', 'content'],
            description: '搜索文件名或正文，默认文件名',
          },
          limit: { type: 'integer', minimum: 1, maximum: 50, description: '最多返回几项，默认 20' },
        },
        ['query']
      ),
      execute: (args) => search(args),
      completeNames: async (query) => JSON.parse(await search({ query: query.replaceAll('\\', '/'), limit: 12 }, true)).matches.map((m) => m.path),
    },
  ];
}
