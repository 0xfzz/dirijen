/**
 * Interface A — the adapter port (ch. 7 §7.1).
 *
 * The ONLY way a harness gets in. `@dirijen/protocol` defines this port and
 * depends on nothing concrete; neither it nor `@dirijen/runtime` ever imports
 * adapter packages. That is the mechanical form of herdr's rule: *"no
 * vendor-specific logic in the engine."*
 *
 * A `PR` that branches on `adapter.id` inside `@dirijen/protocol` or
 * `@dirijen/runtime` is rejected in review.
 */
import type {
  Acceptance,
  AttentionCapabilities,
  AttentionOutcome,
  AttentionRequest,
  OnNoAnswer,
} from './attention.ts';
import type { Command } from './commands.ts';
import type { AgentEvent, QuotaWindow } from './events.ts';
import type {
  IntegrationInspectOptions,
  IntegrationInstallOptions,
  IntegrationStatus,
} from './integrations.ts';
import type { McpServerStatus } from './mcp.ts';
import type { Message } from './message.ts';
import type { ToolActivity, ToolCallBlockLike } from './tool.ts';
import type { ContractVersion } from './version.ts';

/**
 * What a harness can do, as DATA, so a consumer can build a UI without probing.
 *
 * Two kinds of flag, and the difference is load-bearing (it is what stops this
 * object becoming a wish list):
 *
 *   - **Gating** — core READS it and refuses work the adapter cannot do, with a
 *     typed error, before a process is spawned. A gating flag of `false` is a
 *     promise that the corresponding call fails cleanly.
 *   - **Descriptive** — reported to a UI only; nothing in core branches on it.
 *     These describe the transport (tier), not an action, so there is nothing to
 *     refuse.
 *
 * Keep gating flags honest: a declared capability is either read by core to gate
 * work, or explicitly documented as descriptive above.
 */
export interface Capabilities {
  /** Descriptive: emits incremental deltas rather than whole messages. */
  streaming: boolean;
  /** Gating: `resume()` is legal, and a session carries a `nativeId`. */
  resume: boolean;
  /** Gating: `RunOptions.mcpServers` can be delivered to the harness. */
  mcp: boolean;
  /** Gating: `RunOptions.attachments` can carry images to the harness. */
  images: boolean;
  /**
   * Can the caller choose the model? `false` makes a requested model a typed
   * `MODEL_UNSUPPORTED` refusal instead of being silently ignored. Omitted
   * means "the adapter handles `RunOptions.model` itself".
   */
  selectModel?: boolean;
  /**
   * Gating: advertises slash commands, so `sessions.commands()` and a command
   * palette are meaningful. Describes whether a catalogue can EVER arrive; the
   * concrete list lives on the session, because it may change mid-session.
   */
  commands?: boolean;
  /**
   * Gating: `sessions.fork()` is legal — a new session branched from an existing
   * one's native id (`capabilities.resume` is implied).
   */
  fork?: boolean;
  /** Gating: `sessions.setMode()` is legal — the harness accepts an autonomy
   * mode change beyond the one passed at launch (ch. 9 §9.6). */
  modes?: boolean;
  /**
   * Gating-adjacent: `interrupt()` sends the harness's own cancel request and
   * lets it unwind, instead of killing the process tree. Not refusing anything — it changes HOW an interrupt is delivered.
   */
  cancel?: boolean;
  /** Gating: `PromptOpts.outputSchema` can be enforced by the harness itself. */
  structuredOutput?: boolean;
  /**
   * Gating: a reasoning/effort (thinking) level can be requested — per turn
   * (`PromptOpts.effort`, `RunOptions.effort`) and as a session selection
   * (`sessions.setEffort()`). `false` makes either a typed refusal instead of
   * a silently ignored value.
   */
  effort?: boolean;
  /** Gating: `adapters.login()` exists — the harness can authenticate itself. */
  login?: boolean;
  /** Gating: `sessions.compact()` is legal — the handle can summarise its context. */
  compact?: boolean;
  /** Gating: `sessions.rollback()` is legal — the handle can drop turns from the conversation. */
  rollback?: boolean;
  /** Gating: `sessions.setConfig()` is legal — the handle can change its configuration options. */
  config?: boolean;
  /** Gating: `sessions.shell()` is legal — the session can run a user shell command. */
  shell?: boolean;
  /** Gating: `sessions.stopTask()` is legal — background tasks can be stopped. */
  tasks?: boolean;
}

