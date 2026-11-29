/**
 * Test helpers.
 *
 * Everything here is a *fake*, not a mock (ch. 7 §8.9): a real child process and
 * a real temp directory, so the code under test never knows it is being tested.
 * The only thing we avoid is depending on an installed harness.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineExecAdapter } from '../src/adapters/exec.ts';
import type { ExecAdapterSpec, Line } from '../src/contract/adapter-spec.ts';
import type { AttentionOutcome } from '../src/contract/attention.ts';
import type { AttentionRouter } from '../src/core/attention.ts';
import { createAttentionRouter } from '../src/core/attention.ts';
import type { Bus } from '../src/core/bus.ts';
import { createBus } from '../src/core/bus.ts';
import type { CoreCtx } from '../src/core/ctx.ts';
import { createCtx } from '../src/core/ctx.ts';
import type { PolicyEngine } from '../src/core/policy.ts';
import { createPolicy } from '../src/core/policy.ts';
import { createRegistry } from '../src/core/registry.ts';
import type { Sessions } from '../src/core/sessions.ts';
import { createSessions } from '../src/core/sessions.ts';
import { createStatusEmitter } from '../src/core/status-osc.ts';
import type { Store } from '../src/core/store.ts';
import { createStore } from '../src/core/store.ts';
import { get, num, str } from '../src/data/get.ts';

export const FAKE_AGENT = new URL('./harness/fake-agent.mjs', import.meta.url).pathname;

export interface Harness {
  ctx: CoreCtx;
  dir: string;
  store: Store;
  bus: Bus;
  policy: PolicyEngine;
  router: AttentionRouter;
  sessions: Sessions;
  dispose(): Promise<void>;
}

/**
 * The fake harness as a typed spec — the same path a real CLI takes: probe, launch,
 * map lines, one turn end. `fake-agent.mjs` speaks the NDJSON + stdio-attention
 * convention the exec builder compiles against.
 */
export function fakeSpec(
  opts: {
    perm?: boolean;
    fail?: boolean;
    structured?: boolean;
    askQuestion?: boolean;
    commands?: boolean;
    fork?: boolean;
    modes?: boolean;
    attach?: boolean;
    id?: string;
  } = {},
): ExecAdapterSpec {
  const id = opts.id ?? 'fake';
  const structured = opts.structured ?? true;
  const extra = [
    ...(opts.perm ? ['--perm'] : []),
    ...(opts.fail ? ['--fail'] : []),
    ...(opts.askQuestion ? ['--ask-question'] : []),
    ...(opts.commands ? ['--commands'] : []),
  ];

  return {
    id,
    name: 'Fake Harness',

    probe: { binary: 'node', version: { args: ['--version'], regex: /v(\d+\.\d+\.\d+)/ } },
    capabilities: { streaming: true, resume: true },

    launch: {
      argv: ['node', FAKE_AGENT, ...extra],
      prompt: { flag: '--prompt' },
      resume: { flag: '--resume' },
      ...(opts.fork ? { fork: { flag: '--fork' } } : {}),
      ...(opts.modes ? { permissionMode: { flag: '--mode' } } : {}),
      ...(opts.attach ? { attach: { flag: '--attach', repeat: true } } : {}),
    },

    // A common real shape: names only, on the init line.
    ...(opts.commands
      ? {
          commands: (line: Line) => {
            if (line.type !== 'system' || line.subtype !== 'init') return undefined;
            const raw = line.slash_commands;
            if (!Array.isArray(raw)) return undefined;
            return raw
              .filter((name): name is string => typeof name === 'string' && name !== '')
              .map((name) => ({ name, description: '' }));
          },
        }
      : {}),

    rules: [
      {
        event: 'session.started',
        when: (l) => l.type === 'system' && l.subtype === 'init',
        set: {
          sessionId: (l) => str(l.session_id),
          cwd: (l) => str(l.cwd),
          model: (l) => str(l.model),
        },
      },
      { event: 'text.delta', when: (l) => l.type === 'delta', set: { text: (l) => str(l.text) } },
      {
        event: 'tool.call',
        when: (l) => l.type === 'tool_use',
        set: { id: (l) => str(l.id), name: (l) => str(l.name), input: (l) => l.input },
      },
      {
        event: 'tool.result',
        when: (l) => l.type === 'tool_result',
        set: {
          id: (l) => str(l.id),
          status: (l) => str(l.status) ?? 'ok',
          result: (l) => l.result,
        },
      },
      {
        event: 'usage',
        when: (l) => l.type === 'result' && get(l, 'usage') !== undefined,
        set: {
          inputTokens: (l) => num(get(l, 'usage', 'input_tokens')),
          outputTokens: (l) => num(get(l, 'usage', 'output_tokens')),
        },
      },
      {
        event: 'turn.completed',
        when: (l) => l.type === 'result',
        set: { stopReason: (l) => str(l.stop_reason) ?? 'end_turn' },
      },
    ],

    attention: {
      structured,
      kinds: ['permission'],
      policyIntercept: structured,
      ...(structured ? {} : { onNoAnswer: 'deny' as const }),
    },

    auth: {
      allowed: ['none'],
      orchestratorConsumerOAuth: 'allowed',
      requiresUnmodifiedBinary: false,
    },

    resumeArgv: (id) => ['node', 'fake-agent.mjs', '--resume', id],
  };
}

