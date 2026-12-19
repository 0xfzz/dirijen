/**
 * The composition root.
 *
 * There is no server here. Core opens no listeners, and it registers NO adapter
 * of its own: every harness arrives through an `AgentAdapter` the caller passes in.
 */

import { createCtx, type SqlDriver } from '@dirijen/platform';
import type { AdapterCtx, AgentAdapter, Dirijen, DirijenOptions } from '@dirijen/protocol';
import { createAttentionRouter } from './attention.ts';
import { createBus } from './bus.ts';
import { createFacade } from './facade.ts';
import { createPolicy } from './policy.ts';
import { createRegistry } from './registry.ts';
import type { SessionLaunchOverride } from './sessions/session/handles.ts';
import { createSessions } from './sessions/sessions.ts';
import { createStore, defaultStateDir, type Store } from './store.ts';

/** Runtime-injectable options extending public `DirijenOptions` with internal ports. */
export interface DirijenRuntimeOptions extends DirijenOptions {
  /** Override the platform I/O context (e.g. fake process/filesystem host in tests). */
  ctx?: AdapterCtx;
  /** Override the persistence store directly. */
  store?: Store;
  /** Optional runtime SQL driver overriding the default SQLite opener. */
  sqlDriver?: SqlDriver;
  /**
   * Optional dynamic memory-only launch env/addDirs resolver per session.
   * Merged beneath per-session `create(init)` overrides so restarted hosts
   * or adopted sessions receive fresh credentials without touching `dirijen.db`.
   */
  launchOverrides?: (sessionId: string) => SessionLaunchOverride | undefined;
}

export async function createDirijen(opts: DirijenRuntimeOptions = {}): Promise<Dirijen> {
  const ctx = opts.ctx ?? createCtx();
  const stateDir = opts.stateDir ?? defaultStateDir(ctx);

  const store =
    opts.store ??
    createStore(ctx, {
      dir: stateDir,
      ...(opts.retain !== undefined ? { retain: opts.retain } : {}),
      ...(opts.sqlDriver !== undefined ? { sqlDriver: opts.sqlDriver } : {}),
      ...(opts.readOnly !== undefined ? { readOnly: opts.readOnly } : {}),
    });
  await store.load();

  // One ordered log, restored then kept in step. This is what makes the
  // transcript survive a restart (FR-9) and what a subscriber backfills from.
  const bus = createBus({
    now: () => ctx.clock.now(),
    onItem: (item) => store.append(item),
    ...(opts.historyLimit !== undefined ? { historyLimit: opts.historyLimit } : {}),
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
    ...(opts.env !== undefined ? { env: opts.env } : {}),
    defaultOnNoAnswer: opts.onNoAnswer ?? 'deny',
    ...(opts.interruptGraceMs !== undefined ? { interruptGraceMs: opts.interruptGraceMs } : {}),
    ...(opts.maxOpenHandles !== undefined ? { maxOpenHandles: opts.maxOpenHandles } : {}),
    ...(opts.idleHandleTtlMs !== undefined ? { idleHandleTtlMs: opts.idleHandleTtlMs } : {}),
    stateDir,
    ...(opts.recall !== undefined ? { recall: opts.recall } : {}),
    ...(opts.recallProviders !== undefined ? { recallProviders: opts.recallProviders } : {}),
    ...(opts.recallRankers !== undefined ? { recallRankers: opts.recallRankers } : {}),
    ...(opts.launchOverrides !== undefined ? { launchOverrides: opts.launchOverrides } : {}),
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

  // Nothing from a previous process is still true (ch. 9 §9.8). A read-only
  // observer must not rewrite that history — recovery publishes and writes.
  if (!opts.readOnly) await sessions.recover();

  return createFacade({ ctx, store, bus, router, registry, policy, sessions, env: opts.env });
}

/**
 * Open existing state as a concurrent observer: no state lock, the database
 * in WAL read-only mode, mutators no-op, and no startup recovery. Reads
 * (`sessions.list`/`get`/`messages`/`search`/`recall`/`snapshot`,
 * `events.history`/`lastSeq`) work against the owning runtime's
 * live state.
 */
export async function createDirijenReadOnly(opts: DirijenRuntimeOptions = {}): Promise<Dirijen> {
  return createDirijen({ ...opts, readOnly: true });
}
