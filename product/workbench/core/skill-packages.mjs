import { createWriteStream } from 'node:fs';
import { access, copyFile, lstat, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const maxBytes = 512 * 1024 * 1024;
const maxEntries = 32768;
const unsafePart = /[<>:"|?*\\\x00-\x1f]|[. ]$|^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;
const ignored = name => name === '__MACOSX' || name === '.DS_Store';
const inside = (base,file) => {
  const rel = relative(base,file);
  return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep));
};

// The directory name is generated locally. A package's declared name never becomes a path.
export function skillPackages(root,guard) {
  const home = join(root,'skills');
  async function discard(entry) {
    const dir = dirname(entry);
    if (basename(entry) !== 'SKILL.md' || dir===home || !inside(home,dir)) return;
    if (await realpath(dir)!==dir || await realpath(entry)!==entry) throw Error('技能目录已改变。');
    if (await realpath(home) !== join(await realpath(root),'skills')) throw Error('技能安装目录已改变。');
    await rm(dir,{recursive:true,force:true});
  }
  async function install(source,prepare,folder) {
    if (typeof source !== 'string' || !isAbsolute(source)) throw Error('请选择技能文件夹或 ZIP 压缩包。');
    const path = guard(source);
    const stat = await lstat(path).catch(()=>null);
    if (!stat || !(stat.isDirectory() || (stat.isFile() && extname(path).toLowerCase() === '.zip')))
      throw Error('请选择含 SKILL.md 的文件夹或 ZIP 压缩包。');
    await mkdir(home,{recursive:true});
    const realHome = await realpath(home);
    if (realHome !== join(await realpath(root),'skills') || inside(path,realHome))
      throw Error('请选择独立的技能文件夹，并检查本机技能安装目录。');
    const dir = await mkdtemp(join(home,'.install-'));
    const entry = join(dir,'SKILL.md');
    let count = 0, bytes = 0;
    const budget = size => {
      bytes += size;
      if (++count > maxEntries || bytes > maxBytes) throw Error('技能包超过 32,768 项或 512 MiB。');
    };
    async function copyFolder(folder,dest) {
      for (const item of await readdir(folder,{withFileTypes:true})) {
        if (ignored(item.name) || item.name === '.git') continue;
        const src = join(folder,item.name), target = join(dest,item.name);
        if (item.isSymbolicLink() || (!item.isFile() && !item.isDirectory())) throw Error('技能目录包含链接或特殊文件。');
        const safe = guard(src);
        budget(item.isFile() ? (await lstat(safe)).size : 0);
        if (item.isDirectory()) { await mkdir(target); await copyFolder(safe,target); }
        else await copyFile(safe,target);
      }
    }
    try {
      let fallback = basename(path,extname(path));
      if (stat.isDirectory()) {
        fallback = basename(path);
        await access(guard(join(path,'SKILL.md'))).catch(()=>{throw Error('所选目录中找不到 SKILL.md。');});
        await copyFolder(path,dir);
      } else {
        if (stat.size > maxBytes) throw Error('ZIP 文件超过 512 MiB。');
        const {default:JSZip} = await import('jszip');
        const zip = await JSZip.loadAsync(await readFile(path)).catch(()=>{throw Error('无法读取 ZIP，请检查文件是否完整或加密。');});
        const files = Object.values(zip.files).filter(item => !ignored(item.name.split('/')[0]) && !ignored(basename(item.name)));
        if (files.length > maxEntries) throw Error('技能包文件数量过多。');
        for (const file of files) {
          const raw = (file.unsafeOriginalName || file.name).replace(/\/$/,'');
          if (raw.split('/').some(p=>!p || p==='.' || p==='..' || unsafePart.test(p)) ||
              (Number(file.unixPermissions) & 0o170000) === 0o120000) throw Error('ZIP 包含无效路径或链接。');
        }
        const entries = files.filter(f => !f.dir && /^(?:[^/]+\/)?SKILL\.md$/.test(f.name));
        const manifest = entries.find(f=>f.name==='SKILL.md') ?? (entries.length===1 && entries[0]);
        if (!manifest) throw Error('请选择只包含一个技能的 ZIP，根目录或一层子目录中须有 SKILL.md。');
        const prefix = manifest.name.slice(0,-'SKILL.md'.length);
        if(prefix) fallback=prefix.slice(0,-1);
        for (const file of files) {
          if (!file.name.startsWith(prefix) || file.name === prefix) continue;
          const target = resolve(dir,file.name.slice(prefix.length));
          if (!inside(dir,target)) throw Error('ZIP 路径无效。');
          await mkdir(file.dir ? target : dirname(target),{recursive:true});
          if (file.dir) continue;
          budget(0);
          await pipeline(file.nodeStream(),new Transform({transform(chunk,encoding,next) {
            bytes+=chunk.length;
            next(bytes>maxBytes ? Error('技能解压后超过 512 MiB。') : null,chunk);
          }}),createWriteStream(target,{flags:'wx'}));
        }
      }
      const original=await readFile(entry,'utf8');
      const {name,text}=await prepare(original.replace(/^\uFEFF/,''),fallback);
      if(text!==undefined) await writeFile(entry,text,'utf8');
      if(folder && !/^legacy-[a-f0-9]{64}$/.test(folder))throw Error('技能安装目录名无效');
      await rename(dir,join(home,folder || 'pkg-'+basename(dir).slice('.install-'.length)));
      return name;
    } catch(error) {
      if(dirname(dir)===home && await realpath(home)===join(await realpath(root),'skills'))
        await rm(dir,{recursive:true,force:true});
      throw error;
    }
  }
  return {install,discard};
}
