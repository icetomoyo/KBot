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
  return {
    list: () => [...entries.values()],
    get(id = 'kodax') {
      const adapter = entries.get(id);
      if (!adapter) throw Error('此工作台未注册引擎：' + id);
      return adapter;
    },
  };
}

export async function loadEngines() {
  return engineRegistry([await import('./kodax/index.mjs')]);
}
