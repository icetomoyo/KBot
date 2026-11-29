import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const dir = fileURLToPath(new URL('../', import.meta.url));
if (
  !existsSync(new URL('../node_modules/@kodax-ai/kodax/package.json', import.meta.url)) ||
  !existsSync(new URL('../node_modules/electron/package.json', import.meta.url))
) {
  const pnpm = process.env.npm_execpath;
  if (!pnpm) throw Error('请从仓库根目录使用 pnpm --dir product/workbench start');
  const result = spawnSync(process.execPath, [pnpm, 'install', '--frozen-lockfile'], {
    cwd: dir,
    stdio: 'inherit',
  });
  if (result.status !== 0) process.exit(result.status ?? 1);
}
const { default: electron } = await import('electron');
const env = { ...process.env, KBOT_WORKBENCH_NODE: process.execPath };
delete env.ELECTRON_RUN_AS_NODE;
const app = spawn(electron, [dir, ...process.argv.slice(2)], { env, stdio: 'inherit' });
app.once('error', () => {
  console.error('无法启动桌面');
  process.exitCode = 1;
});
app.once('exit', (code) => {
  process.exitCode = code ?? 1;
});
