const primaryTypes = new Set('md markdown pdf docx xlsx pptx html htm csv tsv png jpg jpeg webp svg'.split(' '));
const imageTypes = new Set('png jpg jpeg webp svg gif'.split(' '));
const textTypes = new Set('txt py js mjs cjs ts sh ps1 bat json jsonl log yaml yml toml css xml'.split(' '));

function describe(path) {
  const parts = path.split(/[\\/]+/);
  const name = parts.pop();
  const ext = /\.([^.]+)$/.exec(name)?.[1].toLowerCase() || '';
  const primary = primaryTypes.has(ext) && !parts.some(p => p !== '.' && p !== '..' && /^[_.]/.test(p));
  const kind = imageTypes.has(ext) ? 'image' : ['md','markdown','html','htm'].includes(ext) ? 'document' :
    ['pdf','docx','xlsx','pptx','csv','tsv'].includes(ext) ? 'office' : textTypes.has(ext) ? 'text' : '';
  const label = ['md','markdown'].includes(ext) ? 'Markdown' : ext ? ext.toUpperCase() : '本机文件';
  const folders = parts.filter(p => p && p !== '.' && !/^[A-Za-z]:$/.test(p));
  return {path, name, ext, kind, label, primary, folder:folders.slice(-2).join('/')};
}

function uniqueFiles(paths) {
  const seen = new Set(), files = [];
  for (const path of paths) {
    if (typeof path !== 'string' || !path) continue;
    const key = /^(?:[A-Za-z]:[\\/]|[\\/]{2})/.test(path) ? path.replaceAll('\\','/').toLowerCase() : path;
    if (!seen.has(key)) { seen.add(key); files.push(describe(path)); }
  }
  return files;
}

export function replyFiles(paths, body = '') {
  const files = uniqueFiles(paths);
  const mentioned = body.toLowerCase();
  const rank = f => Number(mentioned.includes(f.name.toLowerCase()));
  const primary = files.filter(f=>f.primary).sort((a,b)=>rank(b)-rank(a));
  const supporting = files.filter(f=>!f.primary);
  const visible = (primary.length ? primary : supporting).slice(0,2);
  return {visible, hidden:[...primary,...supporting].filter(f=>!visible.includes(f))};
}

export function chatFiles(files, links) {
  const latest = links.filter(l=>l.kind==='files').sort((a,b)=>b.seq-a.seq);
  return uniqueFiles([...latest.map(l=>l.ref), ...files.map(f=>f.path)]);
}

export function previewKind(path) { return describe(path).kind; }
