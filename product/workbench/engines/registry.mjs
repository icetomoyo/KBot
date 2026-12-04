/**
 * Adapters provide id, name, capabilities and runTurn(turn). providerManaged engines
 * receive their own selected connection; other engines own sign-in and receive none.
 * classifyToolAction(tool, args, localScope?) returns a tool effect or 'deny'.
 * resetSession({chatId} | {botId}) resets matching {chatId, botId} turns.
 * nativeTools, listProviders, environmentCredential and initializeHost are optional.
 */
export function engineRegistry(adapters) {
  const entries = new Map();
  for (const adapter of adapters) {
    if (!adapter.id || !adapter.name || typeof adapter.runTurn !== 'function' ||
        typeof adapter.capabilities?.providerManaged !== 'boolean' || entries.has(adapter.id))
      throw Error('无效或重复的工作台引擎');
    entries.set(adapter.id, adapter);
  }
  const states = new Map(), probes = [];
  for (const adapter of entries.values()) {
    if (!adapter.detect) continue;
    states.set(adapter.id, { available:false, detail:'正在检查本机引擎' });
    probes.push(Promise.resolve().then(() => adapter.detect()).then(state => states.set(adapter.id,state),
      () => states.set(adapter.id,{available:false,detail:'本机引擎探测失败'})));
  }
  return {
    ready: Promise.all(probes),
    status: id => states.get(id) || {available:true},
    list: () => [...entries.values()],
    get(id = 'kodax') {
      const adapter = entries.get(id);
      if (!adapter) throw Error('此工作台未注册引擎：' + id);
      return adapter;
    },
  };
}

export async function loadEngines(root) {
  const { claudeEngine } = await import('./claude-cli/index.mjs');
  const kodax=await import('./kodax/index.mjs');
  const adapter=root?await (await import('./kodax/host-settings.mjs')).profileAdapter(root,kodax):kodax;
  return engineRegistry([adapter, claudeEngine()]);
}
