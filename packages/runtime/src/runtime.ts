/**
 * The composition root.
 *
 * There is no server here. Core opens no listeners, and it registers NO adapter
 * of its own: every harness arrives through an `AgentAdapter` the caller passes in.
 */

import { createCtx, createStateMediaStore, type MediaStorePort, type SqlDriver } from '@dirijen/platform';
import type {
  AdapterCtx,
  AgentAdapter,
  Dirijen,
  DirijenOptions,
  McpServerSpec,
  Session,
} from '@dirijen/protocol';
import { createAttentionRouter, removePendingAttention } from './attention.ts';
import { createBus } from './bus.ts';
import { createFacade } from './facade.ts';
import { createPolicy } from './policy.ts';
import type { Redactor } from './redact.ts';
import { createRegistry } from './registry.ts';
import type { SessionLaunchOverride } from './sessions/session/handles.ts';
import type { SessionSkillPreloadProvider } from './sessions/session/skill-preload.ts';
import { maxTurnSequence } from './sessions/session/turn-id.ts';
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
  /** Optional media store port overriding the default `<stateDir>/media` store. */
  mediaStore?: MediaStorePort;
  /** Optional dynamic memory-only launch env/addDirs resolver per session. */
  launchOverrides?: (sessionId: string) => SessionLaunchOverride | undefined;
  /** Memory-only host MCP specs attached to each session launch (capability-gated). */
  sessionMcpServers?: (session: Session, adapter: AgentAdapter) => readonly McpServerSpec[] | undefined;
  /** Memory-only builtin/dynamic skill preload surface for each session. */
  sessionSkillPreload?: SessionSkillPreloadProvider;
  onSessionClosed?: (sessionId: string) => void;
  /** Optional secret redactor for views, recall digests, previews, and search snippets. */
  redactor?: Redactor;
  /** Recall policy overrides (ranking/budgets/deterministic clock/instructions). */
  recallPolicy?: Partial<import('./recall/config.ts').RecallPolicy>;
  /** Media ingestion limits (inline binary thresholds / redaction depth). */
  mediaLimits?: Partial<import('./limits.ts').MediaLimits>;
  /** Search index/cap overrides. */
  searchLimits?: Partial<import('./limits.ts').SearchLimits>;
  /** View cache/truncation/pattern limits. */
  viewLimits?: Partial<import('./limits.ts').ViewLimits>;
  /** Transcript projection caps (projector cache size, iterator cleanup timeout). */
  transcriptLimits?: Partial<import('./limits.ts').TranscriptLimits>;
}

export async function createDirijen(opts: DirijenRuntimeOptions = {}): Promise<Dirijen> {
  const ctx = opts.ctx ?? createCtx();
  const stateDir = opts.stateDir ?? defaultStateDir(ctx);
  const mediaStore = opts.mediaStore ?? createStateMediaStore(stateDir);

  const store =
    opts.store ??
    createStore(ctx, {
      dir: stateDir,
      ...(opts.retain !== undefined ? { retain: opts.retain } : {}),
      ...(opts.sqlDriver !== undefined ? { sqlDriver: opts.sqlDriver } : {}),
      ...(opts.readOnly !== undefined ? { readOnly: opts.readOnly } : {}),
      ...(opts.recallPolicy !== undefined ? { recallPolicy: opts.recallPolicy } : {}),
      ...(opts.searchLimits !== undefined ? { searchLimits: opts.searchLimits } : {}),
    });
  const readOnly = store.readonly === true || opts.readOnly === true;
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
  // Turn ids are durable; derive the next sequence from the persisted tail so
  // a restart never re-emits a restored `turn_N` id.
  const restoredTurnSequence = maxTurnSequence(priorLog);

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
    mediaStore,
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
    ...(opts.launchOverrides !== undefined ? { launchOverrides: opts.launchOverrides } : {}),
    ...(opts.sessionMcpServers !== undefined ? { sessionMcpServers: opts.sessionMcpServers } : {}),
    ...(opts.sessionSkillPreload !== undefined ? { sessionSkillPreload: opts.sessionSkillPreload } : {}),
    ...(opts.onSessionClosed !== undefined ? { onSessionClosed: opts.onSessionClosed } : {}),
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
