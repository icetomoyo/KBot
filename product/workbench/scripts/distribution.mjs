import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { createReadStream, existsSync } from 'node:fs';
import { access, lstat, mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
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

const supportedPlatforms = {
  win32: { osLabel: 'windows', arches: ['x64', 'arm64'], releaseTargets: ['nsis', 'zip'] },
  darwin: { osLabel: 'mac', arches: ['arm64', 'x64'], releaseTargets: ['dmg', 'zip'] },
  linux: { osLabel: 'linux', arches: ['x64', 'arm64'], releaseTargets: ['AppImage', 'deb'] },
};
const platformSpec = supportedPlatforms[process.platform];
if (!platformSpec || !platformSpec.arches.includes(process.arch))
  throw Error(`当前平台不受支持：${process.platform} ${process.arch}`);

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: 'inherit', cwd: project, ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) throw Error(command + ' 失败，退出码 ' + result.status);
  return result;
}
async function sha256(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}
async function assertNonEmptyFile(file) {
  const info = await stat(file);
  if (!info.isFile() || info.size <= 0) throw Error('发布产物为空或缺失：' + file);
}

const { version } = JSON.parse(await readFile(join(project, 'package.json'), 'utf8'));
const { build, Platform, Arch } = await import('electron-builder');
const require = createRequire(import.meta.url);
const electronDist = join(dirname(require.resolve('electron/package.json')), 'dist');
await import('./renderer-dependency.mjs');
await mkdir(output, { recursive: true });

const platformEnum = {
  win32: Platform.WINDOWS,
  darwin: Platform.MAC,
  linux: Platform.LINUX,
}[process.platform];
const archEnum = {
  x64: Arch.x64,
  arm64: Arch.arm64,
}[process.arch];
const checksum = join(output, 'SHA256SUMS.txt');
const platformChecksum = join(output, `SHA256SUMS-${platformSpec.osLabel}-${process.arch}.txt`);
if (action === 'release') {
  await rm(checksum, { force: true });
  await rm(platformChecksum, { force: true });
}

await build({
  projectDir: project,
  targets: platformEnum.createTarget(
    action === 'release' ? platformSpec.releaseTargets : ['dir'],
    archEnum
  ),
  publish: 'never',
  config: {
    publish: null,
    appId: 'ai.kodax.kbot.workbench',
    productName: 'KBot',
    directories: { output },
    electronDist,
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
    win: {
      icon: 'desktop/icons/kbot.ico',
      artifactName: 'KBot-${version}-windows-${arch}.${ext}',
    },
    nsis: {
      differentialPackage: false,
      oneClick: false,
      perMachine: false,
      runAfterFinish: false,
      allowToChangeInstallationDirectory: true,
    },
    mac: {
      icon: 'desktop/icons/kbot-512.png',
      category: 'public.app-category.productivity',
      artifactName: 'KBot-${version}-mac-${arch}.${ext}',
      ...(process.env.CSC_LINK
        ? { hardenedRuntime: true, gatekeeperAssess: false }
        : { identity: null }),
    },
    dmg: {
      artifactName: 'KBot-${version}-mac-${arch}.${ext}',
    },
    linux: {
      icon: 'desktop/icons/kbot-512.png',
      executableName: 'kbot',
      category: 'Utility',
      maintainer: 'KodaX-AI <maintainers@kodax.ai>',
      artifactName: 'KBot-${version}-linux-${arch}.${ext}',
    },
  },
});

if (action === 'release') {
  const base = `KBot-${version}-${platformSpec.osLabel}-${process.arch}`;
  const files =
    process.platform === 'win32'
      ? [base + '.zip', base + '.exe']
      : process.platform === 'darwin'
        ? [base + '.zip', base + '.dmg']
        : [base + '.AppImage', base + '.deb'];

  for (const name of files) await assertNonEmptyFile(join(output, name));

  const temp = await realpath(await mkdtemp(join(tmpdir(), 'kbot-release-')));
  try {
    if (process.platform === 'win32') {
      run('tar.exe', ['-xf', join(output, files[0]), '-C', temp]);
      const exe = join(temp, 'KBot.exe');
      await access(exe);
      if (process.env.KBOT_SKIP_PACKAGED_DESKTOP_TEST !== '1')
        run(process.execPath, ['test/desktop.mjs', exe]);
    } else if (process.platform === 'darwin') {
      run('ditto', ['-xk', join(output, files[0]), temp]);
      const bin = join(temp, 'KBot.app', 'Contents', 'MacOS', 'KBot');
      await access(bin);
      await access(join(temp, 'KBot.app', 'Contents', 'Resources', 'app', 'host.mjs'));
      if (process.env.KBOT_VERIFY_PACKAGED_DESKTOP === '1')
        run(process.execPath, ['test/desktop.mjs', bin]);
    } else if (process.platform === 'linux') {
      const listing = run('dpkg-deb', ['-c', join(output, files[1])], { stdio: ['ignore', 'pipe', 'inherit'] });
      const text = listing.stdout.toString('utf8');
      if (!text.includes('/opt/KBot/kbot') || !text.includes('resources/app/host.mjs'))
        throw Error('deb 安装包缺少预期可执行文件或 host.mjs');
    }

    const lines = await Promise.all(
      files.map(async (name) => (await sha256(join(output, name))) + '  ' + name)
    );
    const body = lines.join('\n') + '\n';
    await writeFile(checksum, body, 'utf8');
    await writeFile(platformChecksum, body, 'utf8');
    console.log(`发布包已通过校验（${platformSpec.osLabel}-${process.arch}）。\n` + lines.join('\n'));
  } finally {
    if (dirname(temp) === (await realpath(tmpdir())) && (await ordinaryDirectory(temp)))
      await rm(temp, { recursive: true, maxRetries: 5, retryDelay: 300 });
  }
}
