import {
  readFile,
  writeFile,
  mkdir,
  readdir,
  realpath,
  lstat,
  open,
  opendir,
  rename,
  unlink,
} from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';

const executeFile = promisify(execFile);
const windows = process.platform === 'win32';
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const pendingWrites = new Map();
const commandSummaries = new WeakMap();
const searchFileBytes = 256 * 1024;
const searchTotalBytes = 8 * 1024 * 1024;
const searchEntries = 2000;

const fileError = (code, message) => Object.assign(new Error(message), { code });
function within(root, path) {
  const rel = relative(root, path);
  return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

async function canonicalPath(path) {
  const suffix = [];
  let ancestor = path;
  while (true) {
    try {
      return join(await realpath(ancestor), ...suffix);
    } catch (error) {
      if (error.code !== 'ENOENT' || dirname(ancestor) === ancestor) throw error;
      const entry = await lstat(ancestor).catch((failure) => {
        if (failure.code !== 'ENOENT') throw failure;
        return null;
      });
      if (entry?.isSymbolicLink()) throw fileError('E_PATH_ALIAS', '无法解析此路径的链接目标');
      suffix.unshift(basename(ancestor));
      ancestor = dirname(ancestor);
    }
  }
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

async function serializeWrite(path, operation) {
  const key = windows ? path.toLowerCase() : path;
  const operationDone = (pendingWrites.get(key) ?? Promise.resolve())
    .catch(() => {})
    .then(operation);
  pendingWrites.set(key, operationDone);
  try {
    return await operationDone;
  } finally {
    if (pendingWrites.get(key) === operationDone) pendingWrites.delete(key);
  }
}

function commandExcerpt(output, redact) {
  if (typeof output !== 'string' || !output) return '';
  const text = redact(output)
    .replace(/\b(Bearer|Basic)\s+[^\s"'`,;]+/gi, '$1 [已隐藏]')
    .replace(
      /(\b(?:[\w-]+[-_])?(?:api[-_ ]?key|(?:access[-_ ]?|refresh[-_ ]?)token|password|client[-_ ]?secret|authorization)["']?\s*[:=]\s*)(?:"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*'|[^\s,;]+(?:\s+\[已隐藏\])?)/gi,
      '$1[已隐藏]'
    )
    .replace(/\b(?:sk-[\w-]{12,}|gh[pousr]_[\w-]{12,}|github_pat_[\w-]{12,})\b/g, '[已隐藏]')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .trim();
  return text.length > 600 ? `${text.slice(0, 600)}…` : text;
}

export function commandFailureSummary(error) {
  return commandSummaries.get(error);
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
  const privateNames = privatePaths.map((path) => resolve(path));
  privateNames.push(
    ...privateNames.filter((path) => /\.sqlite$/i.test(path)).map((path) => `${path}-journal`)
  );
  async function protectedPaths() {
    return [...privateNames, ...(await Promise.all(privateNames.map(canonicalPath)))];
  }
  const isPrivate = (path, privateLocations) =>
    /^auth\.json(?:\.tmp)?$/i.test(basename(path)) ||
    privateLocations.some((secret) => within(secret, path));
  const identity = (path) =>
    lstat(path, { bigint: true }).catch((error) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
  async function sharesPrivateFile(info) {
    if (!info?.isFile() || info.nlink < 2n) return false;
    for (const file of privateNames) {
      const secret = await identity(file);
      if (secret && secret.dev === info.dev && secret.ino === info.ino) return true;
    }
    return false;
  }

  async function target(input, protectedPathsForCall) {
    signal?.throwIfAborted();
    const path = resolve(workspace, input);
    if (
      windows &&
      (/^\\\\[?.]\\/.test(path) ||
        path
          .slice(parse(path).root.length)
          .split(sep)
          .some((part) => /[:]|[ .]$/.test(part)))
    ) {
      throw fileError('E_PATH_ALIAS', '请使用普通文件或目录路径');
    }
    const privateLocations = protectedPathsForCall ?? (await protectedPaths());
    if (isPrivate(path, privateLocations))
      throw fileError('E_PRIVATE_PATH', '这是工作台的私有设置');
    const actual = await canonicalPath(path);
    if (isPrivate(actual, privateLocations) || (await sharesPrivateFile(await identity(actual))))
      throw fileError('E_PRIVATE_PATH', '这是工作台的私有设置');
    if (
      !isAbsolute(input) &&
      (!within(workspace, path) || !within(await realpath(workspace), actual))
    ) {
      throw fileError('E_WORKSPACE_PATH', '相对路径不能离开当前工作目录');
    }
    return actual;
  }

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
    const privateLocations = await protectedPaths();
    const root = await target(path, privateLocations);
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
        if (!within(root, actual) || isPrivate(actual, privateLocations)) continue;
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
        if (isPrivate(file, privateLocations)) continue;
        if (entry.isDirectory()) {
          directories.push(file);
          if (!completion) continue;
        } else if (!entry.isFile() || (await sharesPrivateFile(await identity(file)))) continue;
        if (mode === 'name') {
          const candidate = completion ? relative(root, file).split(sep).join('/') : entry.name;
          if (candidate.toLowerCase().includes(needle) && !addMatch({ path: file })) break scan;
          continue;
        }
        try {
          const location = await realpath(file);
          if (!within(root, location) || isPrivate(location, privateLocations)) continue;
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
              return readFile(await target(skills[name]), { encoding: 'utf8', signal });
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
        const s = decodeText(await readFile(await target(path), { signal }));
        return JSON.stringify({
          text: s.slice(offset, offset + length),
          next: offset + length < s.length ? offset + length : null,
        });
      },
    },
    {
      name: 'list_files',
      effect: 'read',
      description: '列出目录中的文件',
      inputSchema: schema({ path: '目录路径' }),
      execute: async ({ path }) => {
        const privateLocations = await protectedPaths();
        const dir = await target(path, privateLocations);
        const entries = await readdir(dir, { withFileTypes: true });
        const names = [];
        for (const entry of entries) {
          const file = join(dir, entry.name);
          if (isPrivate(file, privateLocations)) continue;
          if (entry.isSymbolicLink()) {
            const actual = await canonicalPath(file).catch(() => null);
            if (!actual || isPrivate(actual, privateLocations)) continue;
          }
          names.push(entry.name);
        }
        return names.join('\n');
      },
    },
    {
      name: 'write_file',
      effect: 'write',
      description: '创建或覆盖 UTF-8 文件。返回交付文件的绝对路径。',
      inputSchema: schema({ path: '文件路径', content: '完整文件正文' }),
      execute: async ({ path, content }) => {
        const dest = await target(path);
        return serializeWrite(dest, async () => {
          if ((await target(path)) !== dest) throw fileError('E_EDIT_CHANGED', '文件位置已变化');
          await mkdir(dirname(dest), { recursive: true });
          await writeFile(dest, content, { encoding: 'utf8', signal });
          return dest;
        });
      },
    },
    {
      name: 'edit_file',
      effect: 'write',
      description: '在已有 UTF-8 文件中替换唯一一次出现的精确文本。返回文件的绝对路径。',
      inputSchema: schema({
        path: '文件路径',
        oldText: '唯一出现的原文',
        newText: '替换正文，可为空',
      }),
      execute: async ({ path, oldText, newText }) => {
        if (
          typeof oldText !== 'string' ||
          !oldText ||
          typeof newText !== 'string' ||
          !newText.isWellFormed()
        ) {
          throw fileError('ERR_INVALID_ARG_VALUE', '请填写非空原文和有效的替换文本');
        }
        const dest = await target(path);
        return serializeWrite(dest, async () => {
          if ((await target(path)) !== dest) throw fileError('E_EDIT_CHANGED', '文件位置已变化');
          const original = await readFile(dest, { signal });
          const text = decodeText(original);
          const start = text.indexOf(oldText);
          if (start < 0) throw fileError('E_EDIT_NOT_FOUND', '没有找到待替换原文');
          if (text.indexOf(oldText, start + 1) >= 0)
            throw fileError('E_EDIT_AMBIGUOUS', '待替换原文不唯一');
          if (oldText === newText) return dest;
          const temp = join(dirname(dest), `.kbot-edit-${randomUUID()}.tmp`);
          const { mode } = await lstat(dest);
          const handle = await open(temp, 'wx', mode);
          try {
            try {
              await handle.writeFile(
                text.slice(0, start) + newText + text.slice(start + oldText.length),
                {
                  encoding: 'utf8',
                  signal,
                }
              );
            } finally {
              await handle.close();
            }
            if (
              (await target(path)) !== dest ||
              !(await readFile(dest, { signal })).equals(original)
            ) {
              throw fileError('E_EDIT_CHANGED', '文件在编辑期间发生变化');
            }
            signal?.throwIfAborted();
            await rename(temp, dest);
            return dest;
          } finally {
            await unlink(temp).catch((error) => {
              if (error.code !== 'ENOENT') throw error;
            });
          }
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
    {
      name: 'run_command',
      effect: 'exec',
      description: '在 Bot 工作目录执行本机命令（Windows PowerShell），返回输出',
      inputSchema: schema({ command: '命令' }),
      execute: async ({ command }) => {
        try {
          const { stdout, stderr } = await executeFile(
            windows ? 'powershell.exe' : '/bin/sh',
            windows ? ['-NoProfile', '-NonInteractive', '-Command', command] : ['-c', command],
            { cwd: workspace, timeout: 60000, signal, windowsHide: true, maxBuffer: 2_000_000 }
          );
          return stdout + stderr;
        } catch (error) {
          signal?.throwIfAborted();
          const safe = fileError(
            error.code ?? (error.killed ? 'ETIMEDOUT' : undefined),
            '命令执行失败'
          );
          if (Number.isSafeInteger(safe.code) && safe.code !== 0 && redact) {
            const stderr = commandExcerpt(error.stderr, redact);
            const stdout = commandExcerpt(error.stdout, redact);
            commandSummaries.set(
              safe,
              [stderr && `stderr：${stderr}`, stdout && `stdout：${stdout}`]
                .filter(Boolean)
                .join('\n')
            );
          }
          throw safe;
        }
      },
    },
  ];
}
