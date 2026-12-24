/**
 * Interface B — the public Dirijen consumer API (ch. 7 §7.2).
 *
 * A is how harnesses get *in*. B is how everything else gets *out*: `web`, your
 * scripts, and (v2) the orchestrator all use the same B. `web` is not special —
 * it is the first consumer, and the one that proves B is complete.
 *
 * **There is no `server` key.** `@dirijen/runtime` opens no listeners. If you
 * want HTTP, use `@dirijen/web` or write ~200 lines over this.
 */

import type { AdapterInfo, Attachment, EffortLevel, McpServerSpec, PermissionMode } from './adapter.ts';
import type { Acceptance, AttentionKind, AttentionOutcome, AttentionRequest } from './attention.ts';
import type { Command } from './commands.ts';
import type { ConfigOption, DirijenEvent, EventFilter, QuotaWindow, Usage } from './events.ts';
import type {
  IntegrationInspectOptions,
  IntegrationInstallOptions,
  IntegrationStatus,
} from './integrations.ts';
import type { McpServerStatus } from './mcp.ts';
import type { Message, MessageOpts } from './message.ts';
import type {
  PointerResolution,
  PromptContextReference,
  PromptRecallOption,
  RecallConfig,
  RecallPreview,
  RecallProvider,
  RecallRanker,
  RecallScope,
  RecallStats,
  SessionView,
  SessionViewKind,
  SessionViewOptions,
  ViewPointer,
} from './recall.ts';
import type { HarnessState } from './state.ts';

export type { Message, MessageOpts } from './message.ts';

/**
 * Branded (nominal) ids for new code. Existing contract fields stay plain
 * `string` — migrating every field would be a breaking contract change across
 * all adapters — but these aliases let new APIs make id swaps a type error.
 * Construct them with the `as*` helpers in `@dirijen/protocol`.
 */
declare const sessionIdBrand: unique symbol;
declare const turnIdBrand: unique symbol;
declare const adapterIdBrand: unique symbol;
declare const requestIdBrand: unique symbol;
declare const taskIdBrand: unique symbol;
declare const agentIdBrand: unique symbol;

export type SessionId = string & { readonly [sessionIdBrand]: 'SessionId' };
export type TurnId = string & { readonly [turnIdBrand]: 'TurnId' };
export type AdapterId = string & { readonly [adapterIdBrand]: 'AdapterId' };
export type RequestId = string & { readonly [requestIdBrand]: 'RequestId' };
export type TaskId = string & { readonly [taskIdBrand]: 'TaskId' };
export type AgentId = string & { readonly [agentIdBrand]: 'AgentId' };

