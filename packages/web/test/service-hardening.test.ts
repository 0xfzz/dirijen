import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { StreamItem } from '@dirijen/web-sdk';
import type { PluginHostPorts } from '@dirijen/web-sdk/server';
import { createServerHookPipeline } from '@dirijen/web-sdk/server';
import { Hono } from 'hono';
import { startServer } from '../server.ts';
import { TRUST_ALL_CODE } from '../src/server/code-trust.ts';
import { attachEventLogBridge } from '../src/server/events/event-log-bridge.ts';
import {
  type EventStreamBroadcaster,
  handleEventStreamRequest,
} from '../src/server/events/event-stream-route.ts';
import {
  createHarnessOperationCoordinator,
  executeSerializedHarnessOperation,
} from '../src/server/harnesses/manager/operations.ts';
import { LogBuffer } from '../src/server/log-buffer.ts';
import { createPluginHostPortActivation, createWebHostPorts } from '../src/server/plugins/host-ports.ts';
import { createNativeSearchCache } from '../src/server/routes/native-session-search.ts';
import { sessionMessageRoutes } from '../src/server/routes/session-messages.ts';
import { workspaceRoutes } from '../src/server/routes/workspaces.ts';
import { boot, createTestSession } from './helpers.ts';

const waitFor = async (predicate: () => boolean, timeoutMs = 2000): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error('condition not reached before timeout');
};

function deferred(): { readonly promise: Promise<void>; readonly release: () => void } {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

async function readSseItems(response: Response, count: number): Promise<StreamItem[]> {
  assert.ok(response.body);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const items: StreamItem[] = [];
  let buffered = '';
  try {
    while (items.length < count) {
      const next = await reader.read();
      assert.equal(next.done, false, 'SSE ended before the expected retained window');
      buffered += decoder.decode(next.value, { stream: true });
      let boundary = buffered.indexOf('\n\n');
      while (boundary >= 0) {
        const frame = buffered.slice(0, boundary);
        buffered = buffered.slice(boundary + 2);
        const data = frame
          .split('\n')
          .filter((line) => line.startsWith('data: '))
          .map((line) => line.slice(6))
          .join('\n');
        if (data !== '') items.push(JSON.parse(data) as StreamItem);
        boundary = buffered.indexOf('\n\n');
      }
    }
  } finally {
    await reader.cancel();
  }
  return items;
}

test('accepted prompts stay accepted when later client state and after hooks fail', async () => {
  const app = new Hono();
  const logBuffer = new LogBuffer();
  const calls: Array<{ text: string; clientRequestId?: string }> = [];
  const session = {
    id: 'ses_accepted',
    adapterId: 'demo',
    cwd: '/workspace',
    state: 'idle',
    updatedAt: 1,
  };
  const hooks = createServerHookPipeline();
  let decorationCalls = 0;
  const services = {
    dirijen: {
      adapters: { get: async () => ({ probe: { installed: false } }) },
      sessions: {
        get: async () => session,
        prompt: async (_id: string, text: string, opts: { clientRequestId?: string }) => {
          calls.push({
            text,
            ...(opts.clientRequestId !== undefined ? { clientRequestId: opts.clientRequestId } : {}),
          });
          return { id: 'turn_accepted' };
        },
      },
    },
    clientState: {
      getRecallConfig: () => ({}),
      preparePromptAttachments: () => ({ cancel: () => {}, bindSeq: async () => {} }),
      decorateSession: () => {
        decorationCalls += 1;
        if (decorationCalls > 1) throw new Error('metadata snapshot failed');
        return { ...session, workspaceId: 'workspace-1' };
      },
      onPromptSubmitted: async () => {},
    },
    logBuffer,
    defaultAttentionTimeoutMs: 1000,
    hooks,
  };
  hooks.use('session.afterPrompt', async () => {
    throw new Error('observer failed');
  });
  sessionMessageRoutes.register(app, services as never);
  app.onError((error, c) => c.json({ error: String(error) }, 500));

  const response = await app.request('http://example.com/api/sessions/ses_accepted/prompt', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text: 'run once', clientRequestId: ' request-1 ' }),
  });
  const text = await response.text();
  assert.equal(response.status, 202, text);
  assert.deepEqual(JSON.parse(text), {
    sessionId: 'ses_accepted',
    turnId: 'turn_accepted',
    accepted: true,
    state: 'idle',
  });
  assert.deepEqual(calls, [{ text: 'run once', clientRequestId: 'request-1' }]);
  assert.ok(logBuffer.list().some((entry) => entry.message === 'accepted prompt response snapshot failed'));
  assert.ok(logBuffer.list().some((entry) => entry.message === 'accepted prompt afterPrompt hook failed'));
});

