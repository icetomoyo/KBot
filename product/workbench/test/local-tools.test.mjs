import assert from 'node:assert/strict';
import { once } from 'node:events';
import { link, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fixtureTools as localTools } from './fixture-tools.mjs';
import { runTurn } from '../engines/kodax/index.mjs';

async function setup(t, redact) {
  const profile = await mkdtemp(join(tmpdir(), 'kbot-local-tools-'));
  t.after(() => rm(profile, { recursive: true, force: true }));
  const workspace = join(profile, 'workspace');
  await mkdir(workspace);
  const privatePaths = [
    'auth.json',
    'auth.json.tmp',
    'workbench.sqlite',
    'workbench.sqlite-wal',
    'workbench.sqlite-shm',
  ].map((name) => join(profile, name));
  const tools = localTools({ workspace, privatePaths, redact });
  const tool = (name) => tools.find((entry) => entry.name === name);
  return { profile, workspace, privatePaths, tool };
}

test('edit_file replaces one exact occurrence and returns the absolute UTF-8 file path', async (t) => {
  const { workspace, tool } = await setup(t);
  const edit = tool('edit_file');
  assert.equal(edit.effect, 'write');
  const file = join(workspace, '台账.txt');
  await writeFile(file, '\uFEFF项目：北厅\r\n目标：23\r\n签收：16\r\n重复：aaa\r\n');
  assert.equal(
    await edit.execute({ path: '台账.txt', oldText: '项目：北厅', newText: '项目：西厅 $&' }),
    file
  );
  await Promise.all([
    edit.execute({ path: '台账.txt', oldText: '目标：23', newText: '目标：24' }),
    edit.execute({ path: file, oldText: '签收：16', newText: '签收：17' }),
  ]);
  await assert.rejects(edit.execute({ path: file, oldText: 'aa', newText: 'b' }), {
    code: 'E_EDIT_AMBIGUOUS',
  });
  await assert.rejects(edit.execute({ path: file, oldText: '无此内容', newText: '' }), {
    code: 'E_EDIT_NOT_FOUND',
  });
  assert.equal(
    await readFile(file, 'utf8'),
    '\uFEFF项目：西厅 $&\r\n目标：24\r\n签收：17\r\n重复：aaa\r\n'
  );

  const binary = join(workspace, 'invalid.txt');
  const invalidBytes = Buffer.from([0xc3, 0x28]);
  await writeFile(binary, invalidBytes);
  await assert.rejects(edit.execute({ path: binary, oldText: '(', newText: ')' }), {
    code: 'E_TEXT_UTF8',
  });
  assert.deepEqual(await readFile(binary), invalidBytes);
});

test('file search is bounded and private files, relative escapes, and links stay outside file tools', async (t) => {
  const { profile, workspace, privatePaths, tool } = await setup(t);
  const [auth, missingAuth, db] = privatePaths;
  const outside = join(profile, 'outside');
  await mkdir(outside);
  await mkdir(join(workspace, 'nested'));
  await writeFile(auth, '密标 PROTECTED');
  const linked = join(workspace, 'credential-copy.txt');
  await link(auth, linked);
  await writeFile(db, '密标 PROTECTED');
  await writeFile(`${db}-journal`, '密标 PROTECTED');
  await writeFile(join(outside, 'outside.txt'), '外部资料');
  await writeFile(join(workspace, 'A-交接.txt'), 'title\r\n海榆 NEEDLE');
  await writeFile(join(workspace, 'nested', 'B-交接.txt'), '海榆 needle');
  await writeFile(join(workspace, 'large.txt'), 'X'.repeat(256 * 1024 + 1) + ' needle');
  await writeFile(join(workspace, 'binary.txt'), Buffer.from([0, 0xff]));
  await symlink(
    outside,
    join(workspace, 'outside-link'),
    process.platform === 'win32' ? 'junction' : 'dir'
  );
  await symlink(
    profile,
    join(workspace, 'profile-link'),
    process.platform === 'win32' ? 'junction' : 'dir'
  );

  const read = tool('read_file').execute;
  const write = tool('write_file').execute;
  const edit = tool('edit_file').execute;
  const search = tool('search_files');
  assert.equal(search.effect, 'read');
  for (const path of [
    auth,
    linked,
    db,
    `${db}-journal`,
    join(workspace, 'profile-link', 'auth.json'),
  ]) {
    await assert.rejects(read({ path }), { code: 'E_PRIVATE_PATH' });
    await assert.rejects(edit({ path, oldText: '密标', newText: '变化' }), {
      code: 'E_PRIVATE_PATH',
    });
  }
  await assert.rejects(write({ path: missingAuth, content: 'x' }), { code: 'E_PRIVATE_PATH' });
  await assert.rejects(read({ path: '../outside/outside.txt' }), { code: 'E_WORKSPACE_PATH' });
  await assert.rejects(read({ path: 'outside-link/outside.txt' }), { code: 'E_WORKSPACE_PATH' });
  assert.deepEqual(JSON.parse(await read({ path: join(outside, 'outside.txt') })), {
    text: '外部资料',
    next: null,
  });
  assert.doesNotMatch(
    await tool('list_files').execute({ path: profile }),
    /auth\.json|workbench\.sqlite/
  );
  if (process.platform === 'win32') {
    await assert.rejects(read({ path: `${auth}:$DATA` }), { code: 'E_PATH_ALIAS' });
  }

  const named = JSON.parse(await search.execute({ query: '交接' }));
  assert.deepEqual(
    named.matches.map(({ path }) => path).sort(),
    [join(workspace, 'A-交接.txt'), join(workspace, 'nested', 'B-交接.txt')].sort()
  );
  const content = JSON.parse(await search.execute({ query: 'needle', mode: 'content' }));
  assert.equal(content.matches.length, 2);
  assert.equal(content.matches.find(({ path }) => path.endsWith('A-交接.txt')).line, 2);
  assert.equal(content.skippedFiles, 2);
  const limited = JSON.parse(await search.execute({ query: '交接', limit: 1 }));
  assert.equal(limited.matches.length, 1);
  assert.equal(limited.truncated, true);
  const privateMatches = JSON.parse(
    await search.execute({ path: profile, query: 'PROTECTED', mode: 'content' })
  );
  assert.deepEqual(privateMatches.matches, []);
  assert.deepEqual(
    JSON.parse(await search.execute({ query: '外部资料', mode: 'content' })).matches,
    []
  );
  assert.equal(await readFile(auth, 'utf8'), '密标 PROTECTED');
  assert.equal(await readFile(db, 'utf8'), '密标 PROTECTED');
});

