import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';

export function authStore(root) {
  const path = join(root, 'auth.json');
  let keys;
  try {
    keys = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw Error('凭据文件无法读取');
    keys = {};
  }
  const redact = (value) =>
    Object.values(keys)
      .filter(Boolean)
      .reduce((s, k) => s.split(k).join('[已隐藏]'), String(value ?? ''));
  return {
    get: (id) => (Object.hasOwn(keys, id) ? keys[id] : ''),
    redact,
    stream(write) {
      let tail = '';
      return {
        push(chunk) {
          let text = redact(tail + chunk),
            keep = 0;
          for (const key of Object.values(keys)) {
            for (let n = Math.min(text.length, key.length - 1); n > keep; n--) {
              if (text.endsWith(key.slice(0, n))) {
                keep = n;
                break;
              }
            }
          }
          tail = keep ? text.slice(-keep) : '';
          text = keep ? text.slice(0, -keep) : text;
          if (text) write(text);
        },
        finish() {
          if (tail) write(tail);
          tail = '';
        },
      };
    },
    set(id, key) {
      const next = { ...keys };
      if (key) next[id] = key;
      else delete next[id];
      writeFileSync(path + '.tmp', JSON.stringify(next), { mode: 0o600 });
      renameSync(path + '.tmp', path);
      keys = next;
    },
  };
}