export interface Session {
  id: string;
  adapterId: string;
  /**
   * Lineage, recorded now, meaningful in v2 (ch. 7 §7.6). No orchestration
   * logic ships in v1 — these exist so adding it is policy, not a migration.
   */
  parentSessionId: string | null;
  cwd: string;
  title?: string;
  state: HarnessState;
  /** The harness's own id, for resume (ch. 8 §8.3.3). */
  nativeId: string | null;
  /**
   * Set when this session was adopted from a conversation the harness already had.
   * An adopted session's past is not in the core log, so a client opens on
   * `nativeHistory` first. Any session with a `nativeId` can also fall back to it
   * when the bounded core log no longer holds its earliest turns.
   */
  adopted?: true;
  /**
   * The native id this session was BRANCHED from, until the branch is taken.
   *
   * Cleared once the first turn reports its own id: after that this session
   * continues under `nativeId` like any other.
   */
  forkFrom: string | null;
  /** MCP servers this session connects to, when the adapter supports them. */
  mcpServers?: McpServerSpec[];
  /** Last observed MCP server statuses for this session (runtime, session, or config). */
  mcpStatus?: McpServerStatus[];
  /**
   * The command catalogue the harness last advertised — a REPLACEMENT list, not
   * a delta. `[]` means the harness has none, or has not said yet.
   */
  commands: Command[];
  /** The selected model; absent = the harness's own default. Persists across turns. */
  model?: string;
  /**
   * The model the harness last REPORTED using, which may differ (aliases, defaults).
   * A turn's report stays until the selection changes; `setModel` clears it
   * because the report then describes the previous setting.
   */
  activeModel?: string;
  permissionMode?: string;
  /**
   * The autonomy modes the HARNESS offers, learned from its handshake.
   *
   * Empty until a turn has run. `setMode` validates against these, so a typo is
   * refused here instead of being rejected by the harness on the next turn.
   */
  availableModes: PermissionMode[];
  /** The harness's current mode id, as it reported it. */
  modeCurrent?: string;
  /**
   * The thinking/effort level selected for this session's FUTURE turns, in
   * the harness's own vocabulary; absent = the harness's own default.
   * Persists across turns like `model`. A level the CURRENT model does not
   * offer is simply not sent (see `availableEfforts`) — it resumes if the
   * user switches back to a model that offers it.
   */
  effort?: string;
  /**
   * The effort level the harness last REPORTED using (the thought config
   * option's current value), which may differ from the selection above.
   * `setEffort` clears it, because the report then describes the previous
   * setting.
   */
  activeEffort?: string;
  /**
   * The thinking/effort levels the HARNESS currently offers, learned from
   * the thought config option it advertises (a replacement list, like
   * `availableModes`). Empty until a session setup reports one — or when
   * the current model offers no adjustable levels at all, in which case a
   * client shows no effort control rather than a disabled one.
   */
  availableEfforts: EffortLevel[];
  /**
   * The newest usage the harness reported, merged from every `usage`,
   * `turn.completed.usage` and completed compaction.
   *
   * `contextWindow` is model-derived: changing `session.model` clears it until
   * the harness reports the new model's window.
   *
   * This is LIVE session state, not a transcript artifact: it is updated as the
   * stream arrives and survives compaction and a pruned event log. Clients that
   * show a context meter read this field; the transcript's usage blocks are the
   * history of the same numbers, never the source of the current reading.
   */
  usage?: Usage;
  /**
   * The newest billing/quota reading per window, merged from every
   * `quota` event by composite window identity (`limitType` + `windowSeconds`).
   *
   * Like `usage`, this is live session state, not a transcript artifact: a
   * client showing a limits display reads this field (plus the live
   * `quota` events to keep it fresh), and it survives compaction and a
   * pruned event log.
   */
  quota?: QuotaWindow[];
  createdAt: number;
  updatedAt: number;
  /** Highest event seq applied to this session. */
  lastSeq: number;
  /** Ids of attention requests still awaiting an answer. */
  pendingAttention: string[];
  /** Incremented on every (re)start; stale answers are rejected (§9.5). */
  generation: number;
  /** Set when the turn ended badly, or a launch was refused. */
  error?: string;
  /** True when the harness could not ask and we pre-authorised (ch. 9 §9.3). */
  preAuthorized: boolean;
  /** Per-session override of the no-answer policy (ch. 9 §9.7). */
  onNoAnswer: 'deny' | 'cancel' | 'defer' | 'allow_once';
  /** What the adapter granted up front, when it cannot ask. */
  preAuthorize: { allow: string[]; deny: string[] } | null;
  /** The configuration options the harness advertised (a replacement list). */
  configOptions?: ConfigOption[];
  /** Follow-up prompts the harness proposed, most recent list (a replacement list). */
  suggestions?: string[];
}

/**
 * What a compaction did.
 *
 * `unknown` is not a failure: it means the harness finished without reporting
 * either end (a wrapper whose `compact()` yields no terminal frame). Saying
 * "unknown" is honest; claiming success would not be.
 */
export interface CompactionOutcome {
  status: 'completed' | 'failed' | 'unknown';
  /** Tokens in the window before the summary replaced them, when reported. */
  tokensBefore?: number;
  /** Tokens left in the window afterwards, when reported. */
  tokensAfter?: number;
  /** Why it failed: the error the harness reported in the same operation. */
  message?: string;
}

