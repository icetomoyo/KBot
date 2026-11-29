import { readFile, writeFile, mkdir, readdir, realpath } from 'node:fs/promises';
import { resolve, dirname, relative, isAbsolute } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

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
export function localTools({ workspace, privatePaths, signal }) {
  async function target(input) {
    const path = resolve(workspace, input);
    let ancestor = path;
    while (true) {
      try {
        ancestor = await realpath(ancestor);
        break;
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        const up = dirname(ancestor);
        if (up === ancestor) throw error;
        ancestor = up;
      }
    }
    for (const secret of privatePaths) {
      for (const candidate of [path, ancestor]) {
        const diff = relative(secret, candidate);
        if (!diff || (!diff.startsWith('..') && !isAbsolute(diff)))
          throw Error('这是工作台的私有设置');
      }
    }
    return path;
  }
  return [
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
        const s = await readFile(await target(path), 'utf8');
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
      execute: async ({ path }) => (await readdir(await target(path))).join('\n'),
    },
    {
      name: 'write_file',
      effect: 'write',
      description: '创建或覆盖 UTF-8 文件。返回交付文件的绝对路径。',
      inputSchema: schema({ path: '文件路径', content: '完整文件正文' }),
      execute: async ({ path, content }) => {
        const dest = await target(path);
        await mkdir(dirname(dest), { recursive: true });
        await writeFile(dest, content, 'utf8');
        return dest;
      },
    },
    {
      name: 'run_command',
      effect: 'exec',
      description: '在 Bot 工作目录执行本机命令（Windows PowerShell），返回输出',
      inputSchema: schema({ command: '命令' }),
      execute: async ({ command }) => {
        const win = process.platform === 'win32';
        const { stdout, stderr } = await promisify(execFile)(
          win ? 'powershell.exe' : '/bin/sh',
          win ? ['-NoProfile', '-NonInteractive', '-Command', command] : ['-c', command],
          { cwd: workspace, timeout: 60000, signal, windowsHide: true, maxBuffer: 2_000_000 }
        );
        return stdout + stderr;
      },
    },
  ];
}
