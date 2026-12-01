import { copyFile, cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

// Chromium loads local ES modules. npm may hoist the package above this workspace.
const require = createRequire(import.meta.url);
const source = join(
  dirname(require.resolve('markdown-it/package.json')),
  'dist/browser/markdown-it.esm.min.mjs'
);
const vendor = new URL('../desktop/vendor/', import.meta.url);
await mkdir(vendor, { recursive: true });
await copyFile(source, new URL('markdown-it.mjs', vendor));
const purify = dirname(require.resolve('dompurify'));
await copyFile(join(purify, 'purify.es.mjs'), new URL('purify.mjs', vendor));
await copyFile(join(purify, '../LICENSE'), new URL('purify-LICENSE', vendor));
await copyFile(join(purify, '../LICENSE-MPL'), new URL('purify-LICENSE-MPL', vendor));
await cp(dirname(require.resolve('pinyin-pro/dist/esm/index.mjs')), new URL('pinyin/', vendor), { recursive: true });
await copyFile(join(dirname(require.resolve('pinyin-pro/package.json')), 'LICENSE'), new URL('pinyin/LICENSE', vendor));
const mermaid = dirname(require.resolve('mermaid/package.json'));
// Opaque file:// frames cannot load sibling scripts. Inline only these two known
// assets in a generated document and authorize their exact bytes in its CSP.
const scripts = await Promise.all([join(mermaid,'dist/mermaid.min.js'),new URL('../desktop/report-diagram.js',import.meta.url)]
  .map(async path=>(await readFile(path,'utf8')).replace(/\r\n?/g,'\n').replace(/<\/script/gi,'<\\/script')));
const hashes = scripts.map(s=>"'sha256-"+createHash('sha256').update(s).digest('base64')+"'").join(' ');
await writeFile(new URL('report-diagram.html',vendor),'<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src '+hashes+'; style-src \'unsafe-inline\'; img-src data:; base-uri \'none\'; form-action \'none\'">'+scripts.map(s=>'<script>'+s+'</script>').join(''));
await copyFile(join(mermaid,'LICENSE'),new URL('mermaid-LICENSE',vendor));
const katex = dirname(require.resolve('katex'));
await mkdir(new URL('katex/',vendor),{recursive:true});
for (const file of ['katex.mjs','katex.min.css','fonts'])
  await cp(join(katex,file),new URL('katex/'+file,vendor),{recursive:true});
await copyFile(join(katex,'../LICENSE'),new URL('katex/LICENSE',vendor));