export type AuthMode = 'api-key' | 'oauth-personal' | 'cloud' | 'none';

/**
 * The compliance footer — MANDATORY on every adapter (ch. 6 §6.7, ch. 8 §8.3.5).
 *
 * `prohibited` means the harness forbids driving its consumer OAuth with a
 * machine-generated prompt. Core records this and does not enforce it: the
 * caller decides how its prompts are generated.
 */
export interface AuthProfile {
  allowed: AuthMode[];
  orchestratorConsumerOAuth: 'allowed' | 'discouraged' | 'prohibited';
  requiresUnmodifiedBinary: boolean;
}

export type AuthState =
  | {
      state: 'authenticated';
      mode: AuthMode;
      /** Sanitized display label (e.g. 'user@example.com', 'org-name'). Never a token or secret. */
      account?: string;
      /** Active provider or credential source (e.g. 'cloud', 'env:API_KEY'). */
      provider?: string;
    }
  | { state: 'unauthenticated'; reason: string }
  | { state: 'unknown' };

/**
 * A probe *value*, not an exception (ch. 7 §8.6). "Not installed" is a normal
 * answer.
 */
export type ProbeResult =
  | { installed: false; reason: string }
  | { installed: true; binary: string; version: string; auth: AuthState };

export interface Model {
  id: string;
  name?: string;
  default?: boolean;
  /** Maximum context window in tokens, when the harness declares it. */
  contextWindow?: number;
}

/**
 * How much autonomy the harness is granted at launch (ch. 9 §9.6).
 *
 * Two binding modes. `preAuthorize` is preferred: the harness's own mechanism
 * enforces it and we never intercept.
 */
export interface PermissionMode {
  id: string;
  name?: string;
  detail?: string;
}

/**
 * How core hands attention to an adapter (ch. 9 §9.3, §9.6, §9.7).
 *
 * The hard rule: **if the adapter cannot ask, core MUST resolve attention at
 * launch via a declared policy. It MUST NOT emit a request it cannot deliver,
 * and MUST NOT hang.**
 */
export interface AttentionBinding {
  /** `attention.structured` — can this adapter deliver a request *now*? */
  canAsk: boolean;
  /**
   * Is anyone able to answer — a human in a UI, or a policy file?
   *
   * `false` is the CI / one-shot case: with nobody to ask we apply `onNoAnswer`
   * immediately rather than waiting forever, which is what makes the "never
   * hang" guarantee (ch. 9 §9.3) testable instead of aspirational.
   */
  interactive: boolean;
  /** The intercept channel, when `canAsk`. */
  onRequest?: (request: AttentionRequestDraft) => Promise<AttentionOutcome>;
  /** Native allow/deny lists, when `policyBinding`. */
  preAuthorize?: { allow: string[]; deny: string[] };
  /** What to do with no answer. Never hang. */
  onNoAnswer: OnNoAnswer;
  timeoutMs?: number;
}

/** An adapter builds a request; core assigns id/generation/sessionId. A draft `id` is never public. */
export type AttentionRequestDraft = Omit<
  AttentionRequest,
  'id' | 'sessionId' | 'generation' | 'createdAt'
> & { id?: string };

