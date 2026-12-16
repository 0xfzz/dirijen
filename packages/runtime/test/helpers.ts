/**
 * Test helpers.
 *
 * Everything here is a *fake*, not a mock (ch. 7 §8.9): a real child process and
 * a real temp directory, so the code under test never knows it is being tested.
 */
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { createCtx } from '@dirijen/platform';
import {
  type AdapterCtx,
  type AgentAdapter,
  type AgentEvent,
  type AttentionOutcome,
  type AttentionRequestDraft,
  defineAdapter,
  type PermissionMode,
  type Question,
  type RunOptions,
} from '@dirijen/protocol/adapter';
import type { AttentionRouter } from '../src/attention.ts';
import { createAttentionRouter } from '../src/attention.ts';
import type { Bus } from '../src/bus.ts';
import { createBus } from '../src/bus.ts';
import type { PolicyEngine } from '../src/policy.ts';
import { createPolicy } from '../src/policy.ts';
import { createRegistry } from '../src/registry.ts';
import type { Sessions } from '../src/sessions/sessions.ts';
import { createSessions } from '../src/sessions/sessions.ts';
import type { Store } from '../src/store.ts';
import { createStore } from '../src/store.ts';

export const FAKE_AGENT = new URL('./harness/fake-agent.mjs', import.meta.url).pathname;

export interface Harness {
  ctx: AdapterCtx;
  dir: string;
  store: Store;
  bus: Bus;
  policy: PolicyEngine;
  router: AttentionRouter;
  sessions: Sessions;
  dispose(): Promise<void>;
}

export interface FakeAdapterOpts {
  perm?: boolean;
  fail?: boolean;
  structured?: boolean;
  askQuestion?: boolean;
  commands?: boolean;
  fork?: boolean;
  modes?: boolean;
  attach?: boolean;
  selectModel?: boolean;
  id?: string;
  permissionModes?: PermissionMode[];
}

function toDraft(line: Record<string, unknown>): AttentionRequestDraft {
  return {
    kind: line['kind'] === 'question' ? 'question' : 'permission',
    behaviour: line['behaviour'] === 'turn-ending' ? 'turn-ending' : 'blocking',
    title: typeof line['title'] === 'string' ? line['title'] : 'Approval requested',
    ...(typeof line['detail'] === 'string' ? { detail: line['detail'] } : {}),
    ...(Array.isArray(line['options'])
      ? { options: line['options'] as NonNullable<AttentionRequestDraft['options']> }
      : {}),
    ...(Array.isArray(line['questions']) ? { questions: line['questions'] as Question[] } : {}),
    canDefer: Boolean(line['canDefer']),
    meta: {
      ...(typeof line['tool'] === 'string' ? { tool: line['tool'] } : {}),
      ...(typeof line['command'] === 'string' ? { command: line['command'] } : {}),
    },
  };
}

/**
 * The fake harness built directly over `@dirijen/protocol/adapter` (`defineAdapter`),
 * driving `fake-agent.mjs` as a child process with no exec builder in core.
 */
