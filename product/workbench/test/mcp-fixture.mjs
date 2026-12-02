import { createInterface } from 'node:readline';
import { existsSync, writeFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
const lines = createInterface({ input: process.stdin });
for await (const line of lines) {
  const m = JSON.parse(line);
  if (!('id' in m)) continue;
  let result = {};
  if (m.method === 'initialize')
    result = {
      protocolVersion: m.params.protocolVersion,
      capabilities: { tools: {} },
      serverInfo: { name: 'local-check', version: '1' },
    };
  if (m.method === 'tools/list')
    result = {
      tools: [
        {
          name: 'lookup_note',
          description: 'Return the note',
          inputSchema: { type: 'object', properties: { missing:{type:'boolean'} } },
        },
      ],
    };
  if (m.method === 'tools/call') {
    writeFileSync(process.argv[2], 'once');
    if (process.argv[3]) {
      const until = Date.now() + 15000;
      while (!existsSync(process.argv[3]) && Date.now() < until) await delay(30);
    }
    result = { content: [{ type: 'text', text: 'note-41 ' + (process.env.KBOT_TEST_NOTE_KEY ?? '') }] };
    if (m.params.arguments?.missing) result = {isError:true,content:[{type:'text',text:'未找到记录 '+(process.env.KBOT_TEST_NOTE_KEY ?? '')}]};
  }
  console.log(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }));
}
