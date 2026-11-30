/**
 * Interface B — the public core API (ch. 7 §7.2).
 *
 * A is how harnesses get *in*. B is how everything else gets *out*: `web`, your
 * scripts, and (v2) the orchestrator all use the same B. `web` is not special —
 * it is the first consumer, and the one that proves B is complete.
 *
 * **There is no `server` key.** Core opens no listeners. If you want HTTP, use
 * `@dirijen/web` or write ~200 lines over this.
 */

import type { AdapterInfo, Attachment, McpServerSpec, PermissionMode } from './adapter.ts';
import type { Acceptance, AttentionKind, AttentionOutcome, AttentionRequest } from './attention.ts';
import type { Command } from './commands.ts';
import type { ConfigOption, DirijenEvent, EventFilter } from './events.ts';
import type { Message, MessageOpts } from './message.ts';
import type { HarnessState } from './state.ts';

export type { Message, MessageOpts } from './message.ts';

export interface Workspace {
  id: string;
  name: string;
  /** The grouping / isolation boundary (ch. 7 §7.6). */
  cwd: string;
  createdAt: number;
}

export interface Session {
  id: string;
  adapterId: string;
  workspaceId: string;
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
  resumeArgv: string[] | null;
  /**
   * Set when this session was adopted from a conversation the harness already had.
   * Only such a session has a past the core log does not hold, so only it pages
   * `nativeHistory`; for any other the harness's record IS core's own turns.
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
  /**
   * The command catalogue the harness last advertised — a REPLACEMENT list, not
   * a delta. `[]` means the harness has none, or has not said yet.
   */
  commands: Command[];
  /** The selected model; absent = the harness's own default. Persists across turns. */
  model?: string;
  /** The model the harness last REPORTED using, which may differ (aliases, defaults). */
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
   * Who chose `title`. A title the caller gave is never overwritten by one the
   * harness suggests later; only a title we never had is filled in.
   */
  titleSource?: 'user' | 'harness';
  createdAt: number;
  updatedAt: number;
  /** Highest event seq applied to this session. */
  lastSeq: number;
  /** Ids of attention requests still awaiting an answer. */
  pendingAttention: string[];
  /** `done` is "finished and not yet observed" (ch. 9 §9.4). */
  seen: boolean;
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
  /** Archived sessions are kept, but hidden from a default listing. */
  archived?: boolean;
  /** The configuration options the harness advertised (a replacement list). */
  configOptions?: ConfigOption[];
  /** Follow-up prompts the harness proposed, most recent list (a replacement list). */
  suggestions?: string[];
}

export interface CreateSession {
  adapterId: string;
  cwd: string;
  workspaceId?: string;
  model?: string;
  permissionMode?: string;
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
}

/** Everything `fork()` may override; the rest is inherited from the parent. */
export type ForkOptions = Omit<CreateSession, 'adapterId' | 'cwd' | 'workspaceId' | 'parentSessionId'>;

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
  /** The harness-validated object, when an output schema was supplied. */
  structured?: unknown;
}

