/**
 * The composition root.
 *
 * There is no server here. Core opens no listeners, and it registers NO adapter
 * of its own: every harness arrives through an `AgentAdapter` the caller passes in.
 */
import type { AgentAdapter } from './contract/adapter.ts';
import type { Dirijen, DirijenOptions } from './contract/api.ts';
import { createAttentionRouter } from './core/attention.ts';
import { createBus } from './core/bus.ts';
import { type CoreCtx, createCtx } from './core/ctx.ts';
import { createPolicy } from './core/policy.ts';
import { createRegistry } from './core/registry.ts';
import { createSessions } from './core/sessions.ts';
import { createStore, defaultStateDir, type Store } from './core/store.ts';
import { createFacade } from './facade.ts';

/** Runtime-injectable options extending public `DirijenOptions` with internal ports. */
export interface DirijenRuntimeOptions extends DirijenOptions {
  /** Override the platform I/O context (e.g. fake process/filesystem host in tests). */
  ctx?: CoreCtx;
  /** Override the persistence store directly. */
  store?: Store;
}

export async function createDirijen(opts: DirijenRuntimeOptions = {}): Promise<Dirijen> {
  const ctx = opts.ctx ?? createCtx();
  const stateDir = opts.stateDir ?? defaultStateDir(ctx);

  const store =
    opts.store ?? createStore(ctx, { dir: stateDir, retain: opts.retain, sqlDriver: opts.sqlDriver });
  await store.load();

  // One ordered log, restored then kept in step. This is what makes the
  // transcript survive a restart (FR-9) and what a subscriber backfills from.
  const bus = createBus({
    now: () => ctx.clock.now(),
    onItem: (item) => store.append(item),
    historyLimit: opts.historyLimit,
  });
  const priorLog = await store.readLog();
  bus.seed(priorLog);

  const policy = createPolicy();

  // Core ships no harness. Wrappers arrive as constructed `AgentAdapter` values;
  // a later registration of the same id wins.
  const registry = createRegistry();
  for (const adapter of opts.adapters ?? []) {
    registry.register(adapter as AgentAdapter, 'user');
  }

  const router = createAttentionRouter({ ctx, store, bus, policy });

  const sessions = createSessions({
    ctx,
    store,
    bus,
    router,
    registry,
    policy,
    strict: opts.strict ?? true,
    interactive: opts.interactive ?? false,
    env: opts.env,
    defaultOnNoAnswer: opts.onNoAnswer ?? 'deny',
    interruptGraceMs: opts.interruptGraceMs,
  });

  // A settled request leaves the session's pending list, so a UI badge clears.
  // For turn-ending asks (no live turn in flight), also unblock the session.
  router.onSettled = (record) => {
    const session = store.getSession(record.request.sessionId);
    if (!session) return;
    session.pendingAttention = session.pendingAttention.filter((id) => id !== record.request.id);
    store.putSession(session);
    if (record.request.behaviour === 'turn-ending') {
      sessions.settleTurnEnding(session.id);
    }
  };

  // Nothing from a previous process is still true (ch. 9 §9.8).
  await sessions.recover();

  return createFacade({ ctx, store, bus, router, registry, policy, sessions, env: opts.env });
}
