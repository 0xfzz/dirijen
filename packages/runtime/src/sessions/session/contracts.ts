/**
 * Public Sessions facade contract.
 */
import type {
  Command,
  CompactionOutcome,
  CreateSession,
  DirijenEvent,
  ForkOptions,
  IntegrationInspectOptions,
  IntegrationInstallOptions,
  IntegrationStatus,
  McpServerStatus,
  Message,
  MessageOpts,
  Model,
  NativeHistoryPage,
  NativeSessionInfo,
  PointerResolution,
  Prompt,
  PromptOpts,
  RecallPreview,
  RecallScope,
  RecallStats,
  Session,
  SessionDigest,
  SessionDigestOpts,
  SessionFilter,
  SessionSearchHit,
  SessionSearchQuery,
  SessionView,
  SessionViewOptions,
  Turn,
  ViewPointer,
} from '@dirijen/protocol';

export interface Sessions {
  create(init: CreateSession): Session;
  get(id: string): Session;
  list(filter?: SessionFilter): Session[];
  prompt(id: string, prompt: Prompt | string, opts?: PromptOpts): Promise<Turn>;
  setModel(id: string, model: string | null): Promise<Session>;
  /** Change the autonomy mode for FUTURE turns. Gated by `capabilities.modes`. */
  setMode(id: string, permissionMode: string | null): Promise<Session>;
  /** Change the thinking/effort level for FUTURE turns. Gated by `capabilities.effort`. */
  setEffort(id: string, effort: string | null): Promise<Session>;
  /** The command catalogue this session's harness advertised. */
  commands(id: string): Command[];
  /** Branch a session into a new one. Gated by `capabilities.fork`. */
  fork(id: string, init?: ForkOptions): Session;
  /** Resume the most recently updated session matching `filter`. */
  resumeLatest(filter?: SessionFilter): Promise<Session>;
  /** Cached model list for an adapter; see `adapters.models()`. */
  models(adapterId: string, opts?: { refresh?: boolean }): Promise<Model[]>;
  interrupt(id: string): Promise<void>;
  steer(
    id: string,
    text: string,
    opts?: Pick<PromptOpts, 'clientRequestId' | 'context' | 'referencedContext' | 'recall'>,
  ): Promise<void>;
  resume(id: string): Promise<Session>;
  close(id: string): Promise<void>;
  messages(id: string, opts?: MessageOpts): Message[];
  /** Keyword or safe-regex search over every session. */
  search(query: SessionSearchQuery): Promise<SessionSearchHit[]>;
  /** A compact digest of one session, selected per `opts`. */
  recall(id: string, opts?: SessionDigestOpts): Promise<SessionDigest>;
  /** Compile a VCC-style view with stable full-view pointers. */
  view(id: string, opts?: SessionViewOptions): Promise<SessionView>;
  /** Resolve a full-view pointer (stale projection versions are marked). */
  resolvePointer(
    pointer: ViewPointer,
    opts?: { maxTokens?: number; contextLines?: number },
  ): Promise<PointerResolution>;
  /** Preview auto-recall candidates for a draft query without injecting. */
  recallPreview(
    id: string,
    opts?: SessionViewOptions & {
      maxSessions?: number;
      maxTokens?: number;
      scope?: RecallScope;
    },
  ): Promise<RecallPreview>;
  /** Local recall index diagnostics. */
  recallStats(): RecallStats;
  /** Rebuild the derived recall/search index. */
  rebuildRecallIndex(): RecallStats;
  /** Messages and the newest retained sequence for one session, in one read. */
  snapshot(id: string, opts?: MessageOpts): { messages: Message[]; headSeq: number; truncated?: true };
  /** Summarise the session's context. Gated by `capabilities.compact`. */
  compact(id: string): Promise<CompactionOutcome>;
  setConfig(id: string, optionId: string, value: string | boolean): Promise<Session>;
  shell(id: string, command: string): Promise<void>;
  stopTask(id: string, taskId: string): Promise<void>;
  /** MCP servers discovered or live-reported for this session (`{ refresh: true }` re-queries). */
  mcpServers(id: string, opts?: { refresh?: boolean }): Promise<McpServerStatus[]>;
  /** Hydrate pre-turn session metadata (offline commands, MCP servers, context window, optional handle warmup). */
  prepare(id: string, opts?: { warmup?: boolean }): Promise<Session>;
  /** Offline-discoverable slash commands and skills for an adapter + cwd. */
  adapterCommands(adapterId: string, opts?: { cwd?: string }): Promise<Command[]>;
  /** Config-discovered MCP servers for an adapter + cwd. */
  adapterMcpServers(adapterId: string, opts?: { cwd?: string }): Promise<McpServerStatus[]>;
  /** Inspect host-supplied skills/MCP servers for an adapter. */
  inspectIntegrations(adapterId: string, opts: IntegrationInspectOptions): Promise<IntegrationStatus[]>;
  /** Persist one host integration for an adapter. */
  installIntegration(adapterId: string, opts: IntegrationInstallOptions): Promise<IntegrationStatus>;
  delete(id: string): Promise<void>;
  /** Drop the conversation back to just before `turnId`. Gated by `capabilities.rollback`. */
  rollback(id: string, turnId: string): Promise<void>;
  /** Adopt a session the harness already has as a new session here. */
  importNative(
    adapterId: string,
    nativeId: string,
    init: Pick<
      CreateSession,
      'cwd' | 'title' | 'model' | 'permissionMode' | 'effort' | 'mcpServers' | 'onNoAnswer'
    >,
  ): Session;
  /** Sessions the harness already has. Gated by `session.importable`. */
  listNative(adapterId: string, opts?: { cwd?: string }): Promise<NativeSessionInfo[]>;
  /** The harness's own transcript for a session, newest page first. */
  nativeHistory(id: string, opts?: { cursor?: string; limit?: number }): Promise<NativeHistoryPage>;
  /** Trade the whole event log of one session, for `RunResult`. */
  agentEvents(id: string): DirijenEvent[];
  /** Called once at startup: nothing from a previous process is still true. */
  recover(): Promise<void>;
  /** Settle a `blocked` session back to `idle` once its `turn-ending` attention settles. */
  settleTurnEnding(sessionId: string): void;
  /**
   * Release every live harness handle belonging to one adapter.
   *
   * Used when an adapter is hot-replaced, disabled or removed: an open handle is
   * still driving the PREVIOUS configuration (binary, argv, env), so keeping it
   * would make the next turn run the old wrapper while the registry advertises
   * the new one. `force` also unwinds running turns; without it an in-flight turn
   * is left alone until it settles.
   */
  detachAdapter(adapterId: string, opts?: { force?: boolean }): Promise<void>;
  /** Forget the cached model catalogue for one adapter (hot-replace / unregister). */
  invalidateModels(adapterId: string): void;
  dispose(): Promise<void>;
}
