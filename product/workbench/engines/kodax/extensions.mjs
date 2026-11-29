import { createMcpManager } from '@kodax-ai/kodax/mcp';
import { readFile } from 'node:fs/promises';
import { isAbsolute } from 'node:path';

export function extensions() {
  let cached = '',
    manager;
  function validate(v) {
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw Error('扩展设置需要 JSON 对象');
    for (const [id, c] of Object.entries(v.servers ?? {})) {
      if (
        !id ||
        !c ||
        typeof c !== 'object' ||
        (!c.url && !c.command) ||
        c.headers ||
        c.env ||
        c.auth
      )
        throw Error('请填写 MCP 名称、地址或启动命令；此版本仅支持无需密钥的 MCP');
      if (c.url) {
        const url = new URL(c.url);
        if (
          !['https:', 'http:'].includes(url.protocol) ||
          url.username ||
          url.password ||
          url.search
        )
          throw Error('MCP 地址不能包含凭据');
      }
    }
    for (const p of Object.values(v.skills ?? {}))
      if (typeof p !== 'string' || !isAbsolute(p)) throw Error('技能须指向本机说明文件的绝对路径');
  }
  async function get(settings) {
    const key = JSON.stringify(settings.servers || {});
    if (cached !== key) {
      const old = manager;
      manager = createMcpManager(settings.servers || {});
      cached = key;
      await old?.dispose();
    }
    return manager;
  }
  return {
    validate,
    async tools({ settings, signal }) {
      const tools = [],
        servers = Object.keys(settings.servers ?? {}),
        skills = Object.keys(settings.skills ?? {});
      if (servers.length) {
        const server = { type: 'string', enum: servers };
        tools.push(
          {
            name: 'list_mcp_tools',
            effect: 'read',
            description: '列出已配置的 MCP 服务工具和参数',
            inputSchema: { type: 'object', properties: { server }, required: ['server'] },
            execute: async (a) => {
              const list = await (await get(settings)).listTools(a.server);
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
                await get(settings)
              ).execute('mcp:' + a.server + ':tool:' + a.tool, a.args);
              return JSON.stringify(r);
            },
          }
        );
      }
      if (skills.length)
        tools.push({
          name: 'read_skill',
          effect: 'read',
          description: '读取已安装的技能说明；实际操作继续使用当前工具',
          inputSchema: {
            type: 'object',
            properties: { name: { type: 'string', enum: skills } },
            required: ['name'],
          },
          execute: async (a) => {
            if (!skills.includes(a.name)) throw Error('未知技能');
            return readFile(settings.skills[a.name], 'utf8');
          },
        });
      return tools;
    },
    async close() {
      await manager?.dispose();
    },
  };
}
