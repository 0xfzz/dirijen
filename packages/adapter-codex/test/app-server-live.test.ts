/**
 * LIVE: Codex over its app server, against the real CLI.
 *
 * Skipped unless `DIRIJEN_LIVE_CODEX=1`: it makes real (small) API calls. The free
 * calls (model listing, native sessions) run whenever the CLI is installed.
 */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createDirijen } from '@dirijen/runtime';
import { createCodexAppServer } from '../src/app-server.ts';

const LIVE = process.env['DIRIJEN_LIVE_CODEX'] === '1';

test('live (free) — the app server lists its models and its native threads', {
  timeout: 60_000,
}, async () => {
  const adapter = createCodexAppServer();
  const probe = await adapter.probe?.();
  if (probe?.installed !== true) return;
  const models = await adapter.models?.();
  assert.ok(models && models.length > 0, 'the CLI lists at least one model');
  const threads = await adapter.listNativeSessions?.({ cwd: process.cwd() });
  assert.ok(Array.isArray(threads), 'native threads are listed');
});

test('live (free) — session MCP attaches through thread config without writing config.toml', {
  timeout: 60_000,
}, async () => {
  const adapter = createCodexAppServer();
  const probe = await adapter.probe?.();
  if (probe?.installed !== true) return;

  const dir = await mkdtemp(join(tmpdir(), 'dirijen-live-codex-mcp-'));
  const home = join(dir, 'home');
  const work = join(dir, 'workspace');
  const configPath = join(home, 'config.toml');
  const serverPath = join(dir, 'mcp-probe.mjs');
  const sentinel = '# synthetic sentinel\n';
  const serverScript = `import { createInterface } from 'node:readline';
const send = (frame) => process.stdout.write(JSON.stringify(frame) + '\\n');
createInterface({ input: process.stdin }).on('line', (line) => {
  if (!line.trim()) return;
  const message = JSON.parse(line);
  if (message.id === undefined) return;
  if (message.method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id: message.id,
      result: {
        protocolVersion: message.params?.protocolVersion ?? '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'probe-mcp', version: '0.0.1' },
      },
    });
    return;
  }
  if (message.method === 'tools/list') {
    send({
      jsonrpc: '2.0',
      id: message.id,
      result: { tools: [{ name: 'ping', inputSchema: { type: 'object', properties: {} } }] },
    });
    return;
  }
  send({ jsonrpc: '2.0', id: message.id, result: {} });
});
`;
  try {
    await mkdir(home, { recursive: true });
    await mkdir(work, { recursive: true });
    await writeFile(configPath, sentinel);
    await writeFile(serverPath, serverScript);

    const session = await adapter.openSession?.({
      sessionId: 'ses-live-codex-mcp',
      cwd: work,
      env: { ...process.env, CODEX_HOME: home },
      mcpServers: [
        {
          name: 'probe',
          transport: 'stdio',
          command: process.execPath,
          args: [serverPath],
          env: [{ name: 'PROBE_MARKER', value: 'synthetic-token' }],
        },
      ],
    });
    assert.ok(session);
    try {
      let connected = false;
      for (let attempt = 0; attempt < 50 && !connected; attempt += 1) {
        const servers = await session.mcpServers?.();
        connected =
          servers?.some((server) => server.name === 'probe' && server.status === 'connected') === true;
        if (!connected) await new Promise((resolve) => setTimeout(resolve, 100));
      }
      assert.equal(connected, true, 'the session-scoped MCP server connected on this thread');
    } finally {
      await session.close();
    }
    const after = await readFile(configPath, 'utf8');
    assert.equal(after, sentinel, 'config.toml was not edited');
    assert.equal(after.includes('synthetic-token'), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('live — one Codex thread serves two turns, remembers them, and is interruptible', {
  skip: !LIVE,
  timeout: 300_000,
}, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-live-codex-'));
  const d = await createDirijen({ stateDir: join(dir, 'state'), adapters: [createCodexAppServer()] });
  try {
    // An explicit model: the CLI's own default can be one this account cannot use.
    const session = await d.sessions.create({
      adapterId: 'codex',
      cwd: dir,
      model: 'gpt-6-luna',
      onNoAnswer: 'deny',
    });
    const first = await d.sessions.prompt(
      session.id,
      'Remember this word for later: pineapple. Reply with just OK.',
    );
    assert.equal(first.stopReason, 'end_turn', `first turn: ${first.text}`);
    const threadId = (await d.sessions.get(session.id)).nativeId;
    assert.ok(threadId, 'the thread id is recorded');

    const second = await d.sessions.prompt(
      session.id,
      'What word did I ask you to remember? Reply with just the word.',
    );
    assert.match(second.text, /pineapple/i, 'the second turn remembers the first, in the same thread');
    assert.equal((await d.sessions.get(session.id)).nativeId, threadId);

    const long = d.sessions.prompt(
      session.id,
      'Count from 1 to 500, one number per line, with no other text.',
    );
    await new Promise((resolve) => setTimeout(resolve, 5000));
    const asked = Date.now();
    await d.sessions.interrupt(session.id);
    const cut = await long;
    assert.equal(cut.stopReason, 'cancelled', `interrupted turn: ${cut.stopReason}`);
    assert.ok(Date.now() - asked < 4000, `the server stopped the turn itself, in ${Date.now() - asked} ms`);

    const after = await d.sessions.prompt(session.id, 'Reply with just the word PONG.');
    assert.match(after.text, /PONG/);
  } finally {
    await d.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('live — an approval asked by Codex reaches the caller, and approving it lets the write happen', {
  skip: !LIVE,
  timeout: 300_000,
}, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-live-codex-approval-'));
  // Outside the workspace on purpose: the write is what the harness asks about.
  const target = join(tmpdir(), `dirijen-codex-approval-${process.pid}-${Date.now()}.txt`);
  const d = await createDirijen({
    stateDir: join(dir, 'state'),
    interactive: true,
    adapters: [createCodexAppServer()],
  });
  try {
    const session = await d.sessions.create({ adapterId: 'codex', cwd: dir, model: 'gpt-6-luna' });
    const turn = d.sessions.prompt(
      session.id,
      `Using a shell command, write the text hi-codex into the file ${target}, then reply DONE.`,
    );

    // The approval is blocking: the turn waits until someone answers it.
    let ask: { id: string; generation: number; kind: string; options?: Array<{ kind: string }> } | undefined;
    for (let i = 0; i < 1500 && !ask; i += 1) {
      ask = (await d.attention.list({ sessionId: session.id })).find((r) => r.kind === 'permission');
      if (!ask) await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.ok(ask, 'the write asked for an approval');
    assert.ok(
      ask.options?.some((option) => option.kind === 'allow_session'),
      'the approval offers the session-scoped grant',
    );
    await d.attention.answer(session.id, ask.id, ask.generation, { type: 'approved' });

    const done = await turn;
    assert.equal(done.stopReason, 'end_turn', `turn: ${done.text}`);
    const { readFile } = await import('node:fs/promises');
    assert.equal((await readFile(target, 'utf8')).trim(), 'hi-codex', 'the approved write happened');
  } finally {
    await d.close();
    await rm(target, { force: true });
    await rm(dir, { recursive: true, force: true });
  }
});
