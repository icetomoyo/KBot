import { readPreview, completeNames, schema } from '../core/local-tools.mjs';
import { readablePathGuard } from '../core/path-policy.mjs';

import { readFile, writeFile, mkdir, readdir, lstat, open, rename, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';

const executeFile = promisify(execFile);
const windows = process.platform === 'win32';
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const pendingWrites = new Map();

const fileError = (code, message) => Object.assign(new Error(message), { code });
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
  const operationDone = (pendingWrites.get(key) ?? Promise.resolve()).catch(() => {}).then(operation);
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

export function fixtureTools(context) {
  const { workspace, signal, redact } = context;
  const guard = readablePathGuard(workspace, context.privatePaths || []);
  const target = async (path) => guard(path);
  return [
    { name: 'read_file', effect: 'read', inputSchema: schema({ path: '文件路径' }),
      execute: async ({ path, offset, length }) => JSON.stringify(await readPreview(context, path, offset, length)) },
    { name: 'search_files', effect: 'read', inputSchema: schema({ query: '文件名' }),
      execute: async ({ path = '.', query }) => JSON.stringify(await completeNames({ ...context, workspace: guard(path) }, query)) },
    {
      name: 'list_files',
      effect: 'read',
      inputSchema: schema({ path: '目录' }),
      async execute({ path }) {
        const dir = await target(path);
        return (await readdir(dir))
          .filter((name) => {
            try {
              guard(join(dir, name));
              return true;
            } catch {
              return false;
            }
          })
          .join('\n');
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
          if (text.indexOf(oldText, start + 1) >= 0) throw fileError('E_EDIT_AMBIGUOUS', '待替换原文不唯一');
          if (oldText === newText) return dest;
          const temp = join(dirname(dest), `.kbot-edit-${randomUUID()}.tmp`);
          const { mode } = await lstat(dest);
          const handle = await open(temp, 'wx', mode);
          try {
            try {
              await handle.writeFile(text.slice(0, start) + newText + text.slice(start + oldText.length), {
                encoding: 'utf8',
                signal,
              });
            } finally {
              await handle.close();
            }
            if ((await target(path)) !== dest || !(await readFile(dest, { signal })).equals(original)) {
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
          const safe = fileError(error.code ?? (error.killed ? 'ETIMEDOUT' : undefined), '命令执行失败');
          if (Number.isSafeInteger(safe.code) && safe.code !== 0 && redact) {
            const stderr = commandExcerpt(error.stderr, redact);
            const stdout = commandExcerpt(error.stdout, redact);
            safe.safeSummary = [stderr && `stderr：${stderr}`, stdout && `stdout：${stdout}`]
              .filter(Boolean)
              .join('\n');
          }
          throw safe;
        }
      },
    },
  ];
}