export interface CreateSession {
  adapterId: string;
  cwd: string;
  model?: string;
  permissionMode?: string;
  /**
   * The thinking/effort level to run this session under, in the harness's
   * own vocabulary. Gated by `capabilities.effort` and validated against
   * the adapter's statically declared levels when it declares any.
   */
  effort?: string;
  addDirs?: string[];
  title?: string;
  /** A coordinator can set this today (ch. 7 §7.6). */
  parentSessionId?: string;
  /** MCP servers this session should connect to. Gated by `capabilities.mcp`. */
  mcpServers?: McpServerSpec[];
  env?: Record<string, string>;
  /**
   * Resolve attention at launch when the adapter cannot ask (ch. 9 §9.3).
   * Required for a non-structured adapter — silence is not an answer.
   */
  onNoAnswer?: 'deny' | 'cancel' | 'defer' | 'allow_once';
}

export interface PromptOpts {
  signal?: AbortSignal;
  /**
   * Wait for the turn to settle before resolving. Default `true`.
   *
   * `false` returns the `Turn` handle as soon as the turn is RUNNING, which is what
   * a UI wants: a turn can wait minutes on a human, and an HTTP request must not.
   * Progress arrives on `events`.
   *
   * Either way the prompt is validated first, so a bad model or an empty prompt is
   * still a clean rejection of this call — only the *turn's* own outcome moves to
   * the event stream.
   */
  await?: boolean;
  model?: string;
  /** Is a human/policy able to answer attention right now? Default: runtime. */
  interactive?: boolean;
  /** Override the no-answer policy for this turn (ch. 9 §9.7). */
  timeoutMs?: number;
  /** Files/images for this turn. Gated by `capabilities.images`. */
  attachments?: Attachment[];
  /** A JSON Schema the final message must satisfy. Gated by `capabilities.structuredOutput`. */
  outputSchema?: unknown;
  /** A reasoning/effort level, in the harness's own vocabulary. Gated by `capabilities.effort`. */
  effort?: string;
  /**
   * What to do when a turn is already running on this session. Default `reject`.
   *
   *   - `reject` — refuse with INVALID_STATE (the caller must interrupt or wait)
   *   - `queue`  — wait behind the running turn, then run. Resolves with that
   *                turn's own outcome, so `await` is implied. A `prompt.queued`
   *                event reports the position.
   *   - `steer`  — send the text INTO the running turn (a steer, not a new turn).
   *                Resolves with the running turn; the text lands in the transcript
   *                as a `steer.sent` user block. Needs a live session that can steer.
   */
  onBusy?: 'reject' | 'queue' | 'steer';
  /**
   * Opaque client-generated correlation id for ONE prompt submission. Echoed
   * verbatim on the resulting `prompt.submitted` / `prompt.queued` /
   * `steer.sent` event so the submitting client can reconcile its optimistic
   * local echo by id — server-side text transforms (synthetic attachment
   * text, reference digests, plugin rewrites) make text equality unreliable.
   * Purely correlational: the runtime never interprets it beyond echoing.
   */
  clientRequestId?: string;
  /** Per-turn recall tuning; recall runs only for explicit `context` references. */
  recall?: PromptRecallOption;
  /** Explicit server-resolved session references (e.g. `@session:` mentions). */
  context?: PromptContextReference[];
  /** Outbound-only structured file, snippet, or diff context prepended to the agent prompt. */
  referencedContext?: string;
}

/** Everything `fork()` may override; the rest is inherited from the parent. */
export type ForkOptions = Omit<CreateSession, 'adapterId' | 'cwd' | 'parentSessionId'>;

export interface Prompt {
  text: string;
}

export interface Turn {
  id: string;
  sessionId: string;
  prompt: string;
  startedAt: number;
  completedAt: number | null;
  stopReason: string | null;
  /** Concatenated assistant text for this turn. */
  text: string;
  /** The model this turn ran on (reported, else requested), when known. */
  model?: string;
  /** The thinking/effort level this turn ran at, when one was in effect. */
  effort?: string;
  /** The harness-validated object, when an output schema was supplied. */
  structured?: unknown;
}

export interface SessionFilter {
  adapterId?: string;
  state?: HarnessState | HarnessState[];
  parentSessionId?: string | null;
  /** Only blocked sessions or sessions with pending attention. */
  needingAttention?: boolean;
}

