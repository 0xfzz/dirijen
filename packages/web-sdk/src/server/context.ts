/**
 * `PluginServerContext` — the capability object the kernel injects into every
 * plugin's server module (`onLoad` / `onStart` / `onStop`).
 *
 * This is the `/server` half of the dependency-inversion boundary: a plugin
 * imports this one type from `@dirijen/web-sdk/server` and gets the whole host at
 * runtime without importing `@dirijen/web` (which would be circular). The host
 * implements the structural interfaces below; the SDK owns the contract.
 */

import type { SqlDatabase, SqlDriver, SqlOpenOptions, SqlRunResult, SqlStatement } from '@dirijen/platform';
import type { AgentAdapter, Session as CoreSession, Dirijen, Message } from '@dirijen/protocol';
import type { Hono, MiddlewareHandler } from 'hono';
import type * as v from 'valibot';
import type { ManagedAdapterSnapshot } from '../contracts/adapters.ts';
import type {
  GitPanelHistoryOutcome,
  GitPanelScope,
  GitPanelStatusOutcome,
  LogEntry,
  LogLevel,
  LogSource,
  Pane,
  PromptHistoryEntry,
  Session,
  SessionDraft,
  SessionFilesListData,
  SessionFilesTextData,
  Message as WebMessage,
  Workspace,
} from '../contracts/api.ts';
import type {
  CatalogCostTier,
  CatalogProfileDto,
  CoordinationRecipeDto,
  CoordJournalEventDto,
  CoordMessageDto,
  CoordParticipantDto,
  CoordRunDto,
  CoordRunState,
  CoordStateEntryDto,
  PluginRecipeDefinition,
  PluginRecipeProvider,
  PluginRecipesAccess,
} from '../contracts/coordination.ts';
import type { DelegationDto } from '../contracts/delegation.ts';
import type { PluginKvScope } from '../contracts/plugins.ts';
import type { PromptReferenceKindSpec } from '../contracts/prompt-reference-kinds.ts';
import type { HttpError } from '../shared/http-error.ts';
import type { PluginAgentSessionAccess } from './agent-session.ts';
import type { PluginAgentToolsAccess } from './agent-tools.ts';
import type { ServerHookPipeline } from './hooks.ts';

export type {
  CoordinationRecipeDto,
  Dirijen,
  Pane,
  PluginRecipeDefinition,
  PluginRecipeProvider,
  PluginRecipesAccess,
  Session,
  SqlDatabase,
  SqlDriver,
  SqlOpenOptions,
  SqlRunResult,
  SqlStatement,
  Workspace,
};

export interface PluginTranscriptMarkdown {
  toMarkdown(messages: readonly Message[]): string;
  registerFormatter?<TType extends string = string>(
    type: TType,
    formatter: (lines: string[], block: Record<string, unknown>) => void,
    options?: { readonly priority?: number; readonly id?: string },
  ): () => void;
}

/** Failure outcome returned by read-only host file browsing helpers. */
export interface PluginFileFailure {
  readonly ok: false;
  readonly code: string;
  readonly message: string;
}

/** Read-only file browsing a plugin may use; the host adapts its own service. */
export interface PluginFilesService {
  listDirectory(
    root: string,
    rel: string,
    includeHidden: boolean,
  ): Promise<(SessionFilesListData & { readonly ok: true }) | PluginFileFailure>;
  readText(
    root: string,
    rel: string,
  ): Promise<(SessionFilesTextData & { readonly ok: true }) | PluginFileFailure>;
}

/** Read-only git inspection a plugin may use; the host adapts its own service. */
export interface PluginGitService {
  readGitHistory(root: string): Promise<GitPanelHistoryOutcome>;
  readGitStatus(root: string, scope: GitPanelScope): Promise<GitPanelStatusOutcome>;
}

/** Runtime services the kernel hands to plugins (PRD §5.2). */
export interface PluginHostServices {
  readonly files: PluginFilesService;
  readonly git: PluginGitService;
  readonly transcriptMarkdown: PluginTranscriptMarkdown;
}

