import { copyFile, mkdir } from 'node:fs/promises';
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
