/**
 * A long-lived EXEC harness: one process across turns, driven by frames on stdin
 * (G1 for the exec builder). Runs against `test/harness/session-agent.mjs`, a real
 * child process that reports its own pid, so "same process" is a measured fact.
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createCtx } from '@dirijen/platform';
import type { Dirijen } from '@dirijen/protocol';
import type { DirijenError } from '@dirijen/protocol/adapter';
import { createDirijen } from '@dirijen/runtime';
import { openExecSession } from '../src/adapters/exec-session.ts';
import { defineExecAdapter, type ExecAdapterSpec, type Line, str } from '../src/index.ts';

const AGENT = fileURLToPath(new URL('./harness/session-agent.mjs', import.meta.url));

const persistentSpec = (opts: { nativeSessions?: boolean } = {}): ExecAdapterSpec => ({
  id: 'pers',
  name: 'Persistent Harness',
  probe: { binary: 'node' },
  capabilities: { streaming: true, resume: true },
  launch: {
    argv: ['node', AGENT],
    prompt: { via: 'stdin' },
    resume: { flag: '--resume' },
    model: { flag: '--model' },
    permissionMode: { flag: '--mode' },
  },
  permissions: {
    flag: '--mode',
    modes: { ask: 'default', plan: 'plan', fast: 'turbo', refused: 'nope' },
  },
  rules: [
    {
      event: 'session.started',
      when: (l) => l['type'] === 'init',
      set: { sessionId: (l) => str(l['session_id']), model: (l) => str(l['model']) },
    },
    { event: 'text.delta', when: (l) => l['type'] === 'delta', set: { text: (l) => str(l['text']) } },
    {
      event: 'turn.completed',
      when: (l) => l['type'] === 'result' && l['subtype'] === 'success',
      set: { stopReason: (l) => str(l['stop_reason']) ?? 'end_turn' },
    },
    {
      event: 'error',
      when: (l) => l['type'] === 'result' && l['subtype'] !== 'success',
      set: { message: () => 'turn failed', fatal: () => true },
    },
  ],
  session: {
    turnFrame: (prompt) => ({ type: 'turn', prompt }),
    interruptFrame: (requestId) => ({
      type: 'control_request',
      request_id: requestId,
      request: { subtype: 'interrupt' },
    }),
    setModelFrame: (requestId, model) => ({
      type: 'control_request',
      request_id: requestId,
      request: { subtype: 'set_model', model },
    }),
    setModeFrame: (requestId, mode) => ({
      type: 'control_request',
      request_id: requestId,
      request: { subtype: 'set_mode', mode },
    }),
    response: (line: Line, requestId) => {
      if (line['type'] !== 'control_response') return null;
      const body = line['response'] as { request_id?: string; subtype?: string } | undefined;
      if (body?.request_id !== requestId) return null;
      return body.subtype === 'success';
    },
  },
  attention: { structured: false, kinds: ['permission'], onNoAnswer: 'deny' },
  auth: { allowed: ['none'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
  ...(opts.nativeSessions
    ? {
        nativeSessions: async () => [{ nativeId: 'stored-7', title: 'Stored', updatedAt: 5 }],
      }
    : {}),
});

async function world(
  opts: { nativeSessions?: boolean } = {},
): Promise<{ d: Dirijen; dir: string; done(): Promise<void> }> {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-exec-session-'));
  const d = await createDirijen({
    stateDir: join(dir, 'state'),
    adapters: [defineExecAdapter(persistentSpec(opts))],
    interruptGraceMs: 200,
  });
  return {
    d,
    dir,
    async done() {
      await d.close();
      await rm(dir, { recursive: true, force: true });
    },
  };
}

/** The pid and model a turn reported, from its one text delta. */
function reportedBy(text: string): { pid: string; model: string; mode: string } {
  const match = /pid=(\d+) model=(\S+) mode=(\S+)/.exec(text);
  assert.ok(match, `unexpected turn text: ${text}`);
  return { pid: match[1] as string, model: match[2] as string, mode: match[3] as string };
}

const code = (c: string) => (e: unknown) => (e as DirijenError).code === c;

test('exec session — several turns share one process, and the session records its harness id', async () => {
  const { d, dir, done } = await world();
  try {
    const session = await d.sessions.create({ adapterId: 'pers', cwd: dir, onNoAnswer: 'deny' });
    const first = reportedBy((await d.sessions.prompt(session.id, 'one')).text);
    const second = reportedBy((await d.sessions.prompt(session.id, 'two')).text);
    assert.equal(second.pid, first.pid, 'the same harness process served both turns');
    assert.equal((await d.sessions.get(session.id)).nativeId, `sess-${first.pid}`);
    assert.deepEqual((await d.adapters.get('pers')).session, {
      longLived: true,
      importable: false,
      history: false,
    });
  } finally {
    await done();
  }
});