/** Read-only coordination view exposed to server plugins without importing `@dirijen/coordination`. */
export interface PluginCoordinationView {
  catalog(opts?: {
    cwd?: string;
    onlyReady?: boolean;
    capability?: string;
    maxCostTier?: CatalogCostTier;
  }): Promise<readonly CatalogProfileDto[]>;
  participants(filter?: {
    rootId?: string;
    parentId?: string | null;
    role?: string;
    state?: string;
  }): Promise<readonly CoordParticipantDto[]>;
  messagesForSession(sessionId: string): Promise<readonly CoordMessageDto[]>;
  /** Tasks the chat delegated to other chats, or was delegated. */
  delegations(sessionId: string): Promise<readonly DelegationDto[]>;
  runs(filter?: {
    cwd?: string;
    state?: CoordRunState;
    kind?: string;
    limit?: number;
  }): Promise<readonly CoordRunDto[]>;
  getRun(id: string): Promise<CoordRunDto | undefined>;
  stateEntries(
    rootId: string,
    opts?: { prefix?: string; limit?: number },
  ): Promise<readonly CoordStateEntryDto[]>;
  channelMessages(
    rootId: string,
    channelSlug?: string,
    opts?: { limit?: number },
  ): Promise<readonly CoordMessageDto[]>;
  journal(opts?: {
    rootId?: string;
    afterSeq?: number;
    beforeSeq?: number;
    types?: string[];
    subjectId?: string;
    limit?: number;
  }): Promise<readonly CoordJournalEventDto[]>;
}

/**
 * Drive a coordination run from a plugin (`coordination:drive` capability).
 *
 * Every call is bound to one run and acts as that run's coordinator, so it passes the
 * same authority checks an agent would: spawning takes a catalog `profileId` (no
 * model choice), caps and scopes are the coordinator defaults, and messages are always
 * sent from the run's own address. A plugin cannot spoof another participant.
 */
export interface PluginCoordinationDrive {
  openRun(input: {
    cwd: string;
    id?: string;
    title?: string;
    kind?: string;
    deadlineAt?: number;
  }): Promise<CoordRunDto>;
  closeRun(rootId: string, state?: 'completed' | 'failed' | 'cancelled'): Promise<CoordRunDto>;
  spawn(input: {
    rootId: string;
    profileId: string;
    cwd: string;
    role: string;
    brief: string;
    name?: string;
    parentId?: string;
    dependsOn?: readonly string[];
    workspaceMode?: 'shared' | 'isolated' | 'readonly';
  }): Promise<CoordParticipantDto>;
  send(input: {
    rootId: string;
    to: string;
    body: string;
    kind?: 'instruction' | 'question' | 'notice' | 'progress';
    wake?: boolean;
  }): Promise<CoordMessageDto>;
  ask(input: {
    rootId: string;
    to: string;
    body: string;
    options?: readonly string[];
    timeoutMs?: number;
  }): Promise<CoordMessageDto | null>;
  receive(input: { rootId: string; afterSeq?: number; timeoutMs?: number }): Promise<CoordMessageDto | null>;
  join(
    rootId: string,
    ids: readonly string[],
    opts?: { mode?: 'all' | 'any'; timeoutMs?: number },
  ): Promise<readonly CoordParticipantDto[]>;
  getState(rootId: string, key: string): Promise<CoordStateEntryDto | null>;
  putState(
    rootId: string,
    key: string,
    value: unknown,
    opts?: { expectedVersion?: number },
  ): Promise<CoordStateEntryDto>;
}

/** Read-only workspace and pane view of the kernel's `ClientState` (no `@dirijen/web` import). */
export interface PluginClientState {
  listWorkspaces(): readonly Workspace[];
  getWorkspace(id: string): Workspace;
  listPanes(): readonly Pane[];
  getPane(id: string): Pane;
  sessionIdsInWorkspace(workspaceId: string): readonly string[];
  getDraft(sessionId: string): SessionDraft | null;
  listPromptHistory(opts?: {
    sessionId?: string;
    workspaceId?: string;
    q?: string;
    limit?: number;
  }): readonly PromptHistoryEntry[];
  isAttachmentReferenced(attachmentId: string): boolean;
  decorateSession(session: CoreSession): Session;
  listSessions(
    sessions: readonly CoreSession[],
    filter?: { archived?: boolean; state?: string; workspaceId?: string },
  ): readonly Session[];
  decorateMessages(sessionId: string, messages: readonly Message[]): readonly WebMessage[];
  readonly coordination?: PluginCoordinationView;
}

