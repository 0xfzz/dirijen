import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createDirijen } from '@dirijen/runtime';
import { createPiAdapter, encodePiSessionDir } from '../src/index.ts';

const FAKE_PI = new URL('./harness/fake-pi.mjs', import.meta.url).pathname;

test('pi adapter — multi-turn session, models, thinking config, compact, shell, images, U+2028', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-pi-test-'));
  const adapter = createPiAdapter({ argv: ['node', FAKE_PI] });
  const d = await createDirijen({ stateDir: join(dir, 'state'), adapters: [adapter] });

  try {
    const models = await d.adapters.models('pi');
    assert.equal(models.length, 3);
    assert.equal(models[0]?.id, 'openai-codex/gpt-6.1-sol');

    const session = await d.sessions.create({ adapterId: 'pi', cwd: dir });
    const t1 = await d.sessions.prompt(session.id, 'hello', {
      attachments: [{ uri: 'data:image/png;base64,iVBORw0KGgo=' }],
    });
    assert.equal(t1.stopReason, 'end_turn');
    assert.match(
      t1.text,
      /echo:hello\|model:openai-codex\/gpt-6\.1-sol\|think:medium\|imgs:1\|turns:1\|u2028:\u2028:end/,
    );

    const updated = await d.sessions.get(session.id);
    assert.equal(updated.nativeId, 'pi-fake-session-1');
    assert.deepEqual(await d.sessions.commands(session.id), [
      {
        name: 'compact',
        description: 'Compact conversation context to reduce token usage',
        input: { hint: 'optional custom instructions' },
      },
      { name: 'review', description: 'Review changes' },
    ]);
    assert.equal(updated.configOptions?.[0]?.id, 'thinkingLevel');
    assert.equal(updated.configOptions?.[0]?.current, 'medium');

    await d.sessions.setModel(session.id, 'anthropic/claude-sonnet-4-5');
    await d.sessions.setConfig(session.id, 'thinkingLevel', 'high');
    const t2 = await d.sessions.prompt(session.id, 'second');
    assert.match(t2.text, /model:anthropic\/claude-sonnet-4-5\|think:high\|imgs:0\|turns:2/);

    await d.sessions.compact(session.id);
    const tCompact = await d.sessions.prompt(session.id, '/compact focus on auth');
    assert.equal(tCompact.stopReason, 'end_turn');
    await d.sessions.shell(session.id, 'echo hi');
    const msgs = await d.sessions.messages(session.id);
    const completedCompactions = msgs.flatMap((m) =>
      m.blocks.filter((b) => b.type === 'compaction' && b.status === 'completed'),
    );
    assert.equal(completedCompactions.length, 2, 'one from compact() and one from /compact, no duplicates');
    assert.ok(
      msgs.some((m) =>
        m.blocks.some((b) => b.type === 'tool_call' && b.name === 'bash' && b.status === 'ok'),
      ),
    );

    // Extension-handled slash commands complete immediately without waiting for agent_settled.
    const t3 = await d.sessions.prompt(session.id, '/handled');
    assert.equal(t3.stopReason, 'end_turn');
  } finally {
    await d.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('pi adapter — a process exit during catalog fetch fails open instead of returning a dead session', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-pi-exit-open-'));
  const adapter = createPiAdapter({ argv: ['node', FAKE_PI] });
  try {
    await assert.rejects(
      adapter.openSession?.({
        sessionId: 'ses-exit-open',
        cwd: dir,
        env: { ...process.env, PI_FAKE_EXIT_AFTER_STATE: '1' } as Record<string, string>,
      }) as Promise<unknown>,
      /pi rpc exited/,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('pi adapter — effort selection rides turns and disappears for a non-reasoning model', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-pi-effort-'));
  const adapter = createPiAdapter({ argv: ['node', FAKE_PI] });
  const d = await createDirijen({ stateDir: join(dir, 'state'), adapters: [adapter] });

  try {
    const session = await d.sessions.create({ adapterId: 'pi', cwd: dir });
    const t1 = await d.sessions.prompt(session.id, 'first');
    assert.match(t1.text, /think:medium/);

    const learned = await d.sessions.get(session.id);
    assert.deepEqual(
      learned.availableEfforts?.map((level) => level.id),
      ['off', 'low', 'medium', 'high'],
    );
    assert.equal(learned.activeEffort, 'medium');

    await assert.rejects(
      d.sessions.setEffort(session.id, 'extreme'),
      (e: unknown) => (e as { code?: string }).code === 'INVALID_STATE',
    );

    await d.sessions.setEffort(session.id, 'high');
    const selected = await d.sessions.get(session.id);
    assert.equal(selected.effort, 'high');
    assert.equal(selected.activeEffort, undefined, 'the previous report described the old setting');

    const t2 = await d.sessions.prompt(session.id, 'second');
    assert.match(t2.text, /think:high/, 'the selected level is applied to the turn');

    // Switch to a model with no reasoning support: Pi drops to `off`, the
    // learned levels clear, and the stale `high` selection is not sent.
    await d.sessions.setModel(session.id, 'fake/no-think-1');
    const t3 = await d.sessions.prompt(session.id, 'third');
    assert.equal(t3.stopReason, 'end_turn');
    assert.match(t3.text, /model:fake\/no-think-1\|think:off/);

    const cleared = await d.sessions.get(session.id);
    assert.deepEqual(cleared.availableEfforts, [], 'no thinking level offered, none advertised');
    assert.equal(cleared.configOptions?.length ?? 0, 0, 'the thought option cleared with the levels');

    // Selecting a level the model cannot offer is left alone by the wrapper,
    // not sent to Pi — the next turn still runs at `off`.
    await d.sessions.setEffort(session.id, 'high');
    const t4 = await d.sessions.prompt(session.id, 'fourth');
    assert.match(t4.text, /think:off/);
  } finally {
    await d.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('pi adapter — interrupt, steer, and interactive confirm attention round-trip', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-pi-attn-'));
  const adapter = createPiAdapter({ argv: ['node', FAKE_PI] });
  const d = await createDirijen({
    stateDir: join(dir, 'state'),
    interactive: true,
    adapters: [adapter],
  });

  try {
    const session = await d.sessions.create({ adapterId: 'pi', cwd: dir });
    const pendingTurn = d.sessions.prompt(session.id, 'please [confirm]');

    let ask: { id: string; generation: number; kind: string } | undefined;
    for (let i = 0; i < 100 && !ask; i += 1) {
      ask = (await d.attention.list({ sessionId: session.id })).find((r) => r.kind === 'permission');
      if (!ask) await new Promise((r) => setTimeout(r, 20));
    }
    assert.ok(ask, 'confirm extension_ui_request became an attention request');
    await d.attention.answer(session.id, ask.id, ask.generation, { type: 'approved' });
    const confirmed = await pendingTurn;
    assert.equal(confirmed.text, 'confirmed!');

    const slow = d.sessions.prompt(session.id, '[slow]');
    await new Promise((r) => setTimeout(r, 50));
    await d.sessions.steer(session.id, 'hurry');
    await d.sessions.interrupt(session.id);
    const cut = await slow;
    assert.equal(cut.stopReason, 'cancelled');
  } finally {
    await d.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('pi adapter — a prompt after interrupting a running tool is not swallowed by the abort settlement', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-pi-abort-next-'));
  const adapter = createPiAdapter({ argv: ['node', FAKE_PI] });
  const d = await createDirijen({
    stateDir: join(dir, 'state'),
    adapters: [adapter],
    env: { ...process.env, PI_FAKE_ABORT_DELAY_MS: '1000' },
  });

  try {
    const session = await d.sessions.create({ adapterId: 'pi', cwd: dir });
    const running = d.sessions.prompt(session.id, '[sleep]');
    running.catch(() => undefined);
    let toolSeen = false;
    for (let i = 0; i < 200 && !toolSeen; i += 1) {
      const messages = await d.sessions.messages(session.id);
      toolSeen = messages.some((message) =>
        message.blocks.some((block) => block.type === 'tool_call' && block.id === 'tc-sleep'),
      );
      if (!toolSeen) await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.ok(toolSeen, 'the sleeping tool call should start');

    await d.sessions.interrupt(session.id);
    const cut = await running;
    assert.equal(cut.stopReason, 'cancelled');

    // Sent while Pi is still settling the aborted turn: the stale
    // agent_settled must not complete this prompt with an empty response.
    const first = await d.sessions.prompt(session.id, 'hello');
    assert.equal(first.stopReason, 'end_turn');
    assert.match(first.text, /echo:hello\|/);

    const second = await d.sessions.prompt(session.id, 'hello again');
    assert.equal(second.stopReason, 'end_turn');
    assert.match(second.text, /echo:hello again\|/);

    const messages = await d.sessions.messages(session.id);
    assert.equal(
      messages.some((message) => JSON.stringify(message).includes('Agent is already processing')),
      false,
      'a prompt queued behind the interrupted run waits for Pi to settle',
    );
    const tool = messages
      .flatMap((message) => message.blocks)
      .find((block) => block.type === 'tool_call' && block.id === 'tc-sleep');
    assert.equal(tool?.type === 'tool_call' ? tool.status : undefined, 'declined');
    assert.ok(
      messages.some((message) =>
        message.blocks.some(
          (block) =>
            block.type === 'notice' &&
            block.message.includes('1 tool call was still running') &&
            block.message.includes('marked cancelled'),
        ),
      ),
      'the interrupted turn explains the cancelled tool call',
    );
  } finally {
    await d.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('pi adapter — native session listing and history paging from disk', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-pi-native-'));
  const sessionsDir = join(dir, 'pi-sessions');
  const workspace = join(dir, 'repo');
  const folder = join(sessionsDir, encodePiSessionDir(workspace));
  await mkdir(folder, { recursive: true });
  const file = join(folder, '2026-11-01T00-00-00-000Z_ses-disk-1.jsonl');
  await writeFile(
    file,
    [
      JSON.stringify({
        type: 'session',
        version: 3,
        id: 'ses-disk-1',
        timestamp: '2026-11-01T00:00:00.000Z',
        cwd: workspace,
      }),
      JSON.stringify({
        type: 'session_info',
        id: 's1',
        parentId: null,
        timestamp: '2026-11-01T00:00:01.000Z',
        name: 'Disk Session',
      }),
      JSON.stringify({
        type: 'message',
        id: 'm1',
        parentId: 's1',
        timestamp: '2026-11-01T00:00:02.000Z',
        message: { role: 'user', content: 'hi', timestamp: 100 },
      }),
      JSON.stringify({
        type: 'message',
        id: 'm2',
        parentId: 'm1',
        timestamp: '2026-11-01T00:00:03.000Z',
        message: {
          role: 'assistant',
          provider: 'openai-codex',
          model: 'gpt-6.1-sol',
          content: [{ type: 'text', text: 'hello' }],
          timestamp: 200,
        },
      }),
    ].join('\n'),
  );

  const file2 = join(folder, '2026-11-02T00-00-00-000Z_ses-disk-2.jsonl');
  await writeFile(
    file2,
    [
      JSON.stringify({
        type: 'session',
        version: 3,
        id: 'ses-disk-2',
        timestamp: '2026-11-02T00:00:00.000Z',
        cwd: workspace,
      }),
      JSON.stringify({
        type: 'message',
        id: 'sys',
        parentId: null,
        timestamp: '2026-11-02T00:00:01.000Z',
        message: { role: 'system', content: '', sections: { preamble: 'x'.repeat(120_000) }, timestamp: 50 },
      }),
      JSON.stringify({
        type: 'message',
        id: 'u1',
        parentId: 'sys',
        timestamp: '2026-11-02T00:00:02.000Z',
        message: {
          role: 'user',
          content: [{ type: 'text', text: 'Explain the bug after huge system prompt' }],
          timestamp: 100,
        },
      }),
    ].join('\n'),
  );

  const adapter = createPiAdapter({ argv: ['node', FAKE_PI] });
  const prev = process.env['PI_CODING_AGENT_SESSION_DIR'];
  process.env['PI_CODING_AGENT_SESSION_DIR'] = sessionsDir;
  try {
    const listed = await adapter.listNativeSessions?.({ cwd: workspace });
    assert.equal(listed?.length, 2);
    const first = listed?.find((s) => s.nativeId === 'ses-disk-1');
    const second = listed?.find((s) => s.nativeId === 'ses-disk-2');
    assert.equal(first?.title, 'Disk Session');
    assert.equal(second?.title, 'Explain the bug after huge system prompt');

    const page = await adapter.readNativeHistory?.({ nativeId: 'ses-disk-1', cwd: workspace, limit: 10 });
    assert.equal(page?.messages.length, 2);
    assert.equal(page?.messages[0]?.role, 'user');
    assert.equal(page?.messages[1]?.role, 'assistant');
  } finally {
    if (prev === undefined) delete process.env['PI_CODING_AGENT_SESSION_DIR'];
    else process.env['PI_CODING_AGENT_SESSION_DIR'] = prev;
    await rm(dir, { recursive: true, force: true });
  }
});

test('pi adapter — native history falls back to session header id when filename suffix differs', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-pi-native-header-'));
  const sessionsDir = join(dir, 'pi-sessions');
  const workspace = join(dir, 'repo');
  const moved = join(dir, 'moved');
  const folder = join(sessionsDir, encodePiSessionDir(workspace));
  await mkdir(folder, { recursive: true });
  await writeFile(
    join(folder, '2026-11-01_other.jsonl'),
    [
      JSON.stringify({ type: 'session', version: 3, id: 'ses-header', cwd: workspace }),
      JSON.stringify({
        type: 'message',
        id: 'm1',
        parentId: null,
        timestamp: '2026-11-01T00:00:01.000Z',
        message: { role: 'user', content: 'hello from header id', timestamp: 100 },
      }),
    ].join('\n'),
  );

  const adapter = createPiAdapter({ argv: ['node', FAKE_PI] });
  const prev = process.env['PI_CODING_AGENT_SESSION_DIR'];
  process.env['PI_CODING_AGENT_SESSION_DIR'] = sessionsDir;
  try {
    const listed = await adapter.listNativeSessions?.({ cwd: workspace });
    assert.equal(listed?.length, 1);
    assert.equal(listed?.[0]?.nativeId, 'ses-header');

    const fromWorkspace = await adapter.readNativeHistory?.({
      nativeId: 'ses-header',
      cwd: workspace,
      limit: 10,
    });
    assert.equal(fromWorkspace?.messages.length, 1);
    assert.equal(fromWorkspace?.messages[0]?.role, 'user');

    const fromMoved = await adapter.readNativeHistory?.({
      nativeId: 'ses-header',
      cwd: moved,
      limit: 10,
    });
    assert.equal(fromMoved?.messages.length, 1);
  } finally {
    if (prev === undefined) delete process.env['PI_CODING_AGENT_SESSION_DIR'];
    else process.env['PI_CODING_AGENT_SESSION_DIR'] = prev;
    await rm(dir, { recursive: true, force: true });
  }
});

test('pi adapter — a model switch keeps the new model window when set_model omits it', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-pi-window-'));
  const adapter = createPiAdapter({ argv: ['node', FAKE_PI] });
  const d = await createDirijen({
    stateDir: join(dir, 'state'),
    adapters: [adapter],
    env: { ...process.env, PI_FAKE_SPARSE_MODEL: '1' },
  });

  try {
    const session = await d.sessions.create({ adapterId: 'pi', cwd: dir });
    await d.sessions.prompt(session.id, 'first');
    assert.equal((await d.sessions.get(session.id)).usage?.contextWindow, 500_000);

    await d.sessions.setModel(session.id, 'anthropic/claude-sonnet-4-5');
    assert.equal(
      (await d.sessions.get(session.id)).usage?.contextWindow,
      200_000,
      'the catalog supplies the new window immediately on the switch',
    );

    await d.sessions.prompt(session.id, 'second');
    assert.equal(
      (await d.sessions.get(session.id)).usage?.contextWindow,
      200_000,
      'and the next turn keeps it',
    );
  } finally {
    await d.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('pi adapter — abort usage does not reset the context meter', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-pi-abort-usage-'));
  const adapter = createPiAdapter({ argv: ['node', FAKE_PI] });
  const d = await createDirijen({
    stateDir: join(dir, 'state'),
    adapters: [adapter],
    env: { ...process.env, PI_FAKE_ZERO_USAGE_ON_ABORT: '1' },
  });

  try {
    const session = await d.sessions.create({ adapterId: 'pi', cwd: dir });
    await d.sessions.prompt(session.id, 'first');
    const before = (await d.sessions.get(session.id)).usage;
    assert.equal(before?.contextTokens, 12);

    const slow = d.sessions.prompt(session.id, '[slow]');
    await new Promise((resolve) => setTimeout(resolve, 50));
    await d.sessions.interrupt(session.id);
    const cut = await slow;
    assert.equal(cut.stopReason, 'cancelled');

    const after = (await d.sessions.get(session.id)).usage;
    assert.equal(after?.contextTokens, 12, 'the abort zero report is not a measurement');
    assert.equal(after?.contextWindow, 500_000);
  } finally {
    await d.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('pi adapter — non-image files pass as path/text references and only raster images go in images[]', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-pi-files-'));
  const adapter = createPiAdapter({ argv: ['node', FAKE_PI] });
  const d = await createDirijen({ stateDir: join(dir, 'state'), adapters: [adapter] });

  try {
    const drawioPath = join(dir, 'flow.drawio');
    await writeFile(drawioPath, '<mxfile><diagram id="d1">node</diagram></mxfile>', 'utf8');
    const svgPath = join(dir, 'icon.svg');
    await writeFile(svgPath, '<svg xmlns="http://www.w3.org/2000/svg"/>', 'utf8');
    const pngPath = join(dir, 'shot.bin');
    const pngBytes = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      'base64',
    );
    await writeFile(pngPath, pngBytes);

    const session = await d.sessions.create({ adapterId: 'pi', cwd: dir });

    // Non-image files (.drawio with octet-stream, .svg with image/svg+xml) never enter `images[]`.
    const t1 = await d.sessions.prompt(session.id, 'inspect diagram', {
      attachments: [
        { uri: `file://${drawioPath}`, name: 'flow.drawio', mediaType: 'application/octet-stream' },
        { uri: `file://${svgPath}`, name: 'icon.svg', mediaType: 'image/svg+xml' },
      ],
    });
    assert.match(t1.text, /imgs:0\|/);
    assert.match(t1.text, /<dirijen_attached_files/);
    assert.match(t1.text, /name="flow\.drawio"/);
    assert.match(t1.text, /name="icon\.svg"/);
    assert.ok(t1.text.includes(drawioPath));

    // Mixed turn: sniffed raster PNG (even with .bin extension and octet-stream) goes in `images[]`,
    // while .drawio stays a file reference; non-image data: URIs decode inline as `<file>`.
    const inlineNote = Buffer.from('hello from note', 'utf8').toString('base64');
    const t2 = await d.sessions.prompt(session.id, 'compare', {
      attachments: [
        { uri: `file://${pngPath}`, name: 'shot.bin', mediaType: 'application/octet-stream' },
        { uri: `file://${drawioPath}`, name: 'flow.drawio', mediaType: 'text/plain' },
        { uri: `data:text/plain;base64,${inlineNote}`, name: 'note.txt', mediaType: 'text/plain' },
      ],
    });
    assert.match(t2.text, /imgs:1\|/);
    assert.match(t2.text, /name="flow\.drawio"/);
    assert.match(t2.text, /hello from note/);
  } finally {
    await d.close();
    await rm(dir, { recursive: true, force: true });
  }
});