test('exec session — a model change is sent to the live process, not a restart', async () => {
  const { d, dir, done } = await world();
  try {
    const session = await d.sessions.create({ adapterId: 'pers', cwd: dir, onNoAnswer: 'deny' });
    const before = reportedBy((await d.sessions.prompt(session.id, 'one')).text);
    await d.sessions.setModel(session.id, 'swift-2');
    const after = reportedBy((await d.sessions.prompt(session.id, 'two')).text);
    assert.equal(after.model, 'swift-2');
    assert.equal(after.pid, before.pid, 'the model changed in the same process');
  } finally {
    await done();
  }
});

test('exec session — a mode is translated through the spec and applied live', async () => {
  const { d, dir, done } = await world();
  try {
    const session = await d.sessions.create({ adapterId: 'pers', cwd: dir, onNoAnswer: 'deny' });
    await d.sessions.setMode(session.id, 'fast');
    const turn = reportedBy((await d.sessions.prompt(session.id, 'go')).text);
    assert.equal(turn.mode, 'turbo', 'the harness received its own vocabulary, not ours');
  } finally {
    await done();
  }
});

test('exec session — a mode the harness refuses surfaces as a refusal, not a silent change', async () => {
  const { d, dir, done } = await world();
  try {
    const session = await d.sessions.create({ adapterId: 'pers', cwd: dir, onNoAnswer: 'deny' });
    // A refusal needs a live process to refuse it; before the first turn there is none.
    await d.sessions.prompt(session.id, 'open the process');
    await assert.rejects(d.sessions.setMode(session.id, 'refused'), code('INVALID_STATE'));
    assert.equal(
      (await d.sessions.get(session.id)).permissionMode,
      undefined,
      'a refused mode is not recorded',
    );
  } finally {
    await done();
  }
});

test('exec session — interrupt asks the harness to stop its own turn; the process survives', async () => {
  const { d, dir, done } = await world();
  try {
    const session = await d.sessions.create({ adapterId: 'pers', cwd: dir, onNoAnswer: 'deny' });
    const running = d.sessions.prompt(session.id, 'slow task');
    await new Promise((resolve) => setTimeout(resolve, 150));
    await d.sessions.interrupt(session.id);
    const turn = await running;
    assert.equal(turn.stopReason, 'cancelled');

    const next = reportedBy((await d.sessions.prompt(session.id, 'after')).text);
    assert.ok(next.pid, 'the process still answers');
  } finally {
    await done();
  }
});

test('exec session — a process that dies mid-turn fails that turn, and the next turn starts fresh', async () => {
  const { d, dir, done } = await world();
  try {
    const session = await d.sessions.create({ adapterId: 'pers', cwd: dir, onNoAnswer: 'deny' });
    const before = reportedBy((await d.sessions.prompt(session.id, 'one')).text);
    const died = await d.sessions.prompt(session.id, 'die now');
    assert.equal(died.stopReason, 'error');
    assert.equal((await d.sessions.get(session.id)).state, 'errored');

    const after = reportedBy((await d.sessions.prompt(session.id, 'again')).text);
    assert.notEqual(after.pid, before.pid, 'a dead process is replaced, not reused');
  } finally {
    await done();
  }
});

test('exec session — native sessions are listed and an imported one is resumed', async () => {
  const { d, dir, done } = await world({ nativeSessions: true });
  try {
    const native = await d.adapters.listNative('pers', { cwd: dir });
    assert.deepEqual(
      native.map((n) => n.nativeId),
      ['stored-7'],
    );
    const imported = await d.sessions.importNative('pers', 'stored-7', { cwd: dir, onNoAnswer: 'deny' });
    assert.equal(imported.nativeId, 'stored-7');
    await d.sessions.prompt(imported.id, 'carry on');
    assert.equal((await d.sessions.get(imported.id)).nativeId, 'stored-7');
  } finally {
    await done();
  }
});

test('exec session — control reply timeout rejects promptly when a child never answers', async () => {
  const silentSpec: ExecAdapterSpec = {
    ...persistentSpec(),
    launch: { argv: ['node', '-e', 'process.stdin.resume()'], prompt: { via: 'stdin' } },
  };
  const ctx = createCtx({ quiet: true });
  const session = await openExecSession(
    ctx,
    silentSpec,
    { sessionId: 's-timeout', cwd: process.cwd() },
    { controlTimeoutMs: 25 },
  );
  try {
    await assert.rejects(session.setModel?.('model-x') ?? Promise.resolve(), {
      code: 'INVALID_STATE',
      message: /did not answer the model 'model-x' in time/,
    });
  } finally {
    await session.close();
  }
});