/** Structural view of the kernel's `LogBuffer`. */
export interface PluginLogBuffer {
  push(entry: {
    level: LogLevel;
    source: LogSource;
    message: string;
    data?: Record<string, unknown>;
    ts?: number;
  }): LogEntry;
  lastId(): number;
  list(query?: {
    afterId?: number;
    level?: LogLevel;
    source?: LogSource;
    limit?: number;
  }): readonly LogEntry[];
  subscribe(listener: (entry: LogEntry) => void): () => void;
}

/** Pre-scoped plugin logger writing to `logBuffer` under `source: 'plugin:<id>'`. */
export interface PluginScopedLogger {
  debug(message: string, data?: Record<string, unknown>): LogEntry;
  info(message: string, data?: Record<string, unknown>): LogEntry;
  warn(message: string, data?: Record<string, unknown>): LogEntry;
  error(message: string, data?: Record<string, unknown>): LogEntry;
}

/** Structural view of the kernel's `AuthService` (the middleware enables route auth). */
export interface PluginAuthService {
  readonly enabled: boolean;
}

/** File metadata returned by the capability-gated host filesystem port. */
export interface PluginHostFileStat {
  readonly isFile: boolean;
  readonly isDirectory: boolean;
  readonly size: number;
}

/**
 * Host filesystem and path port (`host:fs` capability).
 *
 * Plugins never import `node:fs`/`node:path` or `@dirijen/platform/fs`; the
 * host supplies this narrow surface so virtual plugins can be tested with an
 * in-memory fake and untrusted plugins can be denied host IO.
 */
export interface PluginHostFsPort {
  readFile(path: string): Promise<Uint8Array>;
  readTextFile(path: string, encoding?: 'utf8' | 'latin1'): Promise<string>;
  readdir(path: string): Promise<readonly string[]>;
  /** `null` when the path does not exist; other failures reject. */
  stat(path: string): Promise<PluginHostFileStat | null>;
  isReadable(path: string): Promise<boolean>;
  isExecutable(path: string): Promise<boolean>;
  /** Create a fresh host temp directory with the given name prefix. */
  mkdtemp(prefix: string): Promise<string>;
  remove(path: string, options?: { readonly recursive?: boolean; readonly force?: boolean }): Promise<void>;
  join(...parts: string[]): string;
  resolve(...parts: string[]): string;
  dirname(path: string): string;
  basename(path: string): string;
  isAbsolute(path: string): boolean;
}

/** Host environment identity and variables (`host:process` capability). */
export interface PluginHostEnvPort {
  readonly platform: string;
  /** OS path-list delimiter (`:` POSIX, `;` Windows). */
  readonly pathDelimiter: string;
  get(name: string): string | undefined;
  homedir(): string;
  tmpdir(): string;
  isRoot(): boolean;
}

/** Child process handle returned by `PluginProcessPort.spawn` (`host:process`). */
export interface PluginChildProcess {
  readonly exitCode: number | null;
  readonly signalCode: string | null;
  onStdout(listener: (chunk: Uint8Array) => void): () => void;
  onStderr(listener: (chunk: Uint8Array) => void): () => void;
  /** Fires once when the process exits/closes, with its exit code and signal. */
  onExit(listener: (code: number | null, signal: string | null) => void): () => void;
  onError(listener: (error: Error) => void): () => void;
  kill(signal?: string): void;
}

export interface PluginProcessSpawnOptions {
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string>>;
  /** Added over the host environment (or over `env` when both are given). */
  readonly extraEnv?: Readonly<Record<string, string>>;
  readonly windowsHide?: boolean;
}

/** Capability-gated host process spawning port (`host:process`). */
export interface PluginProcessPort {
  spawn(command: string, args: readonly string[], options?: PluginProcessSpawnOptions): PluginChildProcess;
}