/** A file the caller wants the harness to see (ch. 2 §2.4). */
export interface Attachment {
  /**
   * A local path, a `file:` URL, or a `data:` URL.
   *
   * Deliberately not a buffer: every harness takes a path or a URI, and passing
   * bytes through core would mean we own encoding, size limits and media-type
   * sniffing for four different CLIs.
   */
  uri: string;
  name?: string;
  /** `image/png`, `application/pdf`, … Omitted means "the harness decides". */
  mediaType?: string;
}

/**
 * An MCP server the harness should connect to.
 *
 * The protocol's own shape: each wrapper maps it onto whatever its harness takes
 * (a config file, a launch flag, a field in its session setup).
 */
export interface McpServerSpec {
  name: string;
  transport: 'stdio' | 'http' | 'sse';
  /** `stdio` only. */
  command?: string;
  args?: string[];
  env?: Array<{ name: string; value: string }>;
  /** `http` / `sse` only. */
  url?: string;
}

export interface RunOptions {
  sessionId: string;
  cwd: string;
  prompt: string;
  model?: string;
  permissionMode?: string;
  addDirs?: string[];
  /** A native session id to continue (ch. 8 §8.3.3). */
  resume?: string;
  /**
   * A native session id to BRANCH from: a new session seeded with that history.
   * Mutually exclusive with `resume` — resuming continues a conversation, forking
   * copies it, and a harness that got both would have to guess which you meant.
   */
  fork?: string;
  /** Delivered as the harness's own MCP config. Gated by `capabilities.mcp`. */
  mcpServers?: McpServerSpec[];
  /** Files/images for this turn. Gated by `capabilities.images`. */
  attachments?: Attachment[];
  /** A JSON Schema the final message must satisfy. Gated by `capabilities.structuredOutput`. */
  outputSchema?: unknown;
  /** A reasoning/effort level, in the harness's own vocabulary. Gated by `capabilities.effort`. */
  effort?: string;
  signal?: AbortSignal;
  env?: Record<string, string>;
  attention: AttentionBinding;
}

/**
 * One thinking/effort level an adapter declares statically, in the harness's
 * own vocabulary (e.g. `low`, `medium`, `high`). The session-level learned
 * list (`Session.availableEfforts`, from the thought config option a harness
 * advertises) wins over this declaration when both exist, because which
 * levels a model offers can change with the model.
 */
export interface EffortLevel {
  id: string;
  name?: string;
}

/**
 * The launch facts a long-lived session is opened with: everything a harness
 * process needs before the first turn. Per-turn things (the prompt, attention,
 * attachments, a schema) arrive with each `send`; the effort level rides
 * along because a session's SELECTED level is a launch fact (it is applied
 * during setup, like the model), while a per-turn override still arrives
 * with each `send` and wins for that turn.
 */
export type SessionLaunch = Omit<
  RunOptions,
  'prompt' | 'attention' | 'attachments' | 'outputSchema' | 'signal'
>;

/**
 * One live harness session, kept across turns. Long-lived protocols are the
 * baseline: a wrapper over a stdio session, a server thread or a streaming-input
 * channel each maps onto this shape.
 *
 * `send` runs ONE turn and yields its events, ending with `turn.completed`. The
 * session itself persists: the next `send` continues the same conversation in the
 * same process. Core opens it lazily, on the first turn, and reuses it.
 *
 * Only `send` and `close` are required. Every other method is optional, and core
 * refuses a request whose method the handle lacks with a typed error, rather than
 * pretending it worked:
 *   - `steer`        inject text into the running turn (not an answer)
 *   - `interrupt`    the harness's own cancel request; `send` should then end
 *                    with `turn.completed` stopReason `cancelled`
 *   - `setModel` / `setMode` / `setEffort`  change for FUTURE turns without restarting
 *   - `compact`      summarise the context; yields `compaction` events
 *   - `rollback`     drop the conversation back to before a turn; the native
 *                    turn id is passed because a harness addresses its own turns
 */