test('SSE exposes an actual retained-window gap but not session-filtered seq gaps', async () => {
  const retained = [
    {
      stream: 'agent',
      seq: 4,
      at: 4,
      sessionId: 'ses_a',
      adapterId: 'demo',
      parentSessionId: null,
      event: { type: 'text.delta', text: 'a' },
    },
    {
      stream: 'agent',
      seq: 5,
      at: 5,
      sessionId: 'ses_b',
      adapterId: 'demo',
      parentSessionId: null,
      event: { type: 'text.delta', text: 'b' },
    },
  ] as StreamItem[];
  const logBuffer = new LogBuffer();
  const open = async (since: number, sessionId?: string): Promise<StreamItem[]> => {
    const params = new URLSearchParams({ since: String(since) });
    if (sessionId !== undefined) params.set('sessionId', sessionId);
    const request = new Request(`http://example.com/api/events?${params}`, {
      signal: new AbortController().signal,
    });
    const response = handleEventStreamRequest(
      {
        req: {
          raw: request,
          query: (key: string) => params.get(key) ?? undefined,
          header: () => undefined,
        },
      } as never,
      {
        activeBroadcaster: { subscribe: () => () => {}, subscriberCount: () => 1 } as EventStreamBroadcaster,
        frameCache: new WeakMap(),
        history: async (filter?: { since?: number; sessionId?: string }) =>
          retained.filter(
            (item) =>
              item.seq > (filter?.since ?? -1) &&
              (filter?.sessionId === undefined || item.sessionId === filter.sessionId),
          ),
        clientState: { decorateStreamItem: (item: StreamItem) => item },
        logBuffer,
        paneEvents: { subscribe: () => () => {} },
        now: () => 42,
      } as never,
    );
    return readSseItems(response, since === 1 ? 3 : 1);
  };

  const replay = await open(1);
  assert.equal(replay.length, 3);
  assert.deepEqual(replay[0], {
    stream: 'runtime',
    seq: 1,
    at: 42,
    sessionId: null,
    event: { type: 'stream.lagged', fromSeq: 2, toSeq: 4, missed: 2 },
  });
  assert.deepEqual(
    replay.slice(1).map((item) => item.seq),
    [4, 5],
  );

  const filtered = await open(3, 'ses_b');
  assert.equal(filtered.length, 1, 'seq 4 belongs to another session and is not a lost ses_b event');
  assert.equal(filtered[0]?.seq, 5);
  assert.equal(
    filtered.some((item) => item.stream === 'runtime' && item.event.type === 'stream.lagged'),
    false,
  );
});

test('a real bounded runtime history emits lag before its retained reconnect window', async (t) => {
  const booted = await boot({ historyLimit: 2 });
  t.after(() => booted.dispose());
  for (let index = 0; index < 4; index += 1) {
    const created = await createTestSession(booted, { title: `Retained ${index}` });
    assert.equal(created.status, 201, JSON.stringify(created.body));
  }

  const response = await booted.fetch('/api/events?since=1');
  assert.equal(response.status, 200);
  const items = await readSseItems(response, 3);
  const lag = items[0];
  assert.ok(lag?.stream === 'runtime' && lag.event.type === 'stream.lagged');
  assert.equal(lag.seq, 1);
  assert.equal(lag.event.fromSeq, 2);
  const firstRetained = items[1];
  assert.ok(firstRetained);
  assert.equal(lag.event.toSeq, firstRetained.seq);
  assert.equal(lag.event.missed, firstRetained.seq - 2);
  assert.ok((items[2]?.seq ?? 0) > firstRetained.seq, 'retained events replay in order after the lag notice');
});

test('event observers fail independently and the bridge continues logging later events', async () => {
  const log = new LogBuffer();
  const items = [
    {
      stream: 'runtime',
      seq: 1,
      at: 1,
      sessionId: 'ses_observer',
      event: { type: 'prompt.submitted', sessionId: 'ses_observer', turnId: 'turn_1', text: 'one' },
    },
    {
      stream: 'agent',
      seq: 2,
      at: 2,
      sessionId: 'ses_observer',
      adapterId: 'demo',
      parentSessionId: null,
      event: { type: 'error', message: 'later event survived' },
    },
  ] as StreamItem[];
  let index = 0;
  let observerCalls = 0;
  const iterator: AsyncIterator<StreamItem> = {
    next: () => {
      const item = items[index++];
      return item === undefined
        ? new Promise(() => {})
        : Promise.resolve({ done: false, value: item } as IteratorResult<StreamItem>);
    },
    return: async () => ({ done: true, value: undefined }) as IteratorResult<StreamItem>,
  };
  const dispose = attachEventLogBridge(
    { events: { subscribe: () => ({ [Symbol.asyncIterator]: () => iterator }) } } as never,
    log,
    undefined,
    {
      onItem: () => {
        observerCalls += 1;
        if (observerCalls === 1) throw new Error('observer boom');
      },
    },
  );
  try {
    await waitFor(() => log.list().some((entry) => entry.message.includes('later event survived')));
    assert.ok(log.list().some((entry) => entry.message === 'event stream observer failed'));
    assert.equal(observerCalls, 2, 'one observer failure does not stop the subscription');
  } finally {
    await dispose();
  }
});

