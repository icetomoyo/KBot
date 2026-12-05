import { lstatSync, readdirSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path';

const inside = (root, path) => {
  const rel = relative(root, path);
  return rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel);
};
export const internalWorkspaceName = name => name.startsWith('.') || name.startsWith('~$') ||
  ['node_modules','__pycache__'].includes(name.toLowerCase());

export function localWorkspaceFile(workspace,path,guard,redact) {
  if (!workspace || typeof path!=='string' || !isAbsolute(path)) return null;
  const name=relative(workspace,path);
  if (!name || isAbsolute(name) || name.split(sep).some(internalWorkspaceName)) return null;
  try {
    const info=lstatSync(path);
    if (!info.isFile() || info.nlink!==1 || redact(path)!==path) return null;
    const canonical=guard(path);
    if (relative(path,canonical)!=='' || redact(canonical)!==canonical) return null;
    return {path:canonical,modified:info.mtimeMs,workspacePath:name};
  } catch { return null; }
}
const deniedPath = (code, message) => Object.assign(Error(message), { code });
function canonical(path) {
  const tail = [];
  let dir = path;
  while (!lstatSync(dir, { throwIfNoEntry: false })) {
    const parent = dirname(dir);
    if (parent === dir) throw Error('无法解析文件根目录');
    tail.unshift(basename(dir));
    dir = parent;
  }
  return join(realpathSync.native(dir), ...tail);
}
export function workbenchPrivatePaths(root) {
  return [
    'auth.json',
    'auth.json.tmp',
    'workbench.sqlite',
    'workbench.sqlite-journal',
    'workbench.sqlite-wal',
    'workbench.sqlite-shm',
    'mcp-cache',
    'doc-cache',
    'engine-state',
    'kodax-host',
  ].map((f) => join(root, f));
}

// The parent may also be a junction. Check its identity even when the Bot directory is absent.
export function botWorkspaceDirectory(root,id) {
  if(typeof id!=='string' || !/^[a-z\d_-]+$/i.test(id) || /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(id))
    throw Error('同事工作区路径无效');
  const bots=join(realpathSync.native(root),'bots'), target=join(bots,id);
  for(const path of [bots,target]) {
    const info=lstatSync(path,{throwIfNoEntry:false});
    if(!info) return null;
    if(!info.isDirectory() || info.isSymbolicLink() || relative(path,realpathSync.native(path))!=='')
      throw Error('同事工作区目录包含链接或异常路径，请检查后重试');
  }
  return target;
}

// Consult live identities only for multiply-linked files; the store may rotate files.
function containsIdentity(path, target) {
  const info = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  if (!info || info.isSymbolicLink()) return false;
  if (info.isFile()) return info.dev === target.dev && info.ino === target.ino;
  return info.isDirectory() && readdirSync(path).some(name => containsIdentity(join(path, name), target));
}
export function workspacePathGuard(workspace, protectedPaths) {
  const denied = [
    ...new Set([
      ...protectedPaths,
      ...protectedPaths.filter((p) => p.endsWith('.sqlite')).map((p) => p + '-journal'),
    ]),
  ];
  return (input, recursive = false) => {
    const path = resolve(workspace, input);
    if (
      process.platform === 'win32' &&
      (/^\\\\/.test(path) ||
        path
          .slice(parse(path).root.length)
          .split(sep)
          .some((s) => /[:]|[ .]$/.test(s)))
    )
      throw deniedPath('E_PATH_ALIAS', '请使用普通的本机文件路径');
    const actual = canonical(path);
    if (!isAbsolute(input) && !inside(canonical(workspace), actual))
      throw deniedPath('E_WORKSPACE_PATH', '相对路径不能离开工作目录');
    if (
      [actual, path].some(
        (p) =>
          /^auth\.json(?:\.tmp)?$/i.test(basename(p)) ||
          denied.some(d => inside(d,p) || inside(canonical(d),p) ||
            (recursive && (inside(p,d) || inside(p,canonical(d)))))
      )
    )
      throw deniedPath('E_PRIVATE_PATH', '工作台私有路径不可访问');
    return actual;
  };
}

export function readablePathGuard(workspace, protectedPaths) {
  const guard = workspacePathGuard(workspace,protectedPaths);
  const denied = new Set([...protectedPaths,...protectedPaths.filter(p=>p.endsWith('.sqlite')).map(p=>p+'-journal')]);
  return (input, recursive = false) => {
    const actual = guard(input, recursive);
    const info = lstatSync(actual, { bigint: true, throwIfNoEntry: false });
    if (info?.isFile() && info.nlink > 1n && Array.from(denied).some(d => containsIdentity(canonical(d), info)))
      throw deniedPath('E_PRIVATE_PATH', '工作台私有文件不可访问');
    return actual;
  };
}
