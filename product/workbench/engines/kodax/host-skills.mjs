import {existsSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {parseSkillMarkdown} from '@kodax-ai/kodax/skills';
import {prepareSkillManifest} from './skills.mjs';
import {skillPackages} from '../../core/skill-packages.mjs';
import {lstat,mkdir,mkdtemp,readFile,readdir,realpath,rename,rm,writeFile} from 'node:fs/promises';
import {homedir,tmpdir} from 'node:os';
import {basename,dirname,isAbsolute,join,relative,sep} from 'node:path';

const within=(base,path)=>{const rel=relative(base,path);return !isAbsolute(rel) && rel!=='..' && !rel.startsWith('..'+sep);};

export async function nativeSkills(root,query) {
  const home=join(root,'kodax-host','skills'),old=join(root,'skills');
  await mkdir(home,{recursive:true});
  if(await realpath(home)!==home)throw Error('技能安装目录已改变');
  if(existsSync(old)){
    if(await realpath(old)!==old)throw Error('旧技能目录已改变');
    for(const item of await readdir(old,{withFileTypes:true})){
      if(item.name.startsWith('.') || !item.isDirectory())continue;
      const source=join(old,item.name);
      if(!existsSync(join(source,'SKILL.md')))continue;
      const destination=join(home,item.name);
      if(existsSync(destination))throw Error('迁移技能时存在同名目录：'+item.name);
      await rename(source,destination);
    }
  }
  async function discoverSkillCatalog({workspace,guard}={}){
    const sharedDir=join(homedir(),'.agents','skills');
    const realRoot=await realpath(root).catch(()=>root);
    const realHome=await realpath(home).catch(()=>home);
    const realShared=await realpath(sharedDir).catch(()=>sharedDir);
    const {items}=await query('skill.list',workspace?{projectRoot:workspace}:{});
    const skills=[],roots=[];
    for(const item of items){
      if(!item.path)continue;
      const alias=item.path;
      const source=within(home,alias)?'workbench':within(sharedDir,alias)?'shared':item.source;
      const realDir=await realpath(alias).catch(()=>null);
      if(!realDir)continue;
      if(source==='workbench' && !within(realHome,realDir))continue;
      if(source==='shared' && within(realRoot,realDir) && !within(realShared,realDir))continue;
      const rawEntry=join(alias,'SKILL.md');
      const stat=await lstat(rawEntry).catch(()=>null);
      const entryPath=stat?.isFile() && stat.nlink===1 ? await realpath(rawEntry).catch(()=>null) : null;
      if(!entryPath || entryPath!==join(realDir,'SKILL.md'))continue;
      if(guard && source!=='workbench'){
        try { if(guard(entryPath)!==entryPath)continue; } catch { continue; }
      }
      skills.push({...item,path:realDir,entryPath,source});
      roots.push({path:realDir,alias,readable:true});
    }
    return {skills,roots,sharedDir,sharedExists:existsSync(sharedDir)};
  }
  async function migrateLinks(links,guard){
    const remaining={};
    const packages=skillPackages(dirname(home),guard);
    for(const [name,source] of Object.entries(links)){
      const folder='legacy-'+createHash('sha256').update(JSON.stringify([name,source])).digest('hex');
      if(existsSync(join(home,folder,'SKILL.md')))continue;
      if(!existsSync(source)){
        if(!within(old,source) || !existsSync(join(home,relative(old,source))))remaining[name]=source;
        continue;
      }
      const file=guard(source);
      if(!(await lstat(file)).isFile())throw Error('旧技能说明不是普通文件');
      const temp=await mkdtemp(join(tmpdir(),'kbot-skill-import-'));
      try{
        let directory=dirname(file);
        if(basename(file)!=='SKILL.md'){
          directory=temp;
          await writeFile(join(temp,'SKILL.md'),await readFile(file));
        }
        await packages.install(directory,text=>{
          const manifest=prepareSkillManifest(text,name);
          const original=manifest.text || text;
          const normalized=original.replace(/^name:[^\r\n]*/m,'name: '+JSON.stringify(name));
          if(parseSkillMarkdown(normalized).frontmatter.name!==name)throw Error('旧技能名称无法迁移');
          return {name,text:normalized};
        },folder);
      }finally{await rm(temp,{recursive:true,force:true});}
    }
    return remaining;
  }
  return {home,discoverSkillCatalog,migrateLinks};
}