test('native session cache prunes weighted LRU entries and bypasses oversized values', async () => {
  const cache = createNativeSearchCache({ maxSessions: 2, ttlMs: 1000 });
  const calls = { a: 0, b: 0 };
  const pair = (key: string): readonly { nativeId: string }[] => [
    { nativeId: `${key}-1` },
    { nativeId: `${key}-2` },
  ];
  const load = async (key: 'a' | 'b') => {
    calls[key] += 1;
    return pair(key);
  };
  await cache.getOrLoad('a', () => load('a'));
  await cache.getOrLoad('a', () => load('a'));
  await cache.getOrLoad('b', () => load('b'));
  await cache.getOrLoad('b', () => load('b'));
  assert.deepEqual(calls, { a: 1, b: 1 });
  await cache.getOrLoad('a', () => load('a'));
  await cache.getOrLoad('b', () => load('b'));
  assert.deepEqual(calls, { a: 2, b: 2 }, 'the least recently used cached list is evicted at the weight cap');

  let oversizedCalls = 0;
  const boundedText = createNativeSearchCache({ maxContentBytes: 4, ttlMs: 1000 });
  const loadOversized = async () => {
    oversizedCalls += 1;
    return [{ nativeId: 'longer-than-four-bytes' }];
  };
  assert.equal(
    (await boundedText.getOrLoad('large', loadOversized)).length,
    1,
    'oversized matches are not truncated',
  );
  await boundedText.getOrLoad('large', loadOversized);
  assert.equal(oversizedCalls, 2, 'oversized native content is not retained');
});

test('implicit worktree selection is deterministic for equal session timestamps', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dirijen-service-worktree-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const makeRepo = async (name: string): Promise<string> => {
    const repo = join(root, name);
    await mkdir(repo, { recursive: true });
    execFileSync('git', ['init', '-b', 'main'], { cwd: repo });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repo });
    execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: repo });
    await writeFile(join(repo, 'README.md'), `${name}\n`);
    execFileSync('git', ['add', 'README.md'], { cwd: repo });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repo });
    return realpath(repo);
  };
  const firstRepo = await makeRepo('first');
  const selectedRepo = await makeRepo('selected');
  const app = new Hono();
  workspaceRoutes.register(app, {
    dirijen: {
      sessions: {
        list: async () => [
          { id: 'session-z', cwd: firstRepo, updatedAt: 100 },
          { id: 'session-a', cwd: selectedRepo, updatedAt: 100 },
        ],
      },
    },
    clientState: {
      getWorkspace: () => ({ id: 'ws', name: 'Workspace' }),
      sessionIdsInWorkspace: () => ['session-z', 'session-a'],
    },
    logBuffer: new LogBuffer(),
  } as never);
  app.onError((error, c) => c.json({ error: String(error) }, 500));

  const response = await app.request('http://example.com/api/workspaces/ws/worktrees', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ branch: 'feat/deterministic' }),
  });
  const text = await response.text();
  assert.equal(response.status, 201, text);
  const body = JSON.parse(text) as { subworkspace: { repoRoot: string } };
  assert.equal(body.subworkspace.repoRoot, selectedRepo, 'session id breaks equal-timestamp ambiguity');
});