export interface AgentSession {
  /** The harness's own id, once it reports one (before its first event, it may be null). */
  readonly nativeId: string | null;
  send(turn: RunOptions): AsyncIterable<AgentEvent>;
  steer?(text: string): Promise<void>;
  interrupt?(): Promise<void>;
  /**
   * Change the model for FUTURE turns. May return live events the harness
   * reported on the switch — refreshed `config` options (effort levels are a
   * per-model fact) and a `usage` carrying the new model's context window —
   * so core can fold and publish them now instead of waiting for a turn.
   */
  setModel?(model: string): Promise<AgentEvent[] | undefined>;
  setMode?(mode: string): Promise<void>;
  /**
   * Optional guard for mode switches that require restarting the live process
   * (e.g. modes backed by a CLI launch flag). Return `false` so core closes
   * and reopens the handle with the new mode instead of calling `setMode`.
   */
  canSetMode?(mode: string): boolean;
  /** Change the thinking/effort level for FUTURE turns, in the harness's vocabulary. */
  setEffort?(effort: string): Promise<void>;
  compact?(): AsyncIterable<AgentEvent>;
  rollback?(target: { turnId: string; nativeTurnId?: string }): Promise<void>;
  /** Change one configuration option, by its id, for future turns. */
  setConfig?(id: string, value: string | boolean): Promise<void>;
  /** Run a user shell command in the session; yields its events, like `compact`. */
  shell?(command: string): AsyncIterable<AgentEvent>;
  /** Stop a background task by id. */
  stopTask?(taskId: string): Promise<void>;
  /** Live query of MCP servers attached to this open session handle. */
  mcpServers?(): Promise<McpServerStatus[]>;
  /**
   * Optional pre-turn handshake facts (initial commands, modes, config options,
   * active model, MCP status) available right after `openSession()` resolves.
   */
  bootstrap?(): Promise<AgentEvent[]>;
  close(): Promise<void>;
}

/** A session the harness already has on disk, listed for import (ch. 8 §8.3.3). */
export interface NativeSessionInfo {
  nativeId: string;
  title?: string;
  cwd?: string;
  /** Epoch milliseconds, when the harness says when it was last used. */
  updatedAt?: number;
}

/** What a client asks for when it pages a harness's own record of a conversation. */
export interface NativeHistoryRequest {
  nativeId: string;
  cwd?: string;
  /** Opaque. Absent = the newest page; otherwise exactly a `nextCursor` this method returned. */
  cursor?: string;
  /** A hint, not a promise: an adapter may return fewer, or round to a whole turn. */
  limit?: number;
  env?: Record<string, string>;
  /** Private state directory for extracted recall artifacts (never the user's repo). */
  artifactDir?: string;
}

/**
 * One page of a conversation read from the harness's own storage.
 *
 * Pages walk BACKWARD from the newest, because a client opening a long thread wants
 * the end of it first and the rest only if the reader scrolls up. `messages` within a
 * page are chronological, so a client prepends each page to what it already shows.
 */
export interface NativeHistoryPage {
  messages: Message[];
  /** Pass back as `cursor` for the next-older page. Absent = this was the oldest. */
  nextCursor?: string;
}

/**
 * How a harness's usage reports add up. Harnesses report usage differently, so
 * spend accounting needs these facts per adapter. An adapter that omits this
 * field is treated as unverified: its spend still counts, and budgets report
 * partial enforcement.
 */
export interface UsageProfile {
  /** `false`: nobody has checked what this harness reports. */
  readonly verified: boolean;
  /** `true`: its token reports are known to leave some spend out. */
  readonly missesTokens: boolean;
  /** `false`: this harness reports no cost, so a cost budget cannot see its spend. */
  readonly reportsCost: boolean;
  /** `per-turn`: cost reports add up. `session-total`: each one is the session's running total. */
  readonly costReport: 'per-turn' | 'session-total';
  /** `true`: `inputTokens` already contains cached and cache-write tokens. */
  readonly cacheInInput: boolean;
  /** `true`: `reasoningTokens` are not part of `outputTokens`. */
  readonly reasoningSeparate: boolean;
}