export async function createHarness(
  opts: {
    perm?: boolean;
    fail?: boolean;
    structured?: boolean;
    askQuestion?: boolean;
    commands?: boolean;
    fork?: boolean;
    modes?: boolean;
    attach?: boolean;
    interactive?: boolean;
    policy?: unknown[];
  } = {},
): Promise<Harness> {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-test-'));
  const ctx = createCtx({ quiet: true });
  const store = createStore(ctx, { dir });
  await store.load();

  const bus = createBus({ onItem: (item) => store.append(item) });
  const policy = createPolicy();
  if (opts.policy) policy.add(opts.policy);

  const registry = createRegistry();
  const spec = fakeSpec({
    perm: opts.perm,
    fail: opts.fail,
    structured: opts.structured,
    askQuestion: opts.askQuestion,
    commands: opts.commands,
    fork: opts.fork,
    modes: opts.modes,
    attach: opts.attach,
  });
  registry.register(defineExecAdapter(spec, { ctx }), 'user');

  const router = createAttentionRouter({ ctx, store, bus, policy });
  const sessions = createSessions({
    ctx,
    store,
    bus,
    router,
    registry,
    policy,
    status: createStatusEmitter(ctx, false),
    strict: true,
    interactive: opts.interactive ?? false,
    defaultOnNoAnswer: 'deny',
  });

  router.onSettled = (record) => {
    const session = store.getSession(record.request.sessionId);
    if (!session) return;
    session.pendingAttention = session.pendingAttention.filter((id) => id !== record.request.id);
    store.putSession(session);
  };

  return {
    ctx,
    dir,
    store,
    bus,
    policy,
    router,
    sessions,
    async dispose() {
      await sessions.dispose();
      bus.close();
      await store.close();
      await rm(dir, { recursive: true, force: true });
    },
  };
}

/** Wait until `predicate` holds, polling the fake adapter's state. */
export async function waitFor(
  predicate: () => boolean,
  opts: { timeoutMs?: number; label?: string } = {},
): Promise<void> {
  const timeoutMs = opts.timeoutMs ?? 3000;
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) {
      throw new Error(`timed out waiting for ${opts.label ?? 'condition'}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/**
 * `waitFor` for an async predicate — for tests that poll the public API (`events`,
 * `attention`) rather than the in-process router.
 */
export async function until(
  predicate: () => Promise<boolean>,
  opts: { timeoutMs?: number; label?: string } = {},
): Promise<void> {
  const timeoutMs = opts.timeoutMs ?? 5000;
  const started = Date.now();
  while (!(await predicate())) {
    if (Date.now() - started > timeoutMs) {
      throw new Error(`timed out waiting for ${opts.label ?? 'condition'}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** A policy that auto-answers permission requests, refusing one dangerous prefix. */
export const allowGitPolicy: unknown[] = [
  { match: { agent: 'fake', kind: 'permission', command: 'rm -rf *' }, action: 'reject_once' },
  { match: { kind: 'permission' }, action: 'allow_once' },
];

export type { AttentionOutcome };
