import { existsSync, statSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { homedir } from 'node:os';
import { discoverSkills, loadFullSkill, parseSkillMarkdown, SkillRegistry } from '@kodax-ai/kodax/skills';

import { readablePathGuard, workbenchPrivatePaths } from '../../core/path-policy.mjs';

const inside = (base,path) => {
  const rel=relative(base,path);
  return !isAbsolute(rel) && rel!=='..' && !rel.startsWith('..'+sep);
};

export const sharedSkillsDirectory=()=>join(homedir(),'.agents','skills');

// Supply only verified leaves to SDK discovery. In particular a linked SKILL.md
// must pass the private-file guard before the SDK reads its frontmatter.
export async function discoverSkillCatalog({dataRoot,workspace,legacySkills={},sharedSkillsDir=sharedSkillsDirectory(),guard=readablePathGuard(dataRoot,workbenchPrivatePaths(dataRoot))}) {
  const candidates=[], visited=new Set();
  const installed=join(dataRoot,'skills');
  const registered=new Map(Object.entries(legacySkills).map(([name,path])=>[path,name]));
  async function visit(alias,source,base) {
    if (!existsSync(alias)) return;
    let dir,items;
    try {
      dir=guard(alias);
      if (source==='shared' ? inside(dataRoot,dir) && !inside(base,dir) : !inside(base,dir)) return;
      if (visited.has(dir)) return;
      visited.add(dir);
      items=await readdir(dir,{withFileTypes:true});
    } catch { return; }
    if (items.some(i=>i.name==='SKILL.md')) {
      const entryPath=join(dir,'SKILL.md');
      try { if (guard(entryPath)!==entryPath || !statSync(entryPath).isFile()) return; } catch { return; }
      candidates.push({path:dir,entryPath,source,directoryAlias:alias,alias:registered.get(entryPath)});
      return;
    }
    for(const item of items.sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0)) {
      if (!item.name.startsWith('.') && item.name!=='node_modules' && (item.isDirectory() || item.isSymbolicLink()))
        await visit(join(alias,item.name),source,base);
    }
  }
  await visit(installed,'workbench',installed);
  for(const [entry,name] of registered) {
    if(!isAbsolute(entry) || inside(installed,entry)) continue;
    try {
      const entryPath=guard(entry);
      if (!statSync(entryPath).isFile()) continue;
      const path=dirname(entryPath);
      candidates.push({path,entryPath,source:'legacy',directoryAlias:dirname(entry),alias:name});
    } catch { /* A missing or private old reference is not a loadable skill. */ }
  }
  await visit(sharedSkillsDir,'shared',sharedSkillsDir);
  if (workspace) for(const folder of ['.kodax','.agents'])
    await visit(join(workspace,folder,'skills'),'project',workspace);
  const leaves=candidates.filter(c=>basename(c.entryPath)==='SKILL.md').map(c=>c.path);
  const {skills:native}=await discoverSkills(undefined,{projectPaths:leaves,userPaths:[],pluginPaths:[],builtinPath:''});
  const byPath=new Map([...native.values()].map(s=>[s.path,s]));
  const chosen=new Map(), roots=[];
  for(const item of candidates) {
    const meta=basename(item.entryPath)==='SKILL.md' && byPath.get(item.path);
    const name=item.alias || meta?.name;
    const selected=Boolean(name && !chosen.has(name));
    if (basename(item.entryPath)==='SKILL.md' && (selected || item.source==='shared'))
      roots.push({path:item.path,alias:item.directoryAlias,readable:selected});
    if (!selected) continue;
    // Aliased and pre-frontmatter installations remain readable without rewriting the original.
    chosen.set(name,{name,description:meta?.description || '按已安装的技能说明办理',argumentHint:meta?.argumentHint || '',
      path:item.path,entryPath:item.entryPath,source:item.source,legacyBody:!meta,disableModelInvocation:!!meta?.disableModelInvocation});
  }
  return {skills:[...chosen.values()],roots,sharedDir:sharedSkillsDir,sharedExists:existsSync(sharedSkillsDir)};
}

// Normalize older folder/ZIP manifests only in the new managed copy.
export function prepareSkillManifest(text,fallback) {
  if(!text.trim() || text.includes('\0')) throw Error('SKILL.md 需要包含 UTF-8 文本说明');
  try {return {name:parseSkillMarkdown(text).frontmatter.name};} catch {
    const header=/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
    const added=[];
    if(!/^name:/m.test(header?.[1] || '')) added.push('name: '+JSON.stringify(fallback));
    if(!/^description:/m.test(header?.[1] || '')) added.push('description: '+JSON.stringify(fallback+' 的工作说明'));
    const normalized=header ? text.replace(/^---\r?\n/,'---\n'+added.join('\n')+'\n') :
      '---\n'+added.join('\n')+'\n---\n'+text;
    try {return {name:parseSkillMarkdown(normalized).frontmatter.name,text:normalized};}
    catch {throw Error('SKILL.md 的名称或描述无效，请检查 YAML 文件头');}
  }
}

export async function listSkills(options) { return (await discoverSkillCatalog(options)).skills; }

// The SDK owns prompt formatting, invocation, arguments and expansion. The view
// restricts lookups to the catalog that was authorized for this particular run.
export class RunSkillRegistry extends SkillRegistry {
  constructor(skills,guard) {
    super();
    this.entries=new Map(skills.filter(s=>!s.disableModelInvocation).map(s=>[s.name,s]));
    this.guard=guard;
  }
  get size(){return this.entries.size;}
  get(name){return this.entries.get(name);}
  has(name){return this.entries.has(name);}
  list(){return [...this.entries.values()];}
  async discover(){} // Already discovered; never fall back to ambient SDK sources.
  async loadFull(name) {
    const item=this.get(name);
    if(!item || this.guard(item.entryPath)!==item.entryPath) throw Error('技能已变更，请刷新技能目录');
    if(!item.legacyBody) {
      for(const folder of ['scripts','references','assets','templates','resources']) {
        const dir=join(item.path,folder);
        if(existsSync(dir) && !inside(item.path,this.guard(dir))) throw Error('技能资源路径越界');
      }
      const full=await loadFullSkill(item.path,item.source==='project'?'project':'user');
      if(!full) throw Error('技能说明已变更，请刷新技能目录');
      // Frontmatter command hooks execute outside a normal KBot tool call.
      if(Object.values(full.hooks || {}).some(hooks=>hooks.length))
        throw Error('该技能含自动命令钩子，请通过工作台命令工具单独执行。');
      return {...full,name};
    }
    const content=await readFile(item.entryPath,'utf8');
    return {...item,skillFilePath:item.entryPath,loaded:true,content,rawContent:content};
  }
}