/** Text websocket abstraction returned by the network port (`host:net`). */
export interface PluginWebSocket {
  onMessage(listener: (data: string) => void): () => void;
  onError(listener: (error: Error) => void): () => void;
  onClose(listener: () => void): () => void;
  send(data: string): void;
  close(): void;
}

/** Loopback socket abstraction used by local tunnel protocols (`host:net`). */
export interface PluginNetworkSocket {
  readonly destroyed: boolean;
  setNoDelay(enabled: boolean): void;
  write(data: Uint8Array): void;
  destroy(): void;
  onData(listener: (chunk: Uint8Array) => void): () => void;
  onClose(listener: () => void): () => void;
  onError(listener: (error: Error) => void): () => void;
}

export interface PluginLoopbackListener {
  readonly port: number;
  close(): Promise<void>;
  onError(listener: (error: Error) => void): () => void;
}

/** Capability-gated host network port (`host:net`). */
export interface PluginNetworkPort {
  connectWebSocket(url: string, options?: { readonly timeoutMs?: number }): Promise<PluginWebSocket>;
  listenLoopback(onConnection: (socket: PluginNetworkSocket) => void): Promise<PluginLoopbackListener>;
}

export interface PluginScheduledTask {
  cancel(): void;
  unref?(): void;
}

export interface PluginClockPort {
  now(): number;
}

export interface PluginSchedulerPort {
  setTimeout(
    callback: () => void,
    delayMs: number,
    options?: { readonly unref?: boolean },
  ): PluginScheduledTask;
  setInterval(callback: () => void, intervalMs: number): PluginScheduledTask;
  sleep(delayMs: number, signal?: AbortSignal): Promise<void>;
}

export interface PluginIdGenerator {
  next(prefix?: string): string;
  randomBytes(length: number): Uint8Array;
}

/**
 * Capability-gated host I/O ports injected by the web kernel into
 * `PluginServerContext.host`. Process/filesystem/network ports are privileged
 * (`host:process`/`host:fs`/`host:net`) so untrusted plugin sources cannot run
 * host binaries, touch host files, or open sockets; clock/scheduler/ID ports
 * are safe host services for deterministic plugin timing and identifiers.
 */
export interface PluginHostPorts {
  readonly process: PluginProcessPort;
  readonly fs: PluginHostFsPort;
  readonly net: PluginNetworkPort;
  /** Host env/platform; gated by `host:process` like binary discovery. */
  readonly env: PluginHostEnvPort;
  readonly clock: PluginClockPort;
  readonly scheduler: PluginSchedulerPort;
  readonly ids: PluginIdGenerator;
}

/** Structural view of the kernel's shared SQLite handle. */
export interface PluginDatabase {
  readonly db: SqlDatabase;
  readonly dbPath: string | null;
  readonly owned: boolean;
}

export type { PluginKvScope } from '../contracts/plugins.ts';

/**
 * Per-plugin, namespaced SQLite access. Simpler plugins never open a connection
 * of their own: they read/write `plugin_kv`, hydrate `plugin_settings`, and run
 * versioned migrations, all scoped to their id by the kernel.
 */
export type PluginKvSchema = v.BaseSchema<unknown, unknown, v.BaseIssue<unknown>>;
export type PluginKvDecoder<T> = (value: unknown) => T | undefined;

