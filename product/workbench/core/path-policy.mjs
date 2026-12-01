import { lstatSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path';

const inside = (root, path) => {
  const rel = relative(root, path);
  return rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel);
};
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
export function readablePathGuard(workspace, protectedPaths) {
  const denied = [
    ...new Set([
      ...protectedPaths,
      ...protectedPaths.filter((p) => p.endsWith('.sqlite')).map((p) => p + '-journal'),
    ]),
  ];
  return (input) => {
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
          denied.some((d) => inside(d, p) || inside(canonical(d), p))
      )
    )
      throw deniedPath('E_PRIVATE_PATH', '工作台私有路径不可访问');
    const info = lstatSync(actual, { bigint: true, throwIfNoEntry: false });
    if (info?.isFile() && info.nlink > 1n) throw deniedPath('E_PRIVATE_PATH', '工作台私有文件不可访问');
    return actual;
  };
}
