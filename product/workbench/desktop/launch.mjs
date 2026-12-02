import { spawn } from 'node:child_process';
import { sourceRuntime } from '../scripts/source-runtime.mjs';
import { fileURLToPath } from 'node:url';
const dir = fileURLToPath(new URL('../', import.meta.url));
const env = { ...process.env, KBOT_WORKBENCH_NODE: process.execPath };
delete env.ELECTRON_RUN_AS_NODE;
const app = spawn(await sourceRuntime(), [dir, ...process.argv.slice(2)], { env, stdio: 'inherit' });
app.once('error', () => {
  console.error('无法启动桌面');
  process.exitCode = 1;
});
app.once('exit', (code) => {
  process.exitCode = code ?? 1;
});
