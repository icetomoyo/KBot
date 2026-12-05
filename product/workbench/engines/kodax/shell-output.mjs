import { lstatSync, realpathSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { basename, isAbsolute, join, relative, sep } from 'node:path';
import { readBashCaptureArtifact } from '@kodax-ai/kodax/coding';

export function shellOutput(taskDir, redact, signal) {
  const copies = new Map();
  const directory = realpathSync.native(taskDir);
  let sequence = 0;

  function inDirectory(path) {
    if (typeof path !== 'string' || !isAbsolute(path)) return false;
    const part = relative(taskDir, path);
    return !isAbsolute(part) && part !== '..' && !part.startsWith('..' + sep);
  }

  function allows(path) {
    const expected = copies.get(path);
    if (!expected) return false;
    try {
      const info = lstatSync(path, { bigint: true });
      return info.isFile() && info.nlink === 1n && info.dev === expected.dev && info.ino === expected.ino &&
        info.ctimeNs === expected.ctimeNs && realpathSync.native(path) === join(directory, basename(path));
    } catch { return false; }
  }

  async function writeCopy(prefix, redacted) {
    signal?.throwIfAborted();
    const copyPath = join(taskDir, prefix + '-' + (++sequence) + '.txt');
    const file = await open(copyPath, 'wx', 0o600);
    try {
      await file.writeFile(redacted);
      copies.set(copyPath, await file.stat({ bigint: true }));
    } finally { await file.close(); }
    return copyPath;
  }

  async function mcpResult(raw) {
    const content = redact(raw);
    if (content.length <= 20000) return content;
    const copyPath = await writeCopy('mcp', content);
    let lines = 1;
    for (let i = 0; i < content.length; i++) if (content.charCodeAt(i) === 10) lines++;
    // Keep the SDK retrieval status header at the beginning for source and failure attribution.
    return content.slice(0, 2500) + '\n\n…（摘录）\n完整脱敏结果：' + copyPath + '（' + content.length + ' 字符，' + lines + ' 行）。' +
      '用 grep 按关键词筛选，或用 read(offset, limit) 分段读取。';
  }

  async function describe(_call, result) {
    const meta = result?.metadata || {};
    const exitCode = meta.exitCode;
    const interrupted = meta.interrupted === true;
    const hasStderr = meta.hasStderr === true;
    const outputPath = typeof meta.outputPath === 'string' && meta.outputPath ? meta.outputPath : undefined;
    const failed = Boolean(result?.isError || interrupted || (exitCode !== undefined && exitCode !== 0));
    const details = [
      exitCode === null ? '无退出码' : typeof exitCode === 'number' ? '退出码 ' + exitCode : '',
      hasStderr ? '有 stderr' : '',
    ];
    let content;
    if (outputPath) {
      let captured;
      try {
        captured = await readBashCaptureArtifact(outputPath);
      } catch {
        signal?.throwIfAborted();
        captured = null;
      }
      if (!captured?.complete) {
        details.push('日志回读不完整');
        content = redact('Exit: ' + (exitCode ?? 'null') +
          '\n输出过长，未取得可核验的完整日志。请按已取得的证据汇报，勿直接重跑有副作用的命令。');
      } else {
        const redacted = redact(captured.content);
        const lines = ['Exit: ' + (exitCode ?? 'null')];
        if (!redacted.length) {
          lines.push('输出为空');
        } else {
          const copyPath = await writeCopy('bash', redacted);
          lines.push('日志: ' + copyPath, '摘录：\n' + redacted.slice(0, 600));
        }
        details.push('日志可分段读取');
        lines.push('可在本轮用 read 的 offset / limit 核查以上日志。仅据已读取的内容判断结果。');
        content = lines.join('\n');
      }
    } else {
      const raw = typeof result?.content === 'string' ? result.content : JSON.stringify(result?.content ?? '');
      content = redact(raw);
    }
    return { content, failed, detail: details.filter(Boolean).join(' · ') };
  }

  return { allows, inDirectory, describe, mcpResult };
}
