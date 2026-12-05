import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { lstat, mkdtemp, open, readdir, realpath, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, extname, isAbsolute, join, relative, sep } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { Worker, isMainThread, workerData } from 'node:worker_threads';
import { DatabaseSync } from 'node:sqlite';
import pkg from '../package.json' with { type: 'json' };

// VACUUM runs against its own WAL reader, leaving the Host event loop free for chat and approvals.
if (!isMainThread && workerData?.kbotVacuum) {
  const db = new DatabaseSync(workerData.database, {readOnly:true});
  try { db.prepare('VACUUM INTO ?').run(workerData.snapshot); }
  finally { db.close(); }
}
function snapshotDatabase(database, snapshot) {
  return new Promise((resolve,reject) => {
    const worker = new Worker(new URL(import.meta.url), {workerData:{kbotVacuum:true,database,snapshot}});
    worker.once('error',reject);
    worker.once('exit',code => code ? reject(Error('数据库快照未完成')) : resolve());
  });
}
const optionalStat = path => lstat(path,{bigint:true}).catch(error => {
  if (error.code !== 'ENOENT') throw error;
  return null;
});
const zipLimit = 0xffffffff;
const tooLarge = () => Error('工作区超过此 ZIP 格式的容量，请将大型工作文件单独备份。');

// Recheck identity at the time the zip stream actually consumes this entry.
function fileStream(path, expected, validate) {
  return Readable.from((async function* () {
    const file = await open(path,'r');
    try {
      const info = await file.stat({bigint:true});
      if (!info.isFile() || info.dev !== expected.dev || info.ino !== expected.ino ||
          info.size !== expected.size || info.mtimeNs !== expected.mtimeNs || (validate && !validate(path)))
        throw Error('备份期间文件发生变化，请稍后重试。');
      yield* file.createReadStream({autoClose:false});
      const end = await file.stat({bigint:true});
      if (end.size !== info.size || end.mtimeNs !== info.mtimeNs) throw Error('备份期间文件发生变化，请稍后重试。');
    } finally { await file.close(); }
  })());
}

export function backupData(root, guard, mcpBackup) {
  const database = join(root,'workbench.sqlite');
  const credentialFiles=['auth.json','kodax-host/auth.json'];
  function allowed(path) {
    try { return relative(path,guard(path)) === ''; }
    catch (e) {
      if (['E_PATH_ALIAS','E_PRIVATE_PATH','E_WORKSPACE_PATH'].includes(e.code)) return false;
      throw e;
    }
  }
  async function* walk(path, name) {
    const info = await optionalStat(path);
    if (!info || info.isSymbolicLink() || !allowed(path)) return;
    if (info.isFile()) { yield {path,name,info}; return; }
    if (!info.isDirectory()) return;
    yield {path,name:name+'/'};
    for (const child of await readdir(path)) {
      if (/[\\]/.test(child)) throw Error('工作区文件名含 ZIP 不支持的路径分隔符。');
      yield* walk(join(path,child), name+'/'+child);
    }
  }
  async function workspaceSize(path) {
    let bytes=0;
    for await (const item of walk(path,'bots')) bytes+=Number(item.info?.size || 0);
    return bytes;
  }
  async function dataSummary() {
    const workspaceBytes=await workspaceSize(join(await realpath(root),'bots'));
    return {root, databaseBytes:Number((await lstat(database)).size), workspaceBytes,
      hasCredentials: (await Promise.all(credentialFiles.map(name=>optionalStat(join(root,name))))).some(stat=>stat?.isFile())};
  }
  async function exportBackup({destination,includeCredentials=false}) {
    if (!destination || !isAbsolute(destination) || extname(destination).toLowerCase() !== '.zip')
      throw Error('请选择 ZIP 备份文件。');
    const directory = await realpath(dirname(destination)), target = join(directory,basename(destination));
    const bots = join(await realpath(root),'bots');
    const underBots = relative(bots,target);
    if (!underBots || (!isAbsolute(underBots) && underBots !== '..' && !underBots.startsWith('..'+sep)))
      throw Error('请选择同事工作区以外的位置保存备份，避免下次重复打包。');
    guard(target);
    const temp = await mkdtemp(join(tmpdir(),'kbot-backup-'));
    const output = join(directory,'.kbot-backup-'+randomUUID()+'.tmp');
    try {
      const {default:JSZip} = await import('jszip');
      const zip = new JSZip();
      const snapshot = join(temp,'workbench.sqlite');
      // The same SQLite snapshot restores each Bot's allowlists and their migration version together.
      await snapshotDatabase(database,snapshot);
      let entries = 0;
      function add(name,path,info,validate) {
        if (++entries >= 65535 || info?.size >= BigInt(zipLimit)) throw tooLarge();
        if (info) zip.file(name,fileStream(path,info,validate),{createFolders:false});
        else zip.folder(name);
      }
      add('workbench.sqlite',snapshot,await lstat(snapshot,{bigint:true}));
      for await (const item of walk(bots,'bots')) add(item.name,item.path,item.info,allowed);
      if(mcpBackup){
        const settings=mcpBackup(includeCredentials===true);
        if(Object.keys(settings.servers).length)zip.file('kodax-host/integrations/mcp.json',JSON.stringify(settings));
      }
      let secret=false;
      if(includeCredentials === true)for(const name of credentialFiles){
        const path=join(root,name), info=await optionalStat(path);
        if(!info)continue;
        if(!info.isFile())throw Error('凭据文件类型异常，未生成备份。');
        add(name,path,info);secret=true;
      }
      zip.file('manifest.json',JSON.stringify({version:pkg.version,exportedAt:new Date().toISOString(),includeCredentials:Boolean(secret)},null,2));
      let bytes = 0;
      const limit = new Transform({transform(chunk,encoding,done) {
        bytes += chunk.length;
        done(bytes >= zipLimit ? tooLarge() : null,chunk);
      }});
      await pipeline(zip.generateNodeStream({streamFiles:true,compression:'DEFLATE',compressionOptions:{level:1}}),
        limit,createWriteStream(output,{flags:'wx',mode:0o600}));
      await rename(output,target);
      return target;
    } finally {
      await Promise.all([rm(temp,{force:true,recursive:true}),rm(output,{force:true})]);
    }
  }
  return { dataSummary, exportBackup, workspaceSize };
}
