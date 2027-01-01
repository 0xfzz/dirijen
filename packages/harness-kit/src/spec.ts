/**
 * Shared base adapter spec types used across transport builders (`@dirijen/exec`,
 * `@dirijen/acp`, and custom harness wrappers).
 */
import type {
  AttentionKind,
  AttentionRequestDraft,
  AuthMode,
  AuthState,
  Capabilities,
  Command,
  EffortLevel,
  IntegrationInspectOptions,
  IntegrationInstallOptions,
  IntegrationStatus,
  McpServerStatus,
  Model,
  NativeHistoryPage,
  NativeHistoryRequest,
  NativeSessionInfo,
  UsageProfile,
} from '@dirijen/protocol/adapter';
import type { ToolNormalizerSpec } from './tools/mappers.ts';

/** A line/payload as parsed from the harness. Deliberately untrusted JSON. */
export type Line = Record<string, unknown>;

/**
 * Optional spec-level probe/model/login limits. Omitted fields use the
 * documented harness-kit defaults; explicit per-spec fields (`ProbeAuthSpec.timeoutMs`,
 * `ModelListSpec.timeoutMs`, `LoginSpec.timeoutMs`, etc.) take precedence.
 */
export interface ProbeLimitsSpec {
  readonly commandTimeoutMs?: number;
  readonly commandMaxChars?: number;
  /** Version probe timeout; defaults to 5 seconds, explicit zero disables only for a spec override. */
  readonly versionTimeoutMs?: number;
  readonly versionMaxChars?: number;
  readonly modelListTimeoutMs?: number;
  readonly modelListMaxChars?: number;
  readonly loginTimeoutMs?: number;
  readonly loginMaxChars?: number;
}

/** Optional spec-level stdio transport limits. */
export interface TransportLimitsSpec {
  /** Grace period passed to ctx.spawn's kill escalation (ms). */
  readonly killGraceMs?: number;
  /** Grace wait after stdin EOF before forcing termination in JSON-RPC close (ms). */
  readonly gracefulExitMs?: number;
  /** Default `createCoreCliRunner` timeout (ms). */
  readonly cliTimeoutMs?: number;
  /** Optional char cap for `createCoreCliRunner` capture. */
  readonly cliMaxChars?: number;
  /** Line-reader iterator cleanup timeout (ms). */
  readonly lineCleanupTimeoutMs?: number;
}

export interface SpecLimits {
  readonly probe?: ProbeLimitsSpec;
  readonly transport?: TransportLimitsSpec;
}

export const DEFAULT_PROBE_LIMITS: Required<ProbeLimitsSpec> = Object.freeze({
  versionTimeoutMs: 5_000,
  commandTimeoutMs: 3_000,
  commandMaxChars: 65_536,
  versionMaxChars: 8_192,
  modelListTimeoutMs: 30_000,
  modelListMaxChars: 1_048_576,
  loginTimeoutMs: 60_000,
  loginMaxChars: 4_096,
});

export const DEFAULT_TRANSPORT_LIMITS = Object.freeze({
  cliTimeoutMs: 3_000,
  lineCleanupTimeoutMs: 50,
} as const);

export const DEFAULT_SPEC_LIMITS: SpecLimits = Object.freeze({
  probe: DEFAULT_PROBE_LIMITS,
  transport: DEFAULT_TRANSPORT_LIMITS,
});

export type ProbeAuthSpec =
  | { kind: 'none' }
  | { kind: 'env'; name?: string; names?: readonly string[]; mode?: AuthMode }
  | {
      kind: 'file';
      /**
       * Credentials file. When `xdg` is set, a path relative to that XDG base
       * directory; otherwise absolute or `~/...`.
       */
      path: string;
      /** Legacy single-root env override (replaces the `~/<segment>` prefix when set). */
      configDirEnv?: string;
      /**
       * Resolve `path` beneath `$XDG_CONFIG_HOME`/`$HOME/.config` (`config`) or
       * `$XDG_DATA_HOME`/`$HOME/.local/share` (`data`). Takes precedence over
       * `configDirEnv`.
       */
      xdg?: 'config' | 'data';
      nonEmptyJson?: boolean;
      mode?: AuthMode;
    }
  | {
      kind: 'command';
      args: readonly string[];
      timeoutMs?: number;
      maxChars?: number;
      parse: (result: { stdout: string; stderr: string; exitCode: number }) => AuthState | null;
    }
  | { kind: 'anyOf'; checks: readonly ProbeAuthSpec[] };