test(
  'a real command exit sends only bounded redacted diagnostics to the SDK, and a connection check stops once',
  { timeout: 15000 },
  async (t) => {
    const savedKey = 'arbitrary-profile-credential';
    const bearer = 'another-credential';
    const { tool } = await setup(t, (value) => value.replaceAll(savedKey, '[已隐藏]'));
    const stdout = `OUT ${savedKey} ${'A'.repeat(700)} OMIT-OUT`;
    const stderr = `ERR Authorization: Bearer ${bearer} ANTHROPIC_API_KEY="raw-other-key" ${'B'.repeat(700)} OMIT-ERR`;
    const command =
      process.platform === 'win32'
        ? `[Console]::WriteLine('${stdout}'); [Console]::Error.WriteLine('${stderr}'); exit 23`
        : `printf '%s\n' '${stdout}'; printf '%s\n' '${stderr}' >&2; exit 23`;
    const bodies = [];
    const serverErrors = [];
    const server = createServer(async (req, res) => {
      try {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const body = JSON.parse(Buffer.concat(chunks));
        bodies.push(body);
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        const send = (delta, finish_reason = null) =>
          res.write(
            `data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason }] })}\n\n`
          );
        if (body.messages.at(-1)?.role === 'tool') {
          send({ content: '命令已退出。' });
          send({}, 'stop');
        } else {
          send({
            tool_calls: [
              {
                index: 0,
                id: 'call_command',
                type: 'function',
                function: {
                  name: 'run_command',
                  arguments: JSON.stringify({
                    command: body.model === 'connection-check' ? 'unexpected' : command,
                  }),
                },
              },
            ],
          });
          send({}, 'tool_calls');
        }
        res.end('data: [DONE]\n\n');
      } catch (error) {
        serverErrors.push(error);
        res.destroy();
      }
    }).listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(async () => {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      assert.deepEqual(serverErrors, []);
    });
    const connection = {
      id: 'fixture',
      model: 'command-test',
      apiKey: 'fixture-key',
      protocol: 'openai',
      baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
    };
    const run = {
      bot: { id: 'bot', name: '测试 Bot' },
      connection,
      messages: [{ role: 'user', content: '执行本机测试命令' }],
      tools: [tool('run_command')],
      signal: AbortSignal.timeout(10000),
    };
    assert.equal(await runTurn(run), '命令已退出。');
    assert.equal(bodies.length, 2);
    const { content } = bodies[1].messages.at(-1);
    assert.match(content, /退出码 23/);
    assert.match(content, /stderr：ERR Authorization: \[已隐藏\].*ANTHROPIC_API_KEY=\[已隐藏\]/);
    assert.match(content, /stdout：OUT \[已隐藏\]/);
    assert.ok(content.split('\nContent:\n').at(-1).split('\n\nMetadata:')[0].length < 1300);
    for (const value of [
      savedKey,
      bearer,
      'raw-other-key',
      'OMIT-OUT',
      'OMIT-ERR',
      '[Console]',
      'printf',
    ]) {
      assert.ok(!content.includes(value));
    }

    let executed = 0;
    await assert.rejects(
      runTurn({
        ...run,
        connection: { ...connection, model: 'connection-check' },
        singleRequest: true,
        tools: [
          {
            ...tool('run_command'),
            execute: () => {
              executed++;
              return '不应执行';
            },
          },
        ],
      }),
      /连接测试收到意外的工具调用/
    );
    assert.equal(executed, 0);
    assert.equal(bodies.length, 3);
    assert.ok(!bodies[2].tools?.length);
  }
);