export function fakeAdapter(opts: FakeAdapterOpts = {}): AgentAdapter {
  const id = opts.id ?? 'fake';
  const structured = opts.structured ?? true;
  const extra = [
    ...(opts.perm ? ['--perm'] : []),
    ...(opts.fail ? ['--fail'] : []),
    ...(opts.askQuestion ? ['--ask-question'] : []),
    ...(opts.commands ? ['--commands'] : []),
  ];

  return defineAdapter({
    id,
    name: 'Fake Harness',
    tier: 'T1',
    probe: async () => ({
      installed: true,
      binary: 'node',
      version: process.version.slice(1),
      auth: { state: 'unknown' },
    }),
    capabilities: {
      streaming: true,
      resume: true,
      commands: opts.commands ?? false,
      fork: opts.fork ?? false,
      modes: opts.modes ?? false,
      images: opts.attach ?? false,
      ...(opts.selectModel !== undefined ? { selectModel: opts.selectModel } : {}),
    },
    ...(opts.permissionModes ? { permissionModes: () => opts.permissionModes ?? [] } : {}),
    attention: {
      structured,
      kinds: ['permission'],
      outcomes: structured ? ['selected', 'approved', 'rejected', 'cancelled', 'timed_out', 'deferred'] : [],
      persistence: 'none',
      policyBinding: false,
      policyIntercept: structured,
    },
    ...(structured ? {} : { onNoAnswer: 'deny' as const }),
    auth: {
      allowed: ['none'],
      orchestratorConsumerOAuth: 'allowed',
      requiresUnmodifiedBinary: false,
    },

    async *run(runOpts: RunOptions): AsyncIterable<AgentEvent> {
      const argv = [
        FAKE_AGENT,
        ...extra,
        '--prompt',
        runOpts.prompt,
        ...(runOpts.resume ? ['--resume', runOpts.resume] : []),
        ...(runOpts.fork ? ['--fork', runOpts.fork] : []),
        ...(runOpts.permissionMode ? ['--mode', runOpts.permissionMode] : []),
      ];

      const child = spawn(process.execPath, argv, {
        cwd: runOpts.cwd,
        env: { ...process.env, ...runOpts.env },
        stdio: ['pipe', 'pipe', 'pipe'],
      });

      const onAbort = () => child.kill('SIGTERM');
      runOpts.signal?.addEventListener('abort', onAbort, { once: true });

      const rl = createInterface({ input: child.stdout, crlfDelay: Infinity });
      const pendingReplies = new Set<Promise<void>>();
      let sawTurnCompleted = false;

      const exitPromise = new Promise<number>((resolve) => {
        child.once('close', (code) => resolve(code ?? 1));
      });

      try {
        for await (const rawLine of rl) {
          if (!rawLine.trim()) continue;
          const line = JSON.parse(rawLine) as Record<string, unknown>;

          if (line['type'] === 'permission_request') {
            const draft = toDraft(line);
            if (!structured) continue;
            const requestPromise = (
              runOpts.attention.onRequest?.(draft) ?? Promise.resolve<AttentionOutcome>({ type: 'rejected' })
            ).then((outcome) => {
              if (draft.behaviour !== 'turn-ending' && child.stdin.writable) {
                child.stdin.write(`${JSON.stringify({ type: 'permission_response', outcome })}\n`);
              }
            });
            pendingReplies.add(requestPromise);
            void requestPromise.finally(() => pendingReplies.delete(requestPromise));
            if (draft.behaviour === 'turn-ending') {
              yield {
                type: 'permission.request',
                request: {
                  id: typeof line['id'] === 'string' ? line['id'] : `q_${Date.now()}`,
                  sessionId: runOpts.sessionId,
                  generation: 0,
                  createdAt: Date.now(),
                  ...draft,
                },
              };
            }
            continue;
          }

          if (line['type'] === 'system' && line['subtype'] === 'init') {
            yield {
              type: 'session.started',
              sessionId: String(line['session_id'] ?? 'fake'),
              ...(typeof line['cwd'] === 'string' ? { cwd: line['cwd'] } : {}),
              ...(typeof line['model'] === 'string' ? { model: line['model'] } : {}),
            };
            if (opts.commands && Array.isArray(line['slash_commands'])) {
              const commands = line['slash_commands']
                .filter((name): name is string => typeof name === 'string' && name !== '')
                .map((name) => ({ name, description: '' }));
              yield { type: 'commands', commands };
            }
            continue;
          }

          if (line['type'] === 'delta' && typeof line['text'] === 'string') {
            yield { type: 'text.delta', text: line['text'] };
            continue;
          }

          if (line['type'] === 'tool_use') {
            yield {
              type: 'tool.call',
              id: String(line['id'] ?? 'tool'),
              name: String(line['name'] ?? 'tool'),
              input: line['input'],
            };
            continue;
          }

          if (line['type'] === 'tool_result') {
            yield {
              type: 'tool.result',
              id: String(line['id'] ?? 'tool'),
              status: (line['status'] === 'failed' ? 'failed' : 'ok') as 'ok' | 'failed',
              result: line['result'],
            };
            continue;
          }

          if (line['type'] === 'result') {
            const usage = line['usage'] as Record<string, unknown> | undefined;
            if (usage) {
              yield {
                type: 'usage',
                ...(typeof usage['input_tokens'] === 'number' ? { inputTokens: usage['input_tokens'] } : {}),
                ...(typeof usage['output_tokens'] === 'number'
                  ? { outputTokens: usage['output_tokens'] }
                  : {}),
              };
            }
            sawTurnCompleted = true;
            yield {
              type: 'turn.completed',
              stopReason: typeof line['stop_reason'] === 'string' ? line['stop_reason'] : 'end_turn',
            };
          }
        }

        await Promise.all([...pendingReplies]);
        const code = await exitPromise;
        if (!sawTurnCompleted && !runOpts.signal?.aborted) {
          if (code !== 0) {
            yield { type: 'error', message: `fake-agent exited ${code}`, fatal: true };
            yield { type: 'turn.completed', stopReason: 'error' };
          } else {
            yield { type: 'turn.completed', stopReason: 'end_turn' };
          }
        }
      } finally {
        runOpts.signal?.removeEventListener('abort', onAbort);
        rl.close();
        if (child.exitCode === null) child.kill('SIGTERM');
      }
    },
  });
}

export async function createHarness(
  opts: FakeAdapterOpts & { interactive?: boolean; policy?: unknown[] } = {},
): Promise<Harness> {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-test-'));
  const ctx = createCtx({ quiet: true });
  const store = createStore(ctx, { dir });
  await store.load();

  const bus = createBus({ onItem: (item) => store.append(item) });
  const policy = createPolicy();
  if (opts.policy) policy.add(opts.policy);

  const registry = createRegistry();
  registry.register(fakeAdapter(opts), 'user');

  const router = createAttentionRouter({ ctx, store, bus, policy });
  const sessions = createSessions({
    ctx,
    store,
    bus,
    router,
    registry,
    policy,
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
