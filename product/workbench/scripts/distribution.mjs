import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { createReadStream, existsSync } from 'node:fs';
import { access, lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const project = await realpath(fileURLToPath(new URL('..', import.meta.url)));
const output = join(project, 'dist');
const action = process.argv[2];
if (!['clean', 'build', 'release'].includes(action)) throw Error('请选择 clean、build 或 release');

async function ordinaryDirectory(path) {
  const entry = await lstat(path).catch((error) => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (entry && (!entry.isDirectory() || entry.isSymbolicLink() || (await realpath(path)) !== path))
    throw Error('输出路径须为普通目录：' + path);
  return Boolean(entry);
}
if ((await ordinaryDirectory(output)) && action === 'clean') {
  await rm(output, { recursive: true, maxRetries: 3 });
}
if (action === 'clean') process.exit(0);
if (process.platform !== 'win32' || process.arch !== 'x64')
  throw Error('本发行目标需要 Windows x64');

function run(command, args) {
  const result = spawnSync(command, args, { stdio: 'inherit', cwd: project });
  if (result.error) throw result.error;
  if (result.status !== 0) throw Error(command + ' 失败，退出码 ' + result.status);
}
async function sha256(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}
const { version } = JSON.parse(await readFile(join(project, 'package.json'), 'utf8'));
const { build, Platform, Arch } = await import('electron-builder');
const { default: electron } = await import('electron');
await import('./renderer-dependency.mjs');
await mkdir(output, { recursive: true });
const checksum = join(output, 'SHA256SUMS.txt');
if (action === 'release') await rm(checksum, { force: true });
await build({
  projectDir: project,
  targets: Platform.WINDOWS.createTarget(
    action === 'release' ? ['nsis', 'zip'] : ['dir'],
    Arch.x64
  ),
  publish: 'never',
  config: {
    publish: null,
    appId: 'ai.kodax.kbot.workbench',
    productName: 'KBot',
    directories: { output },
    electronDist: dirname(electron),
    // The separate Node Host and SDK resources must be addressable by physical path.
    asar: false,
    npmRebuild: false,
    files: [
      'desktop/**/*',
      '!desktop/launch.mjs',
      'core/**/*',
      'engines/**/*.mjs',
      '!**/*.test.mjs',
      'host.mjs',
      'package.json',
    ],
    extraResources: ['LICENSE', 'NOTICE']
      .filter((name) => name === 'LICENSE' || existsSync(join(project, '../..', name)))
      .map((name) => ({ from: '../../' + name, to: 'licenses/KBot/' + name })),
    win: { icon: 'desktop/icons/kbot.ico', artifactName: 'KBot-${version}-windows-${arch}.${ext}' },
    nsis: {
      differentialPackage: false,
      oneClick: false,
      perMachine: false,
      runAfterFinish: false,
      allowToChangeInstallationDirectory: true,
    },
  },
});
if (action === 'release') {
  const base = 'KBot-' + version + '-windows-x64';
  const files = [base + '.zip', base + '.exe'];
  const temp = await realpath(await mkdtemp(join(tmpdir(), 'kbot-release-')));
  try {
    run('tar.exe', ['-xf', join(output, files[0]), '-C', temp]);
    const exe = join(temp, 'KBot.exe');
    await access(exe);
    run(process.execPath, ['test/desktop.mjs', exe]);
    const lines = await Promise.all(
      files.map(async (name) => (await sha256(join(output, name))) + '  ' + name)
    );
    await writeFile(checksum, lines.join('\n') + '\n', 'utf8');
    console.log('发布包已通过原生桌面回归。\n' + lines.join('\n'));
  } finally {
    if (dirname(temp) === (await realpath(tmpdir())) && (await ordinaryDirectory(temp)))
      await rm(temp, { recursive: true, maxRetries: 5, retryDelay: 300 });
  }
}
