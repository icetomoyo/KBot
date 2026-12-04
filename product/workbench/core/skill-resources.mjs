import { isAbsolute, relative, resolve, sep } from 'node:path';
import { statSync } from 'node:fs';

function within(dir,path) {
  const r=relative(dir,path);
  return !isAbsolute(r) && r!=='..' && !r.startsWith('..'+sep);
}

export function skillResource(catalog,workspace,input,actual,write=false) {
  const requested=resolve(workspace,input);
  const roots=catalog.roots;
  if(catalog.skills.some(s=>s.disabled && (s.entryPath===actual || (!s.legacyBody && within(s.path,actual)))))
    throw Object.assign(Error('当前同事未启用此技能'),{code:'E_SKILL_PATH'});
  if(roots.some(({alias,path})=>(within(alias,requested) || within(path,requested)) && !within(path,actual)))
    throw Object.assign(Error('技能资源路径不能离开所属目录'),{code:'E_SKILL_PATH'});
  for(const {path,readable} of roots) {
    if(!within(path,actual)) continue;
    if(write) throw Object.assign(Error('技能资源只读且必须位于该技能目录内'),{code:'E_SKILL_PATH'});
    if(readable===false) continue;
    return statSync(actual,{throwIfNoEntry:false})?.isFile();
  }
  if(write && catalog.sharedDir && (within(catalog.sharedDir,requested) || within(catalog.sharedDir,actual)))
    throw Object.assign(Error('共享技能目录只读'),{code:'E_SKILL_PATH'});
  const entry=catalog.skills.some(s=>s.entryPath===actual);
  if(write && entry) throw Object.assign(Error('技能说明只读'),{code:'E_SKILL_PATH'});
  return entry;
}
