/**
 * The composition root.
 *
 * There is no server here. Core opens no listeners, and it registers NO adapter
 * of its own: every harness arrives through an `AgentAdapter` the caller passes in.
 */

import {
  attachProcessLedger,
  createCtx,
  createStateMediaStore,
  type MediaStorePort,
  type SqlDriver,
} from '@dirijen/platform';
import type { AdapterCtx, AgentAdapter, Dirijen, DirijenOptions } from '@dirijen/protocol';
import { createAttentionRouter, removePendingAttention } from './attention.ts';
import { createBus } from './bus.ts';
import { createFacade } from './facade.ts';
import { createPolicy } from './policy.ts';
import type { Redactor } from './redact.ts';
import { createRegistry } from './registry.ts';
import { type HostSurface, hostSurfaceOptions } from './sessions/gate/host-surface.ts';
import { maxTurnSequence } from './sessions/session/turn-id.ts';
import { createSessions } from './sessions/sessions.ts';
import { hasNativeHistory, scheduleTranscriptCleanup } from './store/schedule-cleanup.ts';
import { createStore, defaultStateDir, type Store } from './store.ts';

/** Runtime-injectable options extending public `DirijenOptions` with internal ports. */
export interface DirijenRuntimeOptions extends DirijenOptions, HostSurface {
  /** Override the platform I/O context (e.g. fake process/filesystem host in tests). */
  ctx?: AdapterCtx;
  /** Override the persistence store directly. */
  store?: Store;
  /** Optional runtime SQL driver overriding the default SQLite opener. */
  sqlDriver?: SqlDriver;
  /** Optional media store port overriding the default `<stateDir>/media` store. */
  mediaStore?: MediaStorePort;
  /** Optional secret redactor for views, recall digests, previews, and search snippets. */
  redactor?: Redactor;
  /** Recall policy overrides (ranking/budgets/deterministic clock/instructions). */
  recallPolicy?: Partial<import('./recall/config.ts').RecallPolicy>;
  /** Media ingestion limits (inline binary thresholds / redaction depth). */
  mediaLimits?: Partial<import('./config/limits.ts').MediaLimits>;
  /** Search index/cap overrides. */
  searchLimits?: Partial<import('./config/limits.ts').SearchLimits>;
  /**
   * Once open, remove the message copies an older database holds (after a
   * backup, session by session). Long-lived hosts turn this on.
   */
  transcriptCleanup?: boolean;
  /** View cache/truncation/pattern limits. */
  viewLimits?: Partial<import('./config/limits.ts').ViewLimits>;
  /** Transcript projection caps (projector cache size, iterator cleanup timeout). */
  transcriptLimits?: Partial<import('./config/limits.ts').TranscriptLimits>;
}

