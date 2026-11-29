import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  access,
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

test('clean 只删除工作台产物，重复运行安全，拒绝重定向的输出目录', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'kbot-clean-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const scripts = join(root, 'scripts'),
    dist = join(root, 'dist'),
    profile = join(root, 'profile');
  for (const dir of [scripts, dist, profile, join(root, 'node_modules')]) await mkdir(dir);
  const entry = join(scripts, 'distribution.mjs');
  await copyFile(new URL('../scripts/distribution.mjs', import.meta.url), entry);
  await writeFile(join(dist, 'artifact'), 'old');
  await writeFile(join(profile, 'note'), 'keep');
  const clean = () => spawnSync(process.execPath, [entry, 'clean'], { encoding: 'utf8' });
  assert.equal(clean().status, 0);
  await assert.rejects(access(dist), { code: 'ENOENT' });
  assert.equal(clean().status, 0);
  await symlink(profile, dist, process.platform === 'win32' ? 'junction' : 'dir');
  assert.notEqual(clean().status, 0);
  assert.equal(await readFile(join(profile, 'note'), 'utf8'), 'keep');
  await access(join(root, 'node_modules'));
});
