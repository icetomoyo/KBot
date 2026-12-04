import {validate} from './validate-integrations.mjs';
import { randomUUID } from 'node:crypto';

const secretFields = ['headers', 'env'];
function mapServers(config, transform) {
  return {
    ...config,
    servers: Object.fromEntries(
      Object.entries(config.servers ?? {}).map(([id, input]) => {
        const server = { ...input };
        for (const field of secretFields)
          if (input[field])
            server[field] = Object.fromEntries(
              Object.entries(input[field]).map(([name, value]) => [
                name,
                transform(id, field, name, value, input),
              ])
            );
        return [id, server];
      })
    ),
  };
}

// SQLite holds opaque references. Only the adapter receives their resolved values.
export function integrationSettings(store, auth, extras) {
  const stored = () =>
    JSON.parse(store.one("SELECT v FROM settings WHERE k='integrations'")?.v ?? '{}');
  function save(input) {
    (extras?.validate ?? validate)(input);
    const previous = stored(),
      added = [],
      retired = new Set();
    mapServers(previous, (_id, _field, _name, ref) => retired.add(ref));
    const next = mapServers(input, (id, field, name, value, server) => {
      const old = Object.hasOwn(previous.servers ?? {}, id) ? previous.servers[id] : null;
      const ref = old && Object.hasOwn(old[field] ?? {}, name) ? old[field][name] : null;
      if (value === '') {
        if (!ref || !auth.get(ref)) throw Error('请填写凭据值，或移除该项');
        const destination = (s) =>
          JSON.stringify([s.type ?? 'stdio', s.url, s.command, s.args ?? [], s.cwd]);
        if (destination(old) !== destination(server))
          throw Error('服务地址或命令改变后，请重新填写凭据');
        retired.delete(ref);
        return ref;
      }
      const key = 'mcp:' + randomUUID();
      added.push([key, value]);
      return key;
    });
    auth.update(added);
    try {
      store.run("INSERT OR REPLACE INTO settings VALUES('integrations',?)", JSON.stringify(next));
    } catch (error) {
      auth.update(added.map(([id]) => [id, '']));
      throw error;
    }
    auth.update([...retired].map((ref) => [ref, '']));
  }
  return {
    save,
    visible: () => mapServers(stored(), () => ''),
    resolved: () =>
      mapServers(stored(), (_i, _f, _n, ref) => {
        const value = auth.get(ref);
        if (!value) throw Error('MCP 凭据缺失，请在工具设置中重新填写');
        return value;
      }),
  };
}
