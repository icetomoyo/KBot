import electron from 'electron';
import { createHash } from 'node:crypto';
import { access, copyFile, link, mkdir, mkdtemp, readFile, readdir, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Explorer can use the executable's own icon even when the HWND declares a relaunch icon.
// Keep the source app live and the npm-managed Electron distribution untouched.
export async function sourceRuntime() {
  if (process.platform !== 'win32') return electron;
  const dist = dirname(electron);
  const icon = await readFile(new URL('../desktop/icons/kbot.ico', import.meta.url));
  const original = await stat(electron);
  const key = createHash('sha256').update(icon).update([electron,original.size,original.mtimeMs].join('|')).digest('hex').slice(0,16);
  const cache = fileURLToPath(new URL('../node_modules/.cache/kbot-runtime/', import.meta.url));
  const target = join(cache,key);
  const executable = join(target,'KBot.exe');
  try { await access(executable); return executable; }
  catch (error) { if (error.code !== 'ENOENT') throw error; }

  await mkdir(cache,{recursive:true});
  const stage = await mkdtemp(join(cache,'prepare-'));
  try {
    const pe = await import('resedit');
    const binary = pe.NtExecutable.from(await readFile(electron),{ignoreCert:true});
    const resources = pe.NtExecutableResource.from(binary);
    const images = pe.Data.IconFile.from(icon).icons.map(item => item.data);
    for (const group of resources.entries.filter(entry => entry.type === 14))
      pe.Resource.IconGroupEntry.replaceIconsForResource(resources.entries,group.id,group.lang,images);
    for (const version of pe.Resource.VersionInfo.fromEntries(resources.entries)) {
      for (const lang of version.getAllLanguagesForStringValues())
        version.setStringValues(lang,{FileDescription:'KBot',ProductName:'KBot',InternalName:'KBot',OriginalFilename:'KBot.exe'});
      version.outputToResourceEntries(resources.entries);
    }
    resources.outputResource(binary);
    await writeFile(join(stage,'KBot.exe'),new Uint8Array(binary.generate()));
    for (const entry of await readdir(dist,{withFileTypes:true})) {
      const from = join(dist,entry.name), to = join(stage,entry.name);
      if (from === electron) continue;
      if (entry.isDirectory()) await symlink(from,to,'junction');
      else await link(from,to).catch(() => copyFile(from,to));
    }
    try { await rename(stage,target); }
    catch (error) {
      // Another launch may have published its complete directory first.
      try { await access(executable); } catch { throw error; }
    }
  } finally {
    await rm(stage,{recursive:true,force:true});
  }
  return executable;
}
