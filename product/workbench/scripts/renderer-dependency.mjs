import { copyFile, cp, mkdir } from 'node:fs/promises';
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