export interface PluginScopedDb {
  readonly pluginId: string;
  get(key: string, scope?: PluginKvScope): unknown;
  get<TSchema extends PluginKvSchema>(
    key: string,
    scope: PluginKvScope | undefined,
    schema: TSchema,
  ): v.InferOutput<TSchema> | undefined;
  get<T>(key: string, scope: PluginKvScope | undefined, decode: PluginKvDecoder<T>): T | undefined;
  set(key: string, value: unknown, scope?: PluginKvScope): void;
  delete(key: string, scope?: PluginKvScope): boolean;
  keys(scope?: PluginKvScope): string[];
  all(scope?: PluginKvScope): Record<string, unknown>;
  all<TSchema extends PluginKvSchema>(
    scope: PluginKvScope | undefined,
    schema: TSchema,
  ): Record<string, v.InferOutput<TSchema>>;
  all<T>(scope: PluginKvScope | undefined, decode: PluginKvDecoder<T>): Record<string, T>;
  /** The persisted, schema-validated settings for this plugin. */
  settings(): unknown;
  settings<TSchema extends PluginKvSchema>(schema: TSchema): v.InferOutput<TSchema> | undefined;
  settings<T>(decode: PluginKvDecoder<T>): T | undefined;
  /** Persist settings (validated against the manifest schema by the caller). */
  saveSettings(settings: unknown): void;
  /** Run `run(version)` once per plugin; returns `true` when it ran now. */
  migrate(version: number, run: (db: SqlDatabase) => void): boolean;
  /** Applied migration versions, ascending. */
  appliedMigrations(): number[];
  transaction<T>(fn: () => T): T;
}

/** The kernel's Hono `WireServices`, viewed structurally. */
export interface PluginWireServices {
  readonly dirijen: Dirijen;
  readonly clientState: PluginClientState;
  readonly logBuffer: PluginLogBuffer;
  readonly auth: PluginAuthService;
  readonly version: string;
  readonly startedAt: number;
  readonly cwd: string;
  /** Attention wait bound in ms for requests that set none; `0` waits for an answer. */
  readonly defaultAttentionTimeoutMs: number;
  /** @deprecated Use `defaultAttentionTimeoutMs`. */
  readonly defaultTurnTimeoutMs: number;
}

/**
 * Structural exec-adapter spec accepted by plugin harness providers.
 *
 * Mirrors the fields `@dirijen/exec` consumes without making the SDK depend on
 * `@dirijen/exec` (the host validates/compiles it through `isExecSpec` and
 * `defineExecAdapter`). Plugin authors can pass any `ExecAdapterSpec` value.
 */
export interface PluginHarnessAdapterSpec {
  readonly id: string;
  readonly name?: string;
  readonly description?: string;
  readonly homepage?: string;
  readonly tier?: unknown;
  readonly capabilities?: unknown;
  readonly auth?: unknown;
  readonly attention?: unknown;
  readonly probe?: unknown;
  readonly permissions?: unknown;
  readonly effortLevels?: unknown;
  readonly models?: unknown;
  readonly login?: unknown;
  readonly nativeHistory?: unknown;
  readonly nativeSessions?: unknown;
  readonly mcpServers?: unknown;
  readonly listCommands?: unknown;
  readonly inspectIntegrations?: unknown;
  readonly installIntegration?: unknown;
  readonly tools?: unknown;
  readonly launch: object;
  readonly rules: readonly object[];
  readonly promptFrame?: unknown;
  readonly control?: unknown;
  readonly streamFormat?: unknown;
  readonly session?: unknown;
  readonly commands?: unknown;
  readonly mcp?: unknown;
  readonly usage?: unknown;
  readonly quota?: unknown;
}

/**
 * A harness a plugin contributes.
 *
 * A `harness:provider` plugin can bring an actual wrapper, not just a name: the
 * host registers the returned `AgentAdapter`(s) into core's dynamic registry
 * (source `'plugin'`) the moment the plugin starts, and unregisters them when it
 * stops — so enabling/disabling/reloading a plugin needs no server restart.
 *
 * `createAdapterSpecs` carries the zero-build case (`ExecAdapterSpec` values),
 * which the host compiles with `@dirijen/exec` exactly as `--adapter` does.
 * Declaring only `id` is still legal: the provider then just appears in the
 * catalogue, which is what an informational contribution looks like.
 */
export interface PluginHarnessProvider {
  readonly id: string;
  readonly displayName?: string;
  readonly description?: string;
  createAdapters?(): Promise<readonly AgentAdapter[]> | readonly AgentAdapter[];
  createAdapterSpecs?(): Promise<readonly PluginHarnessAdapterSpec[]> | readonly PluginHarnessAdapterSpec[];
}

