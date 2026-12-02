import { createMcpManager } from '@kodax-ai/kodax/mcp';
import { isAbsolute } from 'node:path';

export function extensions() {
  let cached = '',
    manager;
  function validate(v) {
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw Error('扩展设置需要 JSON 对象');
    for (const section of [v.skills, v.servers])
      if (
        section !== undefined &&
        (!section || typeof section !== 'object' || Array.isArray(section))
      )
        throw Error('扩展配置格式无效');
    for (const [id, c] of Object.entries(v.servers ?? {})) {
      if (
        !/^[\p{L}\p{N}_-][\p{L}\p{N} ._-]*$/u.test(id) ||
        !c ||
        typeof c !== 'object' ||
        (!c.url && !c.command) ||
        c.auth ||
        (c.url && c.command)
      )
        throw Error('请填写一个 MCP 地址或启动命令');
      if (c.type && !(c.url ? ['http', 'sse', 'streamable-http'] : ['stdio']).includes(c.type))
        throw Error('连接方式与服务配置不匹配');
      if (
        c.command &&
        (typeof c.command !== 'string' ||
          !c.command.trim() ||
          (c.args !== undefined &&
            (!Array.isArray(c.args) || c.args.some((a) => typeof a !== 'string'))))
      )
        throw Error('请检查启动命令和参数');
      if ((c.url && c.env) || (c.command && c.headers))
        throw Error('远端服务使用请求头，本机命令使用环境变量');
      for (const field of ['headers', 'env']) {
        const pairs = c[field];
        if (pairs === undefined) continue;
        if (!pairs || typeof pairs !== 'object' || Array.isArray(pairs))
          throw Error('请检查凭据名和值');
        for (const [name, value] of Object.entries(pairs)) {
          const valid =
            field === 'env' ? /^[A-Za-z_][A-Za-z0-9_]*$/ : /^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/;
          if (!valid.test(name) || typeof value !== 'string' || /[\r\n\0]/.test(value))
            throw Error('凭据名或值无效');
        }
      }
      if (c.url) {
        const url = new URL(c.url);
        if (
          !['https:', 'http:'].includes(url.protocol) ||
          url.username ||
          url.password ||
          url.search ||
          url.hash
        )
          throw Error('MCP 地址不能包含凭据');
      }
    }
    for (const p of Object.values(v.skills ?? {}))
      if (typeof p !== 'string' || !isAbsolute(p)) throw Error('技能须指向本机说明文件的绝对路径');
  }
  async function get(settings, cacheDir) {
    const key = JSON.stringify(settings.servers || {});
    if (cached !== key) {
      const old = manager;
      manager = createMcpManager(settings.servers || {}, { cacheDir });
      cached = key;
      await old?.dispose();
    }
    return manager;
  }
  return {
    validate,
    configurationChanged(servers) {
      if (manager && JSON.stringify(servers) !== cached) {
        const previous = manager;
        manager = undefined;
        cached = '';
        void previous.dispose().catch(() => {});
      }
    },
    async tools({ settings, signal, cacheDir, redact }) {
      const tools = [],
        servers = Object.keys(settings.servers ?? {});
      if (servers.length) {
        const server = { type: 'string', enum: servers };
        tools.push(
          {
            name: 'list_mcp_tools',
            effect: 'read',
            description: '列出已配置的 MCP 服务工具和参数',
            inputSchema: { type: 'object', properties: { server }, required: ['server'] },
            execute: async (a) => {
              const list = await (await get(settings, cacheDir)).listTools(a.server);
              return JSON.stringify(list.tools);
            },
          },
          {
            name: 'call_mcp',
            effect: 'external',
            description: '在指定 MCP 服务调用工具',
            inputSchema: {
              type: 'object',
              properties: { server, tool: { type: 'string' }, args: { type: 'object' } },
              required: ['server', 'tool', 'args'],
            },
            execute: async (a) => {
              if (!servers.includes(a.server)) throw Error('未知 MCP 服务');
              signal.throwIfAborted();
              const r = await (
                await get(settings, cacheDir)
              ).execute('mcp:' + a.server + ':tool:' + a.tool, a.args);
              if (r.isError) {
                const message = typeof r.content==='string' ? r.content : r.content?.find(item=>item.type==='text')?.text;
                const detail = message && redact?.(message).trim().slice(0,240);
                throw Error(detail ? 'MCP 工具失败：'+detail : 'MCP 工具返回失败');
              }
              return JSON.stringify(r);
            },
          }
        );
      }
      return tools;
    },
    async close() {
      await manager?.dispose();
    },
  };
}
