/**
 * The composition root.
 *
 * This is the ONE file allowed to import everything: `core/`, `adapters/`,
 * `transport/`. Everything below it obeys the boundary rules in ch. 7 §8.8 —
 * `core/` never imports `adapters/`, and `adapters/` never imports `core/`.
 *
 * There is no server here. Core opens no listeners, and it registers NO adapter
 * of its own: every harness arrives through a wrapper the caller passes in.
 */
import { homedir } from 'node:os';
import { defineExecAdapter } from './adapters/exec.ts';
import type { AgentAdapter } from './contract/adapter.ts';
import type { Dirijen, DirijenOptions } from './contract/api.ts';
import { createAttentionRouter } from './core/attention.ts';
import { createBus } from './core/bus.ts';
import { createCtx } from './core/ctx.ts';
import { createPolicy } from './core/policy.ts';
import { createRegistry } from './core/registry.ts';
import { createSessions } from './core/sessions.ts';
import { createStatusEmitter } from './core/status-osc.ts';
import { createStore } from './core/store.ts';
import { createFacade } from './facade.ts';

const DEFAULT_STATE_DIR = (): string =>
  process.env.XDG_STATE_HOME ? `${process.env.XDG_STATE_HOME}/dirijen` : `${homedir()}/.local/state/dirijen`;

export async function createDirijen(opts: DirijenOptions = {}): Promise<Dirijen> {
  const ctx = createCtx();
  const stateDir = opts.stateDir ?? DEFAULT_STATE_DIR();

  const store = createStore(ctx, { dir: stateDir });
  await store.load();

  // One ordered log, restored then kept in step. This is what makes the
  // transcript survive a restart (FR-9) and what a subscriber backfills from.
  const bus = createBus({
    now: () => ctx.clock.now(),
    onItem: (item) => store.append(item),
  });
  const priorLog = await store.readLog();
  bus.seed(priorLog);

  const policy = createPolicy();
  if (opts.policyFile) {
    policy.loadJson(await ctx.fs.read(opts.policyFile), opts.policyFile);
  }

  // Core ships no harness. Wrappers arrive as constructed adapters or as exec
  // specs, which core builds with its own context; a later registration of the
  // same id wins.
  const registry = createRegistry();
  for (const adapter of opts.adapters ?? []) {
    registry.register(adapter as AgentAdapter, 'user');
  }
  for (const spec of opts.adapterSpecs ?? []) {
    registry.register(defineExecAdapter(spec, { ctx }), 'user');
  }

  const router = createAttentionRouter({ ctx, store, bus, policy });
  const status = createStatusEmitter(ctx, opts.statusOsc ?? false);

  const sessions = createSessions({
    ctx,
    store,
    bus,
    router,
    registry,
    policy,
    status,
    strict: opts.strict ?? true,
    interactive: opts.interactive ?? false,
    env: opts.env,
    defaultOnNoAnswer: opts.onNoAnswer ?? 'deny',
    interruptGraceMs: opts.interruptGraceMs,
  });

  // A settled request leaves the session's pending list, so a UI badge clears.
  router.onSettled = (record) => {
    const session = store.getSession(record.request.sessionId);
    if (!session) return;
    session.pendingAttention = session.pendingAttention.filter((id) => id !== record.request.id);
    store.putSession(session);
  };

  // Nothing from a previous process is still true (ch. 9 §9.8).
  await sessions.recover();

  return createFacade({ ctx, store, bus, router, registry, policy, sessions, env: opts.env });
}
