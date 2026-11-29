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
  const transient = new Set();
  const secrets = () =>
    [
      ...new Set(
        [...Object.values(keys), ...transient]
          .flatMap((value) =>
            /^(?:Bearer|Basic)\s+\S+/i.test(value) ? [value, value.replace(/^\S+\s+/, '')] : [value]
          )
          .filter(Boolean)
      ),
    ].sort((a, b) => b.length - a.length);
  const mask = (value, values) =>
    values.reduce((s, k) => s.split(k).join('[已隐藏]'), String(value ?? ''));
  const redact = (value) => mask(value, secrets());
  function scope(extra = []) {
    const original = [...secrets(), ...extra];
    const values = () =>
      [...new Set([...original, ...secrets()])].sort((a, b) => b.length - a.length);
    return { redact: (v) => mask(v, values()), stream: (write) => stream(write, values) };
  }
  function update(entries) {
    if (!entries.length) return;
    const next = { ...keys };
    for (const [id, key] of entries) {
      if (key) next[id] = key;
      else delete next[id];
    }
    writeFileSync(path + '.tmp', JSON.stringify(next), { mode: 0o600 });
    renameSync(path + '.tmp', path);
    keys = next;
  }
  function stream(write, values = secrets) {
    let tail = '';
    return {
      push(chunk) {
        let text = mask(tail + chunk, values()),
          keep = 0;
        for (const key of values()) {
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
  }
  return {
    protect: (secret) => {
      if (secret) transient.add(secret);
    },
    get: (id) => (Object.hasOwn(keys, id) ? keys[id] : ''),
    redact,
    scope,
    stream,
    update,
    set(id, key) {
      update([[id, key]]);
    },
  };
}