export async function createDirijen(opts: DirijenRuntimeOptions = {}): Promise<Dirijen> {
  const ctx = opts.ctx ?? createCtx();
  const stateDir = opts.stateDir ?? defaultStateDir(ctx);
  const mediaStore = opts.mediaStore ?? createStateMediaStore(stateDir);

  // Core ships no harness. Wrappers arrive as constructed `AgentAdapter` values;
  // a later registration of the same id wins. Built before the store, which
  // asks whether a harness can return a session's text.
  const registry = createRegistry();
  for (const adapter of opts.adapters ?? []) {
    registry.register(adapter as AgentAdapter, 'user');
  }

  const store =
    opts.store ??
    createStore(ctx, {
      dir: stateDir,
      ...(opts.retain !== undefined ? { retain: opts.retain } : {}),
      ...(opts.sqlDriver !== undefined ? { sqlDriver: opts.sqlDriver } : {}),
      ...(opts.readOnly !== undefined ? { readOnly: opts.readOnly } : {}),
      ...(opts.recallPolicy !== undefined ? { recallPolicy: opts.recallPolicy } : {}),
      ...(opts.searchLimits !== undefined ? { searchLimits: opts.searchLimits } : {}),
      keepsText: (session) => !hasNativeHistory(registry, session),
    });
  const readOnly = store.readonly === true || opts.readOnly === true;
  await store.load();
  // Holding the state lock: harness trees left by a dead host are ours to reap.
  const processes = readOnly ? undefined : attachProcessLedger(`${stateDir}/processes`);
  if (processes?.reaped) ctx.log.warn({ msg: 'reaped orphaned harness processes', count: processes.reaped });

  // One ordered log, restored then kept in step. This is what makes the
  // transcript survive a restart (FR-9) and what a subscriber backfills from.
  const bus = createBus({
    now: () => ctx.clock.now(),
    onItem: (item) => store.append(item),
    ...(opts.historyLimit !== undefined ? { historyLimit: opts.historyLimit } : {}),
  });
  const priorLog = await store.readLog();
  bus.seed(priorLog, store.compactedThrough?.() ?? 0);
  // Turn ids are durable; derive the next sequence from the persisted tail so
  // a restart never re-emits a restored `turn_N` id.
  const restoredTurnSequence = maxTurnSequence(priorLog);

  const policy = createPolicy();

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
    mediaStore,
    ...(store.promptJournal !== undefined ? { promptJournal: store.promptJournal } : {}),
    ...(restoredTurnSequence > 0 ? { restoredTurnSequence } : {}),
    ...(opts.recall !== undefined ? { recall: opts.recall } : {}),
    ...(opts.recallPolicy !== undefined ? { recallPolicy: opts.recallPolicy } : {}),
    ...(opts.recallProviders !== undefined ? { recallProviders: opts.recallProviders } : {}),
    ...(opts.recallRankers !== undefined ? { recallRankers: opts.recallRankers } : {}),
    ...(opts.redactor !== undefined ? { redactor: opts.redactor } : {}),
    ...(opts.mediaLimits !== undefined ? { mediaLimits: opts.mediaLimits } : {}),
    ...(opts.searchLimits !== undefined ? { searchLimits: opts.searchLimits } : {}),
    ...(opts.viewLimits !== undefined ? { viewLimits: opts.viewLimits } : {}),
    ...(opts.transcriptLimits !== undefined ? { transcriptLimits: opts.transcriptLimits } : {}),
    ...hostSurfaceOptions(opts),
  });

  // A settled request leaves the session's pending list, so a UI badge clears.
  // For turn-ending asks (no live turn in flight), also unblock the session.
  // A read-only observer has no live turns/requests and must not wire writes.
  if (!readOnly) {
    router.onSettled = (record) => {
      const session = store.getSession(record.request.sessionId);
      if (!session) return;
      removePendingAttention(session, record.request.id);
      store.putSession(session);
      if (record.request.behaviour === 'turn-ending') {
        sessions.settleTurnEnding(session.id);
      }
    };
  }

  // Nothing from a previous process is still true (ch. 9 §9.8). A read-only
  // observer must not rewrite that history — recovery publishes and writes.
  if (!readOnly) await sessions.recover();

  const stopCleanup =
    !readOnly && opts.transcriptCleanup === true
      ? scheduleTranscriptCleanup(ctx, store, registry, {
          stateDir,
          ...(opts.env !== undefined ? { env: opts.env } : {}),
        })
      : undefined;

  return createFacade({
    ctx,
    store,
    bus,
    router,
    registry,
    policy,
    sessions,
    env: opts.env,
    readOnly,
    onClose: () => {
      stopCleanup?.();
      processes?.detach();
    },
  });
}

/**
 * Open existing state as a concurrent observer: no state lock, the database
 * in WAL read-only mode, no startup recovery, and a capability-guarded facade
 * that never invokes adapters or publishes events. Reads
 * (`sessions.list`/`get`/`messages`/`search`/`recall`/`snapshot`,
 * `events.history`/`lastSeq`, `attention.list`, `policy.explain`) work against
 * the owning runtime's live state.
 *
 * Mutators no-op where a truthful result exists (settings, runs, cleanup,
 * registry writes, policy adds, `attention.answer` returning `not_supported`)
 * and operations that must return newly created state (`sessions.create`,
 * `prompt`, `fork`, `importNative`, `resumeLatest`) reject with `INVALID_STATE`.
 */
export async function createDirijenReadOnly(opts: DirijenRuntimeOptions = {}): Promise<Dirijen> {
  return createDirijen({ ...opts, readOnly: true });
}