export interface AgentAdapter {
  /** Unknown major => refuse with a clear error, never guess (ch. 8 §8.11). */
  contract: ContractVersion;
  /** The binary's name, lowercased — not the product's marketing name (ch. 7 §8.14). */
  id: string;
  name: string;
  homepage?: string;
  capabilities: Capabilities;
  auth: AuthProfile;
  attention: AttentionCapabilities;
  /** How this harness's token and cost reports add up, for spend budgets. */
  usageProfile?: UsageProfile;
  /** Which tier this adapter is, for diagnostics. */
  tier: 'T0' | 'T1' | 'T2';
  /** Optional neutral one-line summary of the wrapper/harness, for a manage UI. */
  description?: string;
  /** Where a decision landed, if the harness persists one. */
  onNoAnswer?: OnNoAnswer;

  probe(env?: Record<string, string>): Promise<ProbeResult>;

  /** The baseline. Required. Async generator, not callbacks (ch. 7 §8.2). */
  run(opts: RunOptions): AsyncIterable<AgentEvent>;

  /**
   * One long-lived session, opened once and reused across turns. Optional: an
   * adapter with only `run` gets one process per turn, which is correct, just
   * slower and unable to steer or queue. Core derives `longLived` from this
   * method's presence, so a flag cannot claim it without the method.
   */
  openSession?(opts: SessionLaunch): Promise<AgentSession>;

  /**
   * Sessions the harness already has for `cwd`, so a client can offer to import
   * one. Optional; core refuses an import from an adapter without it.
   */
  listNativeSessions?(opts: { cwd?: string; env?: Record<string, string> }): Promise<NativeSessionInfo[]>;

  /**
   * The harness's own record of a conversation, a page at a time, newest first.
   * Optional: without it a resumed session continues, but starts with an empty thread.
   */
  readNativeHistory?(opts: NativeHistoryRequest): Promise<NativeHistoryPage>;

  /** Idempotent, generation-guarded (ch. 9 §9.5). Only if `structured`. */
  answer?(
    sessionId: string,
    requestId: string,
    generation: number,
    outcome: AttentionOutcome,
  ): Promise<Acceptance>;

  /** NOT an answer (ch. 9 §9.1). */
  steer?(sessionId: string, text: string): Promise<void>;
  /*
   * There is deliberately NO `interrupt()` here.
   *
   * Cancelling is a property of the CHANNEL, not of the adapter: a wrapper drives
   * its harness through a transport that owns the child and its `AbortSignal`. So
   * `sessions.interrupt()` aborts `run()`, and the wrapper's transport decides how
   * to be polite about it — a protocol with a cancel request sends it and waits
   * for the harness to unwind before stopping the tree.
   *
   * The old `interrupt?()` port method was declared and implemented by nobody,
   * which is worse than absent: it looked like a capability.
   */
  /**
   * Ask the harness to authenticate itself (an interactive `login`).
   *
   * Only meaningful when `capabilities.login`. Returns the harness's own report;
   * the caller re-probes to learn the new state, because "login printed OK" is
   * not the same fact as "credentials now exist".
   */
  login?(opts?: { env?: Record<string, string>; signal?: AbortSignal }): Promise<{
    ok: boolean;
    detail: string;
  }>;
  /**
   * List the models this harness offers. Optional: an adapter that cannot list
   * still works, it just cannot validate a model id before a turn runs.
   */
  models?(env?: Record<string, string>): Promise<Model[]>;
  /**
   * The account's quota windows (percent used per billing window, with reset
   * times), asked of the harness directly — NO turn is run to get them.
   *
   * Optional, like `models()`: a harness with no way to report quota outside a
   * turn omits it, and a client must show an honest "not reported" rather than
   * a guess. Windows a turn reports still arrive as `quota` events; this is
   * the before-the-first-send reading of the same facts.
   */
  quota?(env?: Record<string, string>): Promise<QuotaWindow[]>;
  permissionModes?(): PermissionMode[];
  /**
   * The thinking/effort levels this adapter statically declares, in its own
   * vocabulary. Optional: most harnesses' levels are per-model facts learned
   * at session setup (the thought config option), which override this list.
   * `[]` means "none declared", so a UI falls back to the learned list.
   */
  effortLevels?(): EffortLevel[];
  /** Configured MCP servers discoverable for `cwd` (pre-turn or config-backed harnesses). */
  listMcpServers?(opts: { cwd?: string; env?: Record<string, string> }): Promise<McpServerStatus[]>;
  /**
   * Slash commands and skills discoverable offline for `cwd` (pre-turn or config-backed harnesses).
   */
  listCommands?(opts: { cwd?: string; env?: Record<string, string> }): Promise<Command[]>;
  /**
   * Inspect whether host-supplied skills or MCP servers are installed in this
   * harness's discoverable user/project locations.
   */
  inspectIntegrations?(opts: IntegrationInspectOptions): Promise<IntegrationStatus[]>;
  /**
   * Optional pure hook allowing a wrapper to re-normalize a persisted `tool_call`
   * block during projection so historical sessions benefit from current wrapper
   * classification and declarative `ToolContent` without mutating stored logs.
   */
  normalizeToolBlock?(block: ToolCallBlockLike): ToolActivity | undefined;
  /**
   * Persist one host integration into this harness's user-level configuration.
   */
  installIntegration?(opts: IntegrationInstallOptions): Promise<IntegrationStatus>;
}