export interface SessionSearchQuery {
  q: string;
  adapterId?: string;
  cwd?: string;
  limit?: number;
  /** Default keyword/FTS; regex runs safe VCC-style grep over compiled IR. */
  mode?: 'keyword' | 'regex';
  pattern?: string;
  scope?: RecallScope;
  excludeSessionId?: string;
  minScore?: number;
  now?: number;
}

export interface SessionSnippet {
  seq: number;
  role: string;
  excerpt: string;
  pointer?: ViewPointer;
  blockType?: string;
  line?: number;
}

export interface SessionSearchHit {
  sessionId: string;
  adapterId: string;
  title: string | null;
  cwd: string;
  updatedAt: number;
  nativeId: string | null;
  score: number;
  snippets: SessionSnippet[];
}

export interface SessionDigestOpts {
  query?: string;
  aroundSeq?: number;
  maxChars?: number;
  lastTurns?: number;
  view?: SessionViewKind;
  grep?: string;
  maxTokens?: number;
  lines?: { start: number; end: number };
}

export interface SessionDigest {
  sessionId: string;
  title?: string;
  adapterId: string;
  cwd: string;
  updatedAt: number;
  markdown: string;
  chars: number;
  truncated: boolean;
  view?: SessionViewKind;
  pointers?: ViewPointer[];
  projectionHeadSeq?: number;
  tokens?: number;
  redactionCount?: number;
}

export interface AttentionFilter {
  sessionId?: string;
  kind?: AttentionKind;
  /** Only un-answered requests. Default true. */
  pending?: boolean;
}

export interface PolicyIntent {
  sessionId?: string;
  agent?: string;
  kind?: AttentionKind;
  tool?: string;
  command?: string;
  path?: string;
}

export interface Decision {
  action: 'allow_once' | 'allow_always' | 'reject_once' | 'reject_always' | 'abort' | 'defer';
  /** Which rule matched, or why nothing did. "Why was this allowed?" */
  rule: { source: 'policy' | 'default' | 'adapter'; index?: number; match?: string } | null;
  reason: string;
}

export interface DirijenOptions {
  // Core ships no harness. Every harness arrives through a wrapper package,
  // constructed as an `AgentAdapter`.
  /** Wrapped harnesses, already constructed (`defineAdapter`, or a wrapper builder like `@dirijen/exec` / `@dirijen/acp`). */
  adapters?: import('./adapter.ts').AgentAdapter[];
  /** Where session state and the event log persist. */
  stateDir?: string;
  /**
   * Is a human (or a policy) around to answer attention?
   *
   * Default `false`: a library used from a script must not silently block on a
   * question nobody will read. `@dirijen/web` — and anything driving a UI — sets
   * it `true`, and `prompt()` can override per turn.
   */
  interactive?: boolean;
  /** Dev: illegal lifecycle transitions throw instead of logging. Default true. */
  strict?: boolean;
  /** Default no-answer policy when a session does not set one (ch. 9 §9.7). */
  onNoAnswer?: 'deny' | 'cancel' | 'defer' | 'allow_once';
  /** Cross-session recall configuration (explicit mentions only). */
  recall?: RecallConfig;
  /** Optional plugin recall candidate providers (run alongside local search). */
  recallProviders?: RecallProvider[];
  /** Optional plugin rankers applied to automatic-recall candidates. */
  recallRankers?: RecallRanker[];
  /**
   * How long an interrupted long-lived session gets to unwind before its harness
   * is closed. Default 5000 ms.
   */
  interruptGraceMs?: number;
  env?: Record<string, string>;
  /**
   * Newest event-log items kept in SQLite and in memory. Default 20 000.
   * Raising it lets long sessions keep their earliest turns reachable, at the
   * cost of memory and disk; lowering it bounds both. The bound is a tail slice,
   * not a cursor walk, so events older than it are gone from core's view.
   */
  retain?: number;
  /**
   * How many items the in-memory bus retains for backfill/reconnect. Default
   * 20 000. Must be >= the number of items a reconnecting client may need to
   * replay after a gap.
   */
  historyLimit?: number;
  /**
   * Maximum simultaneously open long-lived harness handles. Idle handles past
   * this bound are closed least-recently-used first, so dozens of idle wrapped
   * processes cannot exhaust host memory. Handles with a running turn or
   * outstanding attention are never evicted. Default 32.
   */
  maxOpenHandles?: number;
  /**
   * How long an open long-lived harness handle may idle before it is closed
   * when the next handle opens, in ms. Default 600000 (10 minutes).
   */
  idleHandleTtlMs?: number;
  /**
   * Open existing state read-only: the database is opened in WAL read-only
   * mode with no state lock taken, mutators become no-ops, and startup
   * recovery is skipped. For concurrent observers (a second process reading
   * while the owning runtime runs) and cheap one-shot reads.
   */
  readOnly?: boolean;
}