export interface SessionFilter {
  adapterId?: string;
  workspaceId?: string;
  state?: HarnessState | HarnessState[];
  parentSessionId?: string | null;
  /** Blocked first, then working, then the rest (ch. 9 §9.9). */
  needingAttention?: boolean;
  /** `true` = only archived; `false` = only live. Omit for both. */
  archived?: boolean;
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
  // passed below: a constructed adapter, or an exec spec core builds itself.
  /** Wrapped harnesses, already constructed (`defineAdapter`, or a wrapper's own builder). */
  adapters?: import('./adapter.ts').AgentAdapter[];
  /**
   * Exec adapter specs (NDJSON over stdio), built with core's own context.
   *
   * A spec needs a context to spawn and probe, which a caller does not have — so
   * the runtime supplies its own. A wrapper for any other protocol builds its
   * adapter itself and passes it in `adapters`.
   */
  adapterSpecs?: import('./adapter-spec.ts').AdapterSpec[];
  /** Where session state and the event log persist. */
  stateDir?: string;
  /** A policy file applied to every session (ch. 9 §9.6). */
  policyFile?: string;
  /** Emit OSC 7501 status lines on stdout (ch. 9 §9.9). */
  statusOsc?: boolean;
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
  /**
   * How long an interrupted long-lived session gets to unwind before its harness
   * is closed. Default 5000 ms.
   */
  interruptGraceMs?: number;
  env?: Record<string, string>;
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
    register(adapter: import('./adapter.ts').AgentAdapter): Promise<void>;
    /**
     * Models this adapter offers: from its declared list command, else from what
     * its handshake reported during an earlier turn. Cached; `refresh` re-lists.
     * `[]` means "unknown", not "none".
     */
    models(id: string, opts?: { refresh?: boolean }): Promise<import('./adapter.ts').Model[]>;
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
  };
  workspaces: {
    create(init: { cwd: string; name?: string }): Promise<Workspace>;
    list(): Promise<Workspace[]>;
    get(id: string): Promise<Workspace>;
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
    steer(id: string, text: string): Promise<void>;
    resume(id: string): Promise<Session>;
    close(id: string): Promise<void>;
    /** The transcript — a projection of the event stream (FR-9). */
    messages(id: string, opts?: MessageOpts): Promise<Message[]>;
    export(id: string, format: 'json' | 'markdown'): Promise<string | Message[]>;
    /** Mark a finished session as observed; `done` -> `idle` (ch. 9 §9.4). */
    seen(id: string): Promise<Session>;
    /**
     * Summarise the session's context to free window space. Gated by
     * `capabilities.compact`. Not a turn: it runs between turns, and its progress
     * arrives as `compaction` events.
     */
    compact(id: string): Promise<void>;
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
      init: Pick<CreateSession, 'cwd' | 'title' | 'model' | 'permissionMode' | 'mcpServers' | 'onNoAnswer'>,
    ): Promise<Session>;
    /**
     * The harness's own transcript for this session, a page at a time, newest first.
     * Gated by `session.history`; a session with no harness id yet has none.
     */
    nativeHistory(
      id: string,
      opts?: { cursor?: string; limit?: number },
    ): Promise<import('./adapter.ts').NativeHistoryPage>;
    /** Give the session a name. The caller's name is never overwritten by the harness's. */
    rename(id: string, title: string): Promise<Session>;
    /** Archive (or, with `false`, unarchive) a session. Its history is kept. */
    archive(id: string, archived?: boolean): Promise<Session>;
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
    /**
     * Remove a session: its harness process ends and its record is removed. The
     * event log is not rewritten, so the history stays in the log.
     */
    delete(id: string): Promise<void>;
  };
  attention: {
    list(filter?: AttentionFilter): Promise<AttentionRequest[]>;
    answer(id: string, requestId: string, generation: number, outcome: AttentionOutcome): Promise<Acceptance>;
  };
  policy: {
    load(file: string): Promise<void>;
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
  };
  close(): Promise<void>;
}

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

export interface RunOnce extends Pick<DirijenOptions, 'adapters' | 'adapterSpecs' | 'stateDir'> {
  /** Must be one of the wrappers passed in `adapters` / `adapterSpecs`. */
  adapterId: string;
  cwd: string;
  prompt: string;
  model?: string;
  permissionMode?: string;
  addDirs?: string[];
  signal?: AbortSignal;
  onNoAnswer?: 'deny' | 'cancel' | 'defer' | 'allow_once';
  /** Auto-answer attention with a policy file (ch. 9 §9.6). */
  policyFile?: string;
  timeoutMs?: number;
}

export interface RunResult {
  sessionId: string;
  nativeId: string | null;
  text: string;
  stopReason: string;
  state: HarnessState;
  messages: Message[];
  events: DirijenEvent[];
}