test('harness after hooks finish inside per-id FIFO while unrelated ids proceed', async () => {
  const hooks = createServerHookPipeline();
  const gate = deferred();
  const events: string[] = [];
  let delayed = false;
  hooks.use('adapter.afterEnable', async (payload, next) => {
    const id = (payload as { adapterId: string }).adapterId;
    events.push(`after:start:${id}`);
    if (id === 'a' && !delayed) {
      delayed = true;
      await gate.promise;
    }
    events.push(`after:end:${id}`);
    return next(payload);
  });
  const operations = createHarnessOperationCoordinator();
  const run = (adapterId: string, value: number) =>
    executeSerializedHarnessOperation(operations, {
      hooks,
      beforeHook: 'adapter.beforeEnable',
      afterHook: 'adapter.afterEnable',
      input: { adapterId },
      async run(resolved) {
        events.push(`run:${resolved.adapterId}:${value}`);
        return { result: value, afterPayload: { adapterId: resolved.adapterId, enabled: true } };
      },
    });

  const first = run('a', 1);
  await waitFor(() => events.includes('after:start:a'));
  const second = run('a', 2);
  const unrelated = run('b', 3);
  await unrelated;
  assert.equal(events.includes('run:a:2'), false, 'same-id work cannot overtake its after hook');
  assert.ok(events.includes('run:b:3'), 'an unrelated harness is not globally blocked');
  gate.release();
  await Promise.all([first, second]);
  assert.deepEqual(
    events.filter((entry) => entry.includes(':a')),
    ['run:a:1', 'after:start:a', 'after:end:a', 'run:a:2', 'after:start:a', 'after:end:a'],
  );
});

test('plugin scheduler handles are canceled by the real disable lifecycle', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dirijen-service-timers-'));
  const stateDir = await mkdtemp(join(tmpdir(), 'dirijen-service-timers-state-'));
  const pluginDir = join(root, 'timer-owner');
  await mkdir(join(pluginDir, 'dist'), { recursive: true });
  await writeFile(
    join(pluginDir, 'dirijen.plugin.json'),
    JSON.stringify({
      id: 'timer-owner',
      displayName: 'Timer Owner',
      apiVersion: '*',
      server: './dist/server.mjs',
    }),
  );
  const key = '__dirijen_service_hardening_timer_probe__';
  const probe = { generation: 0, marks: [] as number[] };
  (globalThis as Record<string, unknown>)[key] = probe;
  await writeFile(
    join(pluginDir, 'dist', 'server.mjs'),
    `export function onStart(ctx) {
      const state = globalThis[${JSON.stringify(key)}];
      state.generation += 1;
      const generation = state.generation;
      ctx.host.scheduler.setTimeout(() => state.marks.push(generation), 5);
      ctx.host.scheduler.setInterval(() => state.marks.push(generation), 5);
    }`,
  );
  const server = await startServer({
    codeTrust: TRUST_ALL_CODE,
    port: 0,
    stateDir,
    quiet: true,
    noAuth: true,
    wrappers: { adapters: [], adapterSpecs: [] },
    pluginSources: [{ type: 'workspace', dir: root }],
  });
  t.after(async () => {
    await server.close();
    delete (globalThis as Record<string, unknown>)[key];
    await rm(root, { recursive: true, force: true });
    await rm(stateDir, { recursive: true, force: true });
  });

  await waitFor(() => probe.marks.length >= 2 && probe.generation === 1);
  await server.plugins.manager.disable('timer-owner');
  const disabledMarks = probe.marks.length;
  await new Promise((resolve) => setTimeout(resolve, 35));
  assert.equal(probe.marks.length, disabledMarks, 'disable cancels both timeout and repeat handles');

  await server.plugins.manager.enable('timer-owner');
  await waitFor(() => probe.generation === 2 && probe.marks.some((mark) => mark === 2));
  assert.equal(
    probe.marks.slice(disabledMarks).some((mark) => mark === 1),
    false,
    'the retired activation cannot post late timer callbacks after re-enable',
  );
});

test('plugin activation scopes cancel raw handles and make retired scheduling inert', () => {
  let allocations = 0;
  let cancellations = 0;
  const callbacks: Array<() => void> = [];
  const base: PluginHostPorts = {
    ...createWebHostPorts(),
    scheduler: {
      setTimeout: (callback: () => void) => {
        allocations += 1;
        callbacks.push(callback);
        return {
          cancel: () => {
            cancellations += 1;
          },
        };
      },
      setInterval: (callback: () => void) => {
        allocations += 1;
        callbacks.push(callback);
        return {
          cancel: () => {
            cancellations += 1;
          },
        };
      },
      sleep: async () => {},
    },
  };
  const activation = createPluginHostPortActivation(base);
  let executions = 0;
  const timeout = activation.ports.scheduler.setTimeout(() => {
    executions += 1;
  }, 5);
  const interval = activation.ports.scheduler.setInterval(() => {
    executions += 1;
  }, 5);
  activation.release();
  activation.release();
  assert.equal(cancellations, 2);
  for (const callback of callbacks) callback();
  assert.equal(executions, 0);
  activation.ports.scheduler.setTimeout(() => {
    executions += 1;
  }, 5);
  activation.ports.scheduler.setInterval(() => {
    executions += 1;
  }, 5);
  assert.equal(allocations, 2, 'retired contexts never allocate replacement host work');
  timeout.cancel();
  interval.cancel();
  assert.equal(cancellations, 2);
});