/**
 * The core runtime. Sessions are owned by the runtime, not the caller: creating
 * one does not tie it to the calling process, which is what lets `web` — and
 * later an orchestrator — drive sessions created elsewhere (ch. 7 §7.2).
 */
export interface Dirijen {
  adapters: {
    list(): Promise<AdapterInfo[]>;
    get(id: string): Promise<AdapterInfo>;
    /**
     * Re-probe an adapter and reset cached runtime state (detach idle
     * long-lived processes and invalidate cached model lists).
     */
    refresh(id: string): Promise<AdapterInfo>;
    /**
     * Add an adapter, or hot-replace one with the same `id`.
     *
     * Idle long-lived handles for the id are closed first, so the next turn opens
     * with the new configuration (`binary`, `argv`, `env`). A turn already running
     * keeps the handle it started with unless `replaceActive: false` is passed, in
     * which case the call refuses instead. The model catalogue is invalidated and
     * `adapter.registered` is published on the runtime stream.
     */
    register(
      adapter: import('./adapter.ts').AgentAdapter,
      opts?: { source?: import('./adapter.ts').AdapterSource; replaceActive?: boolean },
    ): Promise<void>;
    /**
     * Remove an adapter. Refuses while it has `starting`/`working`/`blocked`
     * sessions unless `force`, which interrupts and closes them.
     *
     * Historical sessions stay readable — the transcript is projected from the
     * event log, not from the harness — but a new turn returns `ADAPTER_NOT_FOUND`.
     */
    unregister(id: string, opts?: { force?: boolean }): Promise<boolean>;
    /**
     * Models this adapter offers: from its declared list command, else from what
     * its handshake reported during an earlier turn. Cached; `refresh` re-lists.
     * `[]` means "unknown", not "none".
     */
    models(id: string, opts?: { refresh?: boolean }): Promise<import('./adapter.ts').Model[]>;
    /**
     * Quota windows this adapter can report WITHOUT running a turn (its own
     * `quota()` port). `[]` means "cannot / did not report", never a guess.
     */
    quota(id: string): Promise<QuotaWindow[]>;
    /**
     * Run the harness's own login flow. Gated by `capabilities.login`; the caller
     * re-probes afterwards, because an exit code is not a credential.
     */
    login(id: string, opts?: { env?: Record<string, string>; signal?: AbortSignal }): Promise<LoginResult>;
    /**
     * Sessions the harness already has for `cwd`. Gated by an adapter that can list
     * them (`session.importable`); anything else is a typed refusal.
     */
    listNative(id: string, opts?: { cwd?: string }): Promise<import('./adapter.ts').NativeSessionInfo[]>;
    /**
     * Offline-discoverable slash commands and skills for `cwd` before a session exists.
     */
    commands(id: string, opts?: { cwd?: string }): Promise<Command[]>;
    /**
     * Config-discovered MCP servers for `cwd` before a session exists.
     */
    mcpServers(id: string, opts?: { cwd?: string }): Promise<McpServerStatus[]>;
    /**
     * Inspect whether host-supplied skills/MCP servers are installed for this
     * harness. Adapters without the hook report `supported: false`.
     */
    inspectIntegrations(id: string, opts: IntegrationInspectOptions): Promise<IntegrationStatus[]>;
    /**
     * Persist one host integration into the harness's user-level configuration.
     * Refuses when the adapter does not support integrations.
     */
    installIntegration(id: string, opts: IntegrationInstallOptions): Promise<IntegrationStatus>;
  };
  sessions: {
    create(init: CreateSession): Promise<Session>;
    get(id: string): Promise<Session>;
    list(filter?: SessionFilter): Promise<Session[]>;
    prompt(id: string, prompt: Prompt | string, opts?: PromptOpts): Promise<Turn>;
    /**
     * Select the model for this session's FUTURE turns (`null` = harness
     * default). Validated against the adapter's model list when one is known.
     * A turn already running keeps its model.
     */
    setModel(id: string, model: string | null): Promise<Session>;
    /**
     * Change the session's autonomy mode for FUTURE turns (`null` = the harness
     * default). Gated by `capabilities.modes`.
     *
     * A turn already running keeps the mode it started with: every harness we
     * drive is one process per turn, so a switch can only apply to the next one.
     */
    setMode(id: string, permissionMode: string | null): Promise<Session>;
    /**
     * Select the thinking/effort level for this session's FUTURE turns
     * (`null` = harness default). Gated by `capabilities.effort` and
     * validated against the levels the harness currently offers when they
     * are known (per-model levels are learned at session setup).
     *
     * A turn already running keeps its level; for a long-lived session the
     * change is applied live, and for a process-per-turn harness it rides
     * the next turn's launch.
     */
    setEffort(id: string, effort: string | null): Promise<Session>;
    /** The command catalogue this session's harness advertised. `[]` means none. */
    commands(id: string): Promise<Command[]>;
    /**
     * Branch a session: a NEW session seeded with `id`'s conversation.
     *
     * The original is untouched — that is what separates a fork from a resume, and
     * why a fork is a new session rather than a flag on a prompt. Gated by
     * `capabilities.fork`.
     */
    fork(id: string, init?: ForkOptions): Promise<Session>;
    /**
     * Resume the most recently updated session matching `filter`, without needing
     * its id — the `--continue` every one of these CLIs has.
     */
    resumeLatest(filter?: SessionFilter): Promise<Session>;
    interrupt(id: string): Promise<void>;
    /**
     * Send a follow-up into the running turn. `opts` accepts the same explicit
     * `context` / `recall` options as `prompt` (explicit session references only),
     * and `opts.clientRequestId` is echoed on the `steer.sent` event.
     */
    steer(
      id: string,
      text: string,
      opts?: Pick<PromptOpts, 'clientRequestId' | 'context' | 'referencedContext' | 'recall'>,
    ): Promise<void>;
    resume(id: string): Promise<Session>;
    close(id: string): Promise<void>;
    /** The transcript — a projection of the event stream (FR-9). */
    messages(id: string, opts?: MessageOpts): Promise<Message[]>;
    /**
     * Summarise the session's context to free window space. Gated by
     * `capabilities.compact`. Not a turn: it runs between turns, and its progress
     * arrives as `compaction` events.
     *
     * Resolves with what the harness REPORTED, so a caller can say "compacted
     * 64k -> 18k" or "failed: nothing to compact" instead of guessing from the
     * absence of an error. A compaction that ran and failed is data, not a
     * rejection: the operation happened, and the reason belongs on screen.
     */
    compact(id: string): Promise<CompactionOutcome>;
    /**
     * Drop the conversation back to just BEFORE `turnId`: that turn and every later
     * one leave the transcript (the log keeps them). Gated by `capabilities.rollback`.
     */
    rollback(id: string, turnId: string): Promise<void>;
    /**
     * Adopt a session the harness already has (from `adapters.listNative`) as a new
     * session here, so the next prompt resumes it.
     */
    importNative(
      adapterId: string,
      nativeId: string,
      init: Pick<
        CreateSession,
        'cwd' | 'title' | 'model' | 'permissionMode' | 'effort' | 'mcpServers' | 'onNoAnswer'
      >,
    ): Promise<Session>;
    /**
     * The harness's own transcript for this session, a page at a time, newest first.
     * Gated by `session.history`; a session with no harness id yet has none. Any
     * session with a `nativeId` may use it to backfill turns the bounded core log
     * has pruned.
     */
    nativeHistory(
      id: string,
      opts?: { cursor?: string; limit?: number },
    ): Promise<import('./adapter.ts').NativeHistoryPage>;
    /**
     * Set one configuration option, by its id, from `configOptions`. Validated
     * against the option's choices. Gated by `capabilities.config`; needs an idle
     * session (a change during a turn lands on the next one).
     */
    setConfig(id: string, optionId: string, value: string | boolean): Promise<Session>;
    /**
     * Run a user shell command in the session, as a turn-less operation. Its output
     * arrives as tool events. Gated by `capabilities.shell`; needs an idle session.
     */
    shell(id: string, command: string): Promise<void>;
    /** Stop one background task. Gated by `capabilities.tasks`. */
    stopTask(id: string, taskId: string): Promise<void>;
    /** MCP servers discovered or live-reported for this session (`{ refresh: true }` re-queries). */
    mcpServers(id: string, opts?: { refresh?: boolean }): Promise<McpServerStatus[]>;
    /**
     * Hydrate pre-turn session metadata (offline commands, MCP servers, model
     * context window, and optional long-lived handle handshake).
     */
    prepare(id: string, opts?: { warmup?: boolean }): Promise<Session>;
    /**
     * Remove a session: its harness process ends and its record is removed. The
     * event log is not rewritten, so the history stays in the log.
     */
    delete(id: string): Promise<void>;
    /** Search past sessions by keyword or safe regex (ranked, with pointers/snippets). */
    search(query: SessionSearchQuery): Promise<SessionSearchHit[]>;
    /** A compact, budget-bounded digest of one session's transcript. */
    recall(id: string, opts?: SessionDigestOpts): Promise<SessionDigest>;
    /** Compile one session into a VCC-style view with stable full-view pointers. */
    view(id: string, opts?: SessionViewOptions): Promise<SessionView>;
    /** Resolve a full-view line pointer, marking stale versions instead of guessing. */
    resolvePointer(
      pointer: ViewPointer,
      opts?: { maxTokens?: number; contextLines?: number },
    ): Promise<PointerResolution>;
    /** Preview recall candidates for a draft query without injecting. */
    recallPreview(
      id: string,
      opts?: SessionViewOptions & {
        maxSessions?: number;
        maxTokens?: number;
        scope?: RecallScope;
      },
    ): Promise<RecallPreview>;
    /** Local recall index diagnostics (row counts, source coverage). */
    recallStats(): Promise<RecallStats>;
    /** Rebuild the derived recall/FTS index from the event log. */
    rebuildRecallIndex(): Promise<RecallStats>;
    /** Projected messages plus the newest retained sequence, in one read. */
    snapshot(
      id: string,
      opts?: MessageOpts,
    ): Promise<{ messages: Message[]; headSeq: number; truncated?: true }>;
  };
  attention: {
    list(filter?: AttentionFilter): Promise<AttentionRequest[]>;
    answer(id: string, requestId: string, generation: number, outcome: AttentionOutcome): Promise<Acceptance>;
  };
  policy: {
    add(rules: unknown[]): void;
    explain(intent: PolicyIntent): Promise<Decision>;
  };
  events: {
    subscribe(filter?: EventFilter): AsyncIterable<import('./events.ts').StreamItem>;
    /**
     * Replay the persisted log — the same items, the same filter and the same order
     * as `subscribe`, so `history({ since })` then a live `subscribe({ since })` is
     * one continuous stream with no gap and no duplicate.
     *
     * Runtime items are included: `session.state` and `prompt.submitted` are in the
     * log too, so a reconnect rebuilds the *session*, not just the conversation
     * (FR-9).
     */
    history(filter?: EventFilter): Promise<import('./events.ts').StreamItem[]>;
    /** `history()`, flattened to the agent events a `RunResult` wants. */
    agentHistory(filter?: EventFilter): Promise<DirijenEvent[]>;
    /** The newest retained sequence (for one session, when given). */
    lastSeq(sessionId?: string): Promise<number>;
  };
  close(): Promise<void>;
}

/** A read-only observer (`createDirijenReadOnly`): same surface, no writes. */
export type DirijenReadOnly = Dirijen;

/**
 * `adapters.login()` — run the harness's own login flow.
 *
 * Only meaningful when the adapter declares `capabilities.login`. The caller
 * re-probes afterwards: "the login command exited 0" is not the same fact as
 * "credentials now exist".
 */
export interface LoginResult {
  ok: boolean;
  detail: string;
}
