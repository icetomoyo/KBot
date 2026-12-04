import {isAbsolute} from 'node:path';

export function validate(v) {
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