export interface PluginHarnessAccess {
  readonly providers: readonly PluginHarnessProvider[];
  /** Read-only snapshots of every harness known to the host control plane. */
  readonly listManaged?: () => Promise<readonly ManagedAdapterSnapshot[]>;
  /** Read-only snapshot for a single managed harness (`null` if unknown). */
  readonly getManaged?: (id: string) => Promise<ManagedAdapterSnapshot | null>;
  /**
   * Contribute a harness. Returns a disposer; the host also disposes it when the
   * plugin is disabled, reloaded or uninstalled, so a plugin never has to.
   */
  registerProvider: (provider: PluginHarnessProvider) => () => void;
}

export interface PluginEventsAccess {
  publish: (type: string, data: unknown, options?: { readonly sessionId?: string | null }) => void;
}

/**
 * The kernel's route registrar. A plugin's `onStart` calls
 * `ctx.routes.mount('/api/plugins/<id>', sub)` to add Hono handlers under its
 * authenticated namespace; the host mounts the staged sub-app into the same
 * wire (and therefore the same auth + CSRF middleware).
 */
export interface PluginRouteMount {
  mount(path: string, app: Hono): void;
  /** Stage a Hono middleware for an authenticated path pattern. */
  use(path: string, middleware: MiddlewareHandler): void;
}

/** Narrow prompt-reference registration port exposed to server plugins. */
export interface PluginPromptReferenceRegistry {
  register(spec: PromptReferenceKindSpec, options?: { readonly priority?: number | undefined }): () => void;
}

/**
 * Everything a plugin's server module receives. Fields are optional-by-nature
 * but present in the web kernel; a headless/embedded host may pass partial
 * collaborators, which is why construction is done through the identity helper
 * `definePluginServerContext` rather than a concrete class.
 */
export interface PluginServerContext {
  readonly dirijen: Dirijen;
  readonly clientState: PluginClientState;
  readonly auth: PluginAuthService;
  readonly logBuffer: PluginLogBuffer;
  /** Logger pre-scoped to `source: 'plugin:<id>'`. */
  readonly log?: PluginScopedLogger;
  readonly db: PluginDatabase;
  readonly scopedDb: PluginScopedDb;
  readonly wire: PluginWireServices;
  readonly hooks: ServerHookPipeline;
  readonly harness: PluginHarnessAccess;
  readonly events?: PluginEventsAccess;
  readonly services: PluginHostServices;
  /**
   * Capability-gated host process/filesystem/network ports plus injectable
   * clock/scheduler/ID services. Absent only in partial embedded/test contexts;
   * the web kernel always supplies it.
   */
  readonly host?: PluginHostPorts;
  /**
   * Register a prompt-reference kind owned by this plugin. The host validates
   * wire references and formats outbound context through this spec; disposal
   * runs automatically when the plugin stops/reloads.
   */
  readonly promptReferences: PluginPromptReferenceRegistry;
  /**
   * Agent-callable tool/guide registry (`agent:tools` capability). Tools are
   * callable by agents through the host `plugin_execute` dispatcher with only
   * this plugin's scoped KV/settings/log context; disposal runs automatically
   * on disable/reload/stop.
   */
  readonly agentTools: PluginAgentToolsAccess;
  /**
   * Contribute MCP servers or environment to agent sessions (`agent:session`, privileged).
   * Absent in partial embedded/test contexts; the web kernel always supplies it.
   */
  readonly agentSession?: PluginAgentSessionAccess;
  /**
   * Open coordination recipe seam: register a plugin-owned `RecipeProvider`
   * (tier `plugin`) and read tier-aware recipe definitions. Disposal runs
   * automatically on disable/reload/stop.
   */
  readonly recipes: PluginRecipesAccess;
  /**
   * Drive coordination runs (`coordination:drive` capability). Absent in partial
   * embedded/test contexts; the web kernel always supplies it.
   */
  readonly coordinationDrive?: PluginCoordinationDrive;
  /** Route registrar; the web kernel always provides one. */
  readonly routes?: PluginRouteMount;
}

/** Identity helper so a host (or a test) can declare a typed context inline. */
export function definePluginServerContext(context: PluginServerContext): PluginServerContext {
  return context;
}

/** A plugin server route failure is an `HttpError`; re-exported for convenience. */
export type { HttpError };
