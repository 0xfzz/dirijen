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
} from '@dirijen/protocol/adapter';

/** A line/payload as parsed from the harness. Deliberately untrusted JSON. */
export type Line = Record<string, unknown>;

export type ProbeAuthSpec =
  | { kind: 'none' }
  | { kind: 'env'; name?: string; names?: readonly string[]; mode?: AuthMode }
  | {
      kind: 'file';
      path: string;
      configDirEnv?: string;
      nonEmptyJson?: boolean;
      mode?: AuthMode;
    }
  | {
      kind: 'command';
      args: readonly string[];
      timeoutMs?: number;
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
}

export type { AttentionKind, AttentionRequestDraft };
