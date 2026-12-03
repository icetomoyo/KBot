import { lstatSync, realpathSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

const seal = Buffer.from('\n[KODAX_CAPTURE_COMPLETE]\n');

// The SDK records raw streams in its private directory. Only a sealed stream
// identified by this call's SDK recovery receipt can produce a readable copy.
async function copyStream(path, outputDir, copy, redactStream, signal) {
  if (dirname(path) !== outputDir || !/^kodax-bash-\d+-\d+-[a-z0-9]+\.txt$/.test(basename(path)) ||
      realpathSync.native(path) !== join(realpathSync.native(outputDir), basename(path))) throw Error('日志路径无效');
  const source = await open(path, 'r');
  try {
    const stat = await source.stat({ bigint: true });
    const named = lstatSync(path, { bigint: true });
    if (!named.isFile() || named.dev !== stat.dev || named.ino !== stat.ino || stat.nlink !== 1n)
      throw Error('日志文件已变化');
    const length = Number(stat.size) - seal.length;
    const tail = Buffer.alloc(seal.length);
    if (length < 0 ||
        (await source.read(tail, 0, tail.length, length)).bytesRead !== tail.length || !tail.equals(seal))
      throw Error('日志未完整保存');
    if (!length) return { preview: '', length };
    const file = await open(copy, 'wx+', 0o600);
    try {
      // Windows PowerShell can emit GBK. Decode before redacting, and redact
      // across chunk boundaries before generating either a preview or a page.
      for (const encoding of ['utf-8', 'gbk']) {
        const decoder = new TextDecoder(encoding, { fatal: encoding === 'utf-8' });
        let chunk = '', preview = '', position = 0;
        const mask = redactStream(text => { chunk += text; });
        const flush = async () => {
          if (!chunk) return;
          preview += chunk.slice(0, 600 - preview.length);
          const bytes = Buffer.from(chunk);
          chunk = '';
          for (let used = 0; used < bytes.length;) {
            const { bytesWritten } = await file.write(bytes, used, bytes.length - used, position);
            if (!bytesWritten) throw Error('日志写入失败');
            position += bytesWritten;
            used += bytesWritten;
          }
        };
        try {
          const buf = Buffer.alloc(65536);
          for (let offset = 0; offset < length;) {
            signal?.throwIfAborted();
            const { bytesRead } = await source.read(buf, 0, Math.min(buf.length, length-offset), offset);
            if (!bytesRead) throw Error('日志内容不完整');
            offset += bytesRead;
            mask.push(decoder.decode(buf.subarray(0, bytesRead), { stream: true }));
            await flush();
          }
          mask.push(decoder.decode());
          mask.finish();
          await flush();
          await file.truncate(position);
          return { path: copy, stat: await file.stat({ bigint: true }), preview, length };
        } catch (e) {
          if (encoding !== 'utf-8' || e.code !== 'ERR_ENCODING_INVALID_ENCODED_DATA') throw e;
        }
      }
    } finally { await file.close(); }
  } finally { await source.close(); }
}

export function shellOutput(taskDir, outputDir, redact, redactStream, signal) {
  const copies = new Map();
  const directory = realpathSync.native(taskDir);
  let sequence = 0;
  function inDirectory(path) {
    if (typeof path !== 'string' || !isAbsolute(path)) return false;
    const part = relative(taskDir,path);
    return !isAbsolute(part) && part !== '..' && !part.startsWith('..'+sep);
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
  async function boundedResult(name, raw) {
    const content=redact(raw);
    if(content.length<=20000) return content;
    signal?.throwIfAborted();
    const path=join(taskDir,(name==='web_fetch'?'web':'mcp')+'-'+(++sequence)+'.txt');
    const file=await open(path,'wx',0o600);
    try {
      await file.writeFile(content);
      copies.set(path,await file.stat({bigint:true}));
    } finally {await file.close();}
    let lines=1;
    for(let i=0;i<content.length;i++) if(content.charCodeAt(i)===10) lines++;
    // Keep the SDK retrieval status header at the beginning for source and failure attribution.
    return content.slice(0,2500)+'\n\n…（摘录）\n完整脱敏结果：'+path+'（'+content.length+' 字符，'+lines+' 行）。'+
      '用 grep 按关键词筛选，或用 read(offset, limit) 分段读取。勿重复抓取同一地址。';
  }
  async function describe(call, result) {
    const prefix = 'Command: ' + call.input.command + '\n';
    const body = result.content.startsWith(prefix) ? result.content.slice(prefix.length) : '';
    const exit = /^Exit: (-?\d+|null)(?:\n|$)/.exec(body)?.[1];
    const interrupted = /^\[(?:Error|Timeout|Cancelled)\]/i.test(body);
    const failed = result.isError || interrupted || (exit !== undefined && exit !== '0');
    const manifest = result.metadata?.outputPath;
    const streams = /^Exit: (?:-?\d+|null)\nstdout recovery: ([^\r\n]+)\nstderr recovery: ([^\r\n]+)\nBoth artifacts are sealed with KODAX_CAPTURE_COMPLETE\.\n/.exec(body);
    const recovery = body.includes('[KODAX_RESULT_INCOMPLETE. Raw Bash output exceeded ');
    const spilled = recovery && result.metadata?.truncated && typeof manifest === 'string' &&
      dirname(manifest) === resolve(outputDir) && /-bash-recovery-manifest-[a-z0-9]+\.txt$/.test(basename(manifest)) && streams;
    const details = [exit === 'null' ? '无退出码' : exit !== undefined ? '退出码 ' + exit : ''];
    let content = result.content;
    if (spilled) {
      const lines = ['Exit: ' + exit];
      const number = ++sequence;
      let unavailable = false;
      for (const [index, name] of ['stdout', 'stderr'].entries()) {
        signal?.throwIfAborted();
        try {
          const copy = await copyStream(streams[index+1], outputDir, join(taskDir, name + '-' + number + '.txt'), redactStream, signal);
          if (!copy.length) { lines.push(name + ' 为空'); continue; }
          copies.set(copy.path, copy.stat);
          if (name === 'stderr') details.push('有 stderr');
          lines.push(name + ': ' + copy.path, name + ' 摘录：\n' + copy.preview);
        } catch {
          signal?.throwIfAborted();
          unavailable = true;
          lines.push(name + ' 未能完整回读');
        }
      }
      details.push(unavailable ? '日志回读不完整' : '日志可分段读取');
      lines.push('可在本轮用 read 的 offset / limit 核查以上日志。仅据已读取的内容判断结果。');
      content = lines.join('\n');
    } else if (recovery && /^Exit: (?:-?\d+|null)\nstdout recovery(?: unavailable)?: /.test(body)) {
      details.push('日志回读不完整');
      content = 'Exit: ' + exit + '\n输出过长，未取得可核验的完整日志。请按已取得的证据汇报，勿直接重跑有副作用的命令。';
    } else if (body.includes('\n[stderr]\n')) details.push('有 stderr');
    return { content: redact(content), failed, detail: details.filter(Boolean).join(' · '),
      replacedRecovery: recovery && content !== result.content };
  }
  return { allows, inDirectory, describe, boundedResult };
}