/**
 * Where an adapter came from.
 *
 * `builtin` is a wrapper that shipped with the host, `cli`/`workspace`/`user` are
 * local BYO harnesses, `npm` is an installed package, and `plugin` is a
 * `harness:provider` contribution. The value is informational: core never
 * branches on it, a host's discovery ranking does.
 */
export type AdapterSource = 'builtin' | 'cli' | 'workspace' | 'user' | 'npm' | 'plugin';

/** The public view of an adapter — `adapters.list()` (ch. 7 §7.2). */
export interface AdapterInfo {
  id: string;
  name: string;
  /** Optional neutral one-line summary of the wrapper/harness. */
  description?: string;
  tier: 'T0' | 'T1' | 'T2';
  homepage?: string;
  capabilities: Capabilities;
  auth: AuthProfile;
  attention: AttentionCapabilities;
  /** How this harness's token and cost reports add up, when declared by the adapter. */
  usageProfile?: UsageProfile;
  /** What the adapter declares for an unanswered request; required when it cannot ask. */
  onNoAnswer?: OnNoAnswer;
  probe: ProbeResult | null;
  /** Every adapter is installed by the caller; core ships none. */
  source: AdapterSource;
  /** What model control this adapter offers. */
  models: { selectable: boolean; listable: boolean };
  /** Whether this adapter can report quota windows without running a turn. */
  quota: { reportable: boolean };
  /**
   * Session shape, derived by core from what the adapter implements (not declared):
   * `longLived` = one process across turns (steer, queue and live switches work);
   * `importable` = its existing sessions can be listed and imported.
   */
  session: {
    longLived: boolean;
    importable: boolean /** its past transcript can be paged */;
    history: boolean;
  };
  /**
   * The autonomy modes this adapter actually offers (ch. 9 §9.6), as the canonical
   * ids `CreateSession.permissionMode` accepts.
   *
   * `[]` means the adapter declares none, which reads as "unknown": a caller may
   * still pass a value, and core will not pretend to have validated it. A UI should
   * fall back to free text rather than guess a vocabulary.
   */
  permissions: { modes: PermissionMode[] };
  /**
   * The thinking/effort levels this adapter statically declares. `[]` means
   * none declared: levels are then learned per session (and per model) from
   * what the harness advertises, landing on `Session.availableEfforts`.
   */
  effort: { levels: EffortLevel[] };
}
