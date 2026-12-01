import { runKodaXSandboxed } from '@kodax-ai/kodax/sandbox';
import { join } from 'node:path';

export function commandTool({ workspace, privatePaths, signal, redact }) {
  return {
    name: 'run_command',
    effect: 'exec',
    description:
      '在 Bot 工作目录内通过 KodaX 沙箱执行命令。需要可隔离工作台私有数据的沙箱。Windows rc.7 不支持此隔离，请优先选用文件或联网工具。',
    inputSchema: {
      type: 'object',
      properties: { command: { type: 'string' } },
      required: ['command'],
      additionalProperties: false,
    },
    async execute({ command }) {
      const windows = process.platform === 'win32';
      const result = await runKodaXSandboxed({
        command: windows
          ? join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
          : '/bin/sh',
        args: windows ? ['-NoProfile', '-NonInteractive', '-Command', command] : ['-c', command],
        cwd: workspace,
        signal,
        inheritEnvironment: false,
        network: { mode: 'deny' },
        filesystem: { allowRead: [workspace], allowWrite: [workspace], denyRead: privatePaths },
        timeoutMs: 60000,
        maxOutputBytes: 64000,
      });
      if (result.status === 'unavailable')
        throw Object.assign(
          Error('KodaX 沙箱无法隔离工作台私有数据，本次命令未启动。可使用专用文件或联网工具。'),
          { code: 'E_COMMAND_UNAVAILABLE' }
        );
      if (result.status !== 'completed')
        throw Object.assign(Error('命令结果未知，请核对此前的操作'), { code: 'E_COMMAND_UNKNOWN' });
      const output = redact([result.stderr, result.stdout].filter(Boolean).join('\n')).slice(0, 2000);
      if (result.exitCode !== 0)
        throw Object.assign(Error('命令执行失败'), { code: result.exitCode, safeSummary: output });
      return output || '命令已完成';
    },
  };
}