export interface ProbeSpec {
  /** A bare command name (resolved on PATH) or a path. */
  binary: string;
  /** How to read a version, e.g. `{ args: ['--version'], regex: /(\d+\.\d+\.\d+)/ }`. */
  version?: { args: string[]; regex: RegExp };
  auth?: ProbeAuthSpec;
}

export interface PermissionsSpec {
  /**
   * The launch flag that carries the mode (`--sandbox`, `--permission-mode`).
   *
   * Optional, because a wrapper whose protocol delivers a mode change in-band
   * declares only the map. An EXEC spec that omits it describes modes it cannot
   * deliver, which is why `capabilitiesFor` keys `modes` off the flag, not off
   * the map.
   */
  flag?: string;
  /** Our canonical mode id -> the harness's own value. */
  modes: Record<string, string>;
}

export interface ModelListSpec {
  args: string[];
  /** Parse the command's stdout. Return `[]` when it cannot be read. */
  parse: (stdout: string) => Model[];
  timeoutMs?: number;
  /** Optional max stdout chars captured (default 1 MiB). */
  maxChars?: number;
}

/**
 * How a harness's models are listed. A wrapper whose protocol reports models
 * in-band extends this with its own fields.
 */
export interface ModelsSpec {
  list?: ModelListSpec;
  /**
   * A catalogue the harness documents but cannot enumerate: no command prints its
   * models, so the wrapper states them here. `list` wins when both are given.
   */
  known?: Model[];
}

/** How the harness authenticates itself. */
export interface LoginSpec {
  argv: string[];
  timeoutMs?: number;
  /** Optional max output chars captured (default 4096). */
  maxChars?: number;
}

export interface AttentionSpec {
  /** Can this harness deliver a request *now*? */
  structured: boolean;
  kinds?: AttentionKind[];
  persistence?: 'none' | 'session' | 'project' | 'global';
  policyBinding?: boolean;
  policyIntercept?: boolean;
  /** Required when `structured` is false: what to do with no answer. Never hang. */
  onNoAnswer?: 'deny' | 'cancel' | 'defer' | 'allow_once';
}

/** The compliance footer — mandatory on every adapter. */
export interface AuthSpec {
  allowed: AuthMode[];
  orchestratorConsumerOAuth: 'allowed' | 'discouraged' | 'prohibited';
  requiresUnmodifiedBinary: boolean;
}

export interface BaseSpec {
  id: string;
  name: string;
  description?: string;
  homepage?: string;
  tier?: 'T0' | 'T1' | 'T2';
  capabilities?: Partial<Capabilities>;
  auth: AuthSpec;
  attention?: AttentionSpec;
  /** How this harness's token and cost reports add up, for spend budgets. */
  usageProfile?: UsageProfile;
  probe: ProbeSpec;
  permissions?: PermissionsSpec;
  /**
   * The thinking/effort levels this harness statically offers, in its own
   * vocabulary.
   */
  effortLevels?: EffortLevel[];
  models?: ModelsSpec;
  /** How the harness authenticates itself, when it can. */
  login?: LoginSpec;
  /** Optional spec-level probe/model/login and transport limits. */
  limits?: SpecLimits;
  /**
   * The sessions the harness already has, from its own store, so a client can offer
   * to import one. Omit: the adapter reports `importable: false`.
   */
  nativeHistory?: (opts: NativeHistoryRequest) => Promise<NativeHistoryPage>;
  nativeSessions?: (opts: { cwd?: string; env?: Record<string, string> }) => Promise<NativeSessionInfo[]>;
  /** Configured MCP servers discoverable for `cwd` before/outside live turns. */
  mcpServers?: (opts: { cwd?: string; env?: Record<string, string> }) => Promise<McpServerStatus[]>;
  /** Offline-discoverable slash commands and skills for `cwd` before/outside live turns. */
  listCommands?: (opts: { cwd?: string; env?: Record<string, string> }) => Promise<Command[]>;
  /** Inspect host-supplied skills/MCP servers in this harness's config. */
  inspectIntegrations?: (opts: IntegrationInspectOptions) => Promise<IntegrationStatus[]>;
  /** Persist one host integration into this harness's user-level config. */
  installIntegration?: (opts: IntegrationInstallOptions) => Promise<IntegrationStatus>;
  /**
   * Native tool-name/kind mapping onto the canonical `ToolActivity` vocabulary.
   * Transport builders normalize `tool.call`/`tool.result` events with this
   * before they reach clients.
   */
  tools?: ToolNormalizerSpec;
}

export type { AttentionKind, AttentionRequestDraft };
