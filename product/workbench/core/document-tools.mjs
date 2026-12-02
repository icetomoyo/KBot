import { schema } from './local-tools.mjs';
import { isOfficeDocument } from './document-extract.mjs';

export function documentTool(paths, assertPath, extract) {
  const allowed = new Set();
  for (const path of paths) {
    if (!isOfficeDocument(path)) continue;
    try { allowed.add(assertPath(path)); } catch { /* Outside this turn's audience. */ }
  }
  if (!allowed.size) return;
  return {
    name:'read_document', effect:'read', description:'按页或工作表读取本轮引用或已交付的办公文档。',
    inputSchema:schema({
      path:'文档路径', pageStart:{type:'integer',minimum:1}, pageEnd:{type:'integer',minimum:1},
      sheet:{type:'string',description:'工作表名'}, offset:{type:'integer',minimum:0,description:'行偏移，从零开始'},
      limit:{type:'integer',minimum:1,maximum:200}, textOffset:{type:'integer',minimum:0,description:'长页续读字符偏移'},
    },['path']),
    execute(args) {
      const path=assertPath(args.path);
      if (!allowed.has(path)) throw Object.assign(Error('请使用本轮引用或当前会话的交付文档。'),{code:'E_PATH_AUDIENCE'});
      return extract({...args,path});
    },
  };
}
