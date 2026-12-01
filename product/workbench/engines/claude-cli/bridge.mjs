import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';

// One private MCP endpoint per turn. Calls use the same Host tools and approvals as the desktop.
export async function openTools(turn) {
  const token = 'Bearer ' + randomBytes(32).toString('hex');
  const tools = new Map(turn.tools.map(t => [t.name,t]));
  const server = createServer(async (req,res) => {
    if (req.url !== '/mcp' || req.headers.origin || req.headers.authorization !== token) {
      res.writeHead(403).end(); return;
    }
    if (req.method !== 'POST') { res.writeHead(405).end(); return; }
    let id = null;
    try {
      const chunks = []; let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 1024*1024) { res.writeHead(413).end(); return; }
        chunks.push(chunk);
      }
      const msg = JSON.parse(Buffer.concat(chunks)); id = msg.id;
      if (id === undefined) { res.writeHead(202).end(); return; }
      turn.signal?.throwIfAborted();
      let result;
      switch (msg.method) {
        case 'initialize': result = {protocolVersion:'2025-06-18',capabilities:{tools:{}},serverInfo:{name:'KBot',version:'1'}}; break;
        case 'ping': result = {}; break;
        case 'tools/list': result = {tools:[...tools.values()].map(({name,description,inputSchema})=>({name,description,inputSchema}))}; break;
        case 'tools/call': {
          const tool = tools.get(msg.params?.name);
          if (!tool) throw Error('当前回合不提供此工具');
          try {
            const data = await tool.execute(msg.params.arguments || {});
            result = {content:[{type:'text',text:typeof data==='string'?data:JSON.stringify(data) ?? ''}]};
          } catch { result = {isError:true,content:[{type:'text',text:'工具未完成，请核对目标、参数与授权。'}]}; }
          break;
        }
        default: throw Error('未知方法');
      }
      res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({jsonrpc:'2.0',id,result}));
    } catch {
      res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({jsonrpc:'2.0',id,error:{code:-32600,message:'请求无效或已取消'}}));
    }
  });
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  return {
    config:{mcpServers:{kbot:{type:'http',url:'http://127.0.0.1:'+server.address().port+'/mcp',headers:{Authorization:token}}}},
    close(){server.close();server.closeAllConnections();}
  };
}
