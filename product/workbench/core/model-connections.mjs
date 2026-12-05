import { randomUUID } from 'node:crypto';

const clean = (s) => typeof s === 'string' ? s.trim() : '';

export function modelConnections({ s, auth, engines, root, changed, usageEvents }) {
  const judge = () => s.one("SELECT v FROM settings WHERE k='judge'")?.v || null;
  const defaultOrder =
    "ORDER BY (id=COALESCE((SELECT v FROM settings WHERE k=CASE WHEN connections.engine='kodax' THEN 'defaultConnection' ELSE 'defaultConnection:'||connections.engine END),'')) DESC, rowid";
  const row=id=>s.one('SELECT * FROM connections WHERE id=?',id);
  function stored(c){
    if(!c)return '';
    const key=engineFor(c).hostSettings?.savedKey(c) || auth.get(c.id);
    auth.protect(key);
    return key;
  }
  function credentialSource(id) {
    if (stored(row(id))) return 'file';
    return s.one('SELECT v FROM settings WHERE k=?', 'credential:' + id)?.v || 'none';
  }
  const engineFor = c => engines.get(c.engine || 'kodax');
  const catalog = c => engineFor(c).listProviders?.() || [];
  function choices(c, providers = catalog(c)) {
    const preset = providers.find(
      (p) =>
        p.id === c.provider && p.protocol === c.protocol && new URL(p.baseUrl).href === c.baseUrl
    );
    return {
      ...c,
      builtin: preset?.id || null,
      reasoning: !preset && s.one('SELECT v FROM settings WHERE k=?', 'reasoning:' + c.id)?.v === c.model,
      efforts: engineFor(c).hostSettings?.efforts(c.id),
      models: [...new Set([c.model, ...(preset?.models || [])])],
      imageInput:
        !preset && s.one('SELECT v FROM settings WHERE k=?', 'vision:' + c.id)?.v === c.model,
    };
  }
  function withCredential(c) {
    if (c.credentialSource !== 'env') return c;
    const apiKey = engineFor(c).environmentCredential?.(c) || '';
    auth.protect(apiKey);
    return { ...c, apiKey };
  }
  function usable(c) {
    if (!c) return false;
    const source = credentialSource(c.id);
    if (source === 'file') return !!stored(c)?.trim();
    if (source === 'env') return !!withCredential({ ...c, credentialSource: 'env' }).apiKey?.trim();
    return false;
  }
  function connection(b, optional = false) {
    const adapter = engineFor(b);
    if (!adapter.capabilities.providerManaged) return undefined;
    const rows = b.connection
      ? []
      : s.all('SELECT * FROM connections WHERE engine=? ' + defaultOrder, adapter.id);
    const c = b.connection
      ? s.one('SELECT * FROM connections WHERE id=? AND engine=?', b.connection, adapter.id)
      : rows.find(usable) || rows[0];
    if (!c && optional) return null;
    if (!c) throw Error('请先在「软件设置 → 模型连接」中添加连接，再在 Bot 资料中选择模型');
    const source=credentialSource(c.id);
    return withCredential({
      ...c,hostProvider:adapter.hostSettings?.route({...c,credentialSource:source}),
      model: (b.connection && b.model) || c.model,
      reasoning: s.one('SELECT v FROM settings WHERE k=?', 'reasoning:' + c.id)?.v === ((b.connection && b.model) || c.model),
      imageInput:
        s.one('SELECT v FROM settings WHERE k=?', 'vision:' + c.id)?.v ===
        ((b.connection && b.model) || c.model),
      apiKey: stored(c),
      credentialSource: source,
    });
  }
  function publicBot(b) {
    const c = connection(b, true);
    const adapter = engineFor(b);
    const safe = publicText;
    return { id: b.id, name: safe(b.name), role: safe(b.role), provider: c ? safe(c.provider) : null,
      model: c || b.model ? safe(c?.model || b.model) : null, configured: adapter.capabilities.providerManaged ? !!c?.apiKey?.trim() : engines.status(adapter.id).available, permissionMode: b.mode,
      capabilities: { imageInput: !!(adapter.supportsImages ? adapter.supportsImages(c || b) : adapter.capabilities.supportsImages) } };
  }
  function publicText(value) {
    return auth.redact(value)
      .replace(/(?:[a-z]:[\\/]|\\\\|(?:^|\s)\/(?!\/))[^\r\n，。；]*/gi, '[本机路径]')
      .replaceAll(root, '[本机目录]');
  }
  function availableModels() {

    return s.all('SELECT * FROM connections ORDER BY rowid').flatMap((c) => {
      const current = connection({ connection: c.id, engine: c.engine });
      if (!current?.apiKey?.trim()) return [];
      return choices(c).models.map((model) => ({
        id: c.id, provider: publicText(c.provider), model: publicText(model),
        imageInput: !!engineFor(c).supportsImages?.({ ...current, model }),
      }));
    });
  }
  function connectionDraft(v) {
    const engine = engines.get(v.engine || (v.id && s.one('SELECT engine FROM connections WHERE id=?', v.id)?.engine) || 'kodax');
    if (!engine.capabilities.providerManaged) throw Error('此引擎自行管理登录');
    let useEnvironment = false;
    if (v.builtin) {
      const preset = (engine.listProviders?.() || []).find((p) => p.id === v.builtin);
      if (!preset) throw Error('此供应商不在当前 SDK 目录中');
      const existing = v.id && s.one('SELECT * FROM connections WHERE id=?', v.id);
      if (existing && choices(existing).builtin !== preset.id) throw Error('连接与内置供应商不符');
      useEnvironment = v.useEnvironment === true;
      if (useEnvironment && !preset.environmentAvailable)
        throw Error('当前进程没有此供应商的环境变量');
      if (
        !clean(v.apiKey) &&
        !useEnvironment &&
        (!existing || credentialSource(existing.id) === 'none')
      )
        throw Error('请填写该供应商的 API Key');
      const model = v.model || preset.defaultModel || preset.models[0];
      if (!preset.models.includes(model) && model !== existing?.model)
        throw Error('请选择目录中的模型');
      v = {
        id: v.id,
        apiKey: v.apiKey,
        name: existing?.name || preset.name,
        provider: preset.id,
        model,
        protocol: preset.protocol,
        baseUrl: preset.baseUrl,
      };
    }
    const id = v.id || randomUUID(),
      url = new URL(v.baseUrl);
    if (
      !['https:', 'http:'].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    )
      throw Error('请填写不含凭据及查询参数的 HTTP(S) 服务地址');
    if (!['openai', 'anthropic'].includes(v.protocol) || !clean(v.model) || !clean(v.name))
      throw Error('请填写名称、协议和模型 ID');
    const old = s.one('SELECT * FROM connections WHERE id=?', id);
    if (v.id && !old) throw Error('找不到模型连接');
    if (old && old.engine !== engine.id) throw Error('已有连接不能更换引擎');
    if (old && (old.baseUrl !== url.href || old.protocol!==v.protocol) && !clean(v.apiKey) && stored(old))
      throw Error('修改服务地址时请重新输入此地址的 Key');
    return {
      id,
      engine: engine.id, name: v.name.trim(),
      provider: v.provider || 'custom',
      imageInput: !v.builtin && v.imageInput === true,
      reasoning: !v.builtin && v.reasoning === true,
      protocol: v.protocol,
      baseUrl: url.href,
      model: v.model.trim(),
      apiKey: useEnvironment ? '' : clean(v.apiKey) ? v.apiKey.trim() : stored(old),
      credentialSource: useEnvironment ? 'env' : clean(v.apiKey) ? 'file' : credentialSource(id),
    };
  }
  function saveConnection(v) {
    const adapter=engines.get(v.engine || (v.id && row(v.id)?.engine) || 'kodax');
    return adapter.hostSettings?serialize(()=>saveDraft(v)):saveDraft(v);
  }
  function saveDraft(v) {
    const c = connectionDraft(v);
    const host=engineFor(c).hostSettings;
    if(!host)return persistConnection(c,v);
    const old=row(c.id);
    return host.syncConnection(c).catch(async error=>{
      if(!old || host.route(old)!==host.route(c))await host.forget(c,true);
      throw error;
    }).then(async()=>{
      const id=persistConnection(c,v,host);
      if(old && host.route(old)!==host.route(c))await host.forget(old,true);
      return id;
    });
  }
  function persistConnection(c,v,host) {
    s.run('INSERT OR REPLACE INTO settings VALUES(?,?)', 'reasoning:' + c.id, c.reasoning ? c.model : '');
    s.run(
      'INSERT OR REPLACE INTO settings VALUES(?,?)',
      'vision:' + c.id,
      c.imageInput ? c.model : ''
    );
    if (c.credentialSource === 'env' && v.useEnvironment) {
      auth.set(c.id, '');
      s.run('INSERT OR REPLACE INTO settings VALUES(?,?)', 'credential:' + c.id, 'env');
    } else if (clean(v.apiKey)) {
      if(host)auth.protect(c.apiKey);
      else auth.set(c.id, c.apiKey);
      s.run('DELETE FROM settings WHERE k=?', 'credential:' + c.id);
    }
    s.run(
      'INSERT INTO connections(id,name,provider,protocol,baseUrl,model,engine) VALUES(?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,provider=excluded.provider,protocol=excluded.protocol,baseUrl=excluded.baseUrl,model=excluded.model',
      c.id,
      c.name,
      c.provider,
      c.protocol,
      c.baseUrl,
      c.model, c.engine
    );
    const validModels = choices(c).models;
    s.run(
      'UPDATE bots SET model=NULL WHERE connection=? AND model NOT IN (' +
        validModels.map(() => '?').join(',') +
        ')',
      c.id,
      ...validModels
    );
    const defaultKey = c.engine === 'kodax' ? 'defaultConnection' : 'defaultConnection:' + c.engine;
    const currentDefaultId = s.one('SELECT v FROM settings WHERE k=?', defaultKey)?.v;
    const activeDefault = currentDefaultId
      ? row(currentDefaultId)
      : s.one('SELECT * FROM connections WHERE engine=? ORDER BY rowid LIMIT 1', c.engine);
    if (usable(c) && (!activeDefault || !usable(activeDefault)))
      s.run('INSERT OR REPLACE INTO settings VALUES(?,?)', defaultKey, c.id);
    changed();
    return c.id;
  }
  function snapshot() {

    return {
      connections: s.all('SELECT * FROM connections ' + defaultOrder).map((c) => ({
        ...choices(c),
        credentialSource: credentialSource(c.id),
        maskedKey: stored(c) ? '••••••••' : '',
        ready: usable(c),
      })),
      providers: engines.list().flatMap(e => (e.listProviders?.() || []).map(p => ({ ...p, engine: e.id }))),
      engines: engines.list().map(({ id, name, capabilities }) => ({ id, name, capabilities, status: engines.status(id) })),
    };
  }
  function clearKey(id) {
      const old = row(id);
      if (!old) throw Error('找不到供应商连接');
      auth.set(id, '');
      s.run('DELETE FROM settings WHERE k=?', 'credential:' + id);
      const defaultKey = old.engine === 'kodax' ? 'defaultConnection' : 'defaultConnection:' + old.engine;
      const currentDefault = s.one('SELECT v FROM settings WHERE k=?', defaultKey)?.v;
      const fallback = s.all('SELECT * FROM connections WHERE engine=? AND id<>? ' + defaultOrder, old.engine, id).find(usable);
      if (fallback && (!currentDefault || currentDefault === id))
        s.run('INSERT OR REPLACE INTO settings VALUES(?,?)', defaultKey, fallback.id);
      else if (currentDefault === id)
        s.run('DELETE FROM settings WHERE k=?', defaultKey);
      changed();
    }
  function clearConnection(id) {
      if (!s.one('SELECT id FROM connections WHERE id=?', id)) throw Error('找不到连接');
      if (judge() === id) s.run("DELETE FROM settings WHERE k='judge'");
      s.run("DELETE FROM settings WHERE (k='defaultConnection' OR k LIKE 'defaultConnection:%') AND v=?", id);
      s.run('UPDATE bots SET model=NULL WHERE connection=?', id);
      s.run('DELETE FROM connections WHERE id=?', id);
      s.run('DELETE FROM settings WHERE k IN (?,?)', 'vision:' + id, 'reasoning:' + id);
      auth.set(id, '');
      s.run('DELETE FROM settings WHERE k=?', 'credential:' + id);
      changed();
    }
  let pending=Promise.resolve();
  function serialize(operation){
    const next=pending.then(operation);
    pending=next.catch(()=>{});
    return next;
  }
  const api = {
    saveConnection,
    removeKey(id) {
      const c=row(id);
      return c && engineFor(c).hostSettings?serialize(async()=>{await engineFor(c).hostSettings.forget(row(id),false);clearKey(id);}):clearKey(id);
    },
    removeConnection(id) {
      const c=row(id);
      return c && engineFor(c).hostSettings?serialize(async()=>{await engineFor(c).hostSettings.forget(row(id),true);clearConnection(id);}):clearConnection(id);
    },
    setDefaultConnection(id) {
      const c = row(id);
      if (!c) throw Error('找不到连接');
      if (!usable(c)) throw Error('此连接未配置可用密钥，无法设为默认');
      s.run('INSERT OR REPLACE INTO settings VALUES(?,?)', c.engine === 'kodax' ? 'defaultConnection' : 'defaultConnection:' + c.engine, id);
      changed();
    },
    setJudge(id) {
      if (id) {
        const c = row(id);
        if (!c) throw Error('找不到裁判连接');
        if (!usable(c)) throw Error('此连接未配置可用密钥，无法作为权限裁判');
      }
      s.run("INSERT OR REPLACE INTO settings VALUES('judge',?)", id || '');
      changed();
    },
    async testConnection(id) {
      const draft = id && typeof id === 'object';
      if (!draft && (!id || !s.one('SELECT id FROM connections WHERE id=?', id)))
        throw Error('请先保存连接');
      const c = draft ? withCredential(connectionDraft(id)) : connection({ connection: id, engine: s.one('SELECT engine FROM connections WHERE id=?', id).engine });
      const out = auth.scope(c.apiKey ? [c.apiKey] : []);
      try {
        if(engineFor(c).hostSettings)await engineFor(c).hostSettings.verifyConnection(c);
        else await engineFor(c).runTurn({
          singleRequest: true,
          bot: { id: 'probe', name: '连接检查', role: '仅回复 OK' },
          connection: c,
          messages: [{ role: 'user', content: 'OK?' }],
          tools: [],
          signal: AbortSignal.timeout(30000),
          onEvent: usageEvents?.(null,{id:'连接检查'},'probe',c) ?? (()=>{}),
        });
      } catch (error) {
        throw Error(
          out
            .redact(error.name === 'TimeoutError' ? '模型连接测试超时' : error.message)
            .slice(0, 600)
        );
      }
      return out.redact('已连接 · ' + c.name + ' / ' + c.model);
    },
  };
  async function migrate(){
    for(const c of s.all('SELECT * FROM connections')){
      const host=engineFor(c).hostSettings;
      if(!host)continue;
      const legacy=auth.get(c.id);
      await host.syncConnection({...choices(c),credentialSource:credentialSource(c.id),apiKey:legacy});
      if(legacy){
        if(host.savedKey(c)!==legacy)throw Error('迁移后的凭据未通过校验');
        auth.set(c.id,'');
      }
    }
    for(const engine of engines.list())await engine.hostSettings?.retireRunProviders();
  }
  return { judge, choices, connection, usable, publicBot, publicText, availableModels, snapshot, api, ready:engines.list().some(e=>e.hostSettings)?serialize(migrate):Promise.resolve() };
}
