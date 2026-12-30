/**
 * Shared Hono router primitives, Valibot request parsers, SSE stream adapter,
 * and plugin contract (`WireModule`) for the modular HTTP wire layer.
 *
 * The generic helpers (`HttpError`, `readBoundedRequestBytes`, `parseJsonBody`,
 * `parseQuery`, `parseOptionalIntQuery`, `createSseResponse`,
 * `statusForErrorCode`, `DEFAULT_MAX_JSON_BYTES`) live in
 * `@dirijen/web-sdk/server` and are re-exported here so the kernel and every
 * plugin share ONE implementation — a plugin mounted through `extraModules`
 * throws the same `HttpError` class the wire already serializes.
 */

import type { CoordService } from '@dirijen/coordination';
import { type FileSystem, nodeFileSystem } from '@dirijen/platform/fs';
import { DEFAULT_WEB_ATTENTION_TIMEOUT_MS } from '@dirijen/platform/timeouts';
import type { Dirijen } from '@dirijen/protocol';
import { type GitPanelScope, isCommitSha } from '@dirijen/web-sdk';
import type { Hono } from 'hono';
import type { AuthService } from './auth.ts';
import type { IntegrationRegistry } from './builtin-tools.ts';
import type { MetadataCache } from './caches.ts';
import type { ClientState } from './client-state.ts';
import type { GitPanelReader } from './git/git-panel.ts';
import { HttpError } from './http.ts';
import type { LogBuffer } from './log-buffer.ts';
import type { PluginEventBus } from './plugins/events.ts';
import type { PromptRequestCoordinator } from './prompt-requests.ts';
import type { NativeSearchCache } from './routes/native-session-search.ts';
import type { PaneEventBus } from './state/pane-events.ts';

export {
  createSseResponse,
  DEFAULT_MAX_JSON_BYTES,
  parseJsonBody,
  parseOptionalIntQuery,
  parseQuery,
  readBoundedRequestBytes,
  statusForErrorCode,
} from '@dirijen/web-sdk/server';

/** `0`: an attention ask waits for its answer; a host or request may bound it. */
export const DEFAULT_ATTENTION_TIMEOUT_MS = DEFAULT_WEB_ATTENTION_TIMEOUT_MS;

export interface WireServices {
  readonly dirijen: Dirijen;
  readonly clientState: ClientState;
  readonly logBuffer: LogBuffer;
  readonly auth: AuthService;
  readonly version: string;
  readonly startedAt: number;
  readonly cwd: string;
  /** Attention wait bound in ms for requests that set none; `0` waits. */
  readonly defaultAttentionTimeoutMs: number;
  readonly hooks?: import('@dirijen/web-sdk/server').ServerHookPipeline;
  readonly paneEvents?: PaneEventBus;
  readonly pluginEvents?: PluginEventBus;
  /** Coordination primitives service, when the host runs the coordination control plane. */
  readonly coordination?: CoordService;
  /** Plugin manager for host agent-tools discovery and grant lookups. */
  readonly pluginManager?: import('./plugins/manager.ts').PluginManager;
  /** The harness control plane, when the host runs one. */
  readonly harnesses?: import('./harnesses/manager.ts').AdapterHarnessManager;
  /** Injectable filesystem port; defaults to the platform binding in routes that need one. */
  readonly fs?: FileSystem;
  /** Host-scoped built-in/plugin integration registry. */
  readonly integrations?: IntegrationRegistry;
  /** Host-scoped git-panel reader/cache (coalescing + invalidation seam). */
  readonly git?: GitPanelReader;
  /** Host-scoped adapter metadata cache (invalidated on adapter lifecycle changes). */
  readonly metadataCache?: MetadataCache;
  /** Host-scoped native-session search cache (invalidated on adapter lifecycle changes). */
  readonly nativeSearchCache?: NativeSearchCache;
  /** Host-scoped prompt intent journal (SQLite in the full server, memory for embedded/test wires). */
  readonly promptRequests?: PromptRequestCoordinator;
  /** Host teardown hook for session-scoped resources (MCP bridge tokens, plugin session KV). */
  readonly onSessionTeardown?: (sessionId: string) => void;
}

export interface WireModule {
  readonly name: string;
  register(app: Hono, services: WireServices): void;
}

/** Assert `dirPath` exists on disk and is a directory (`400 INVALID_BODY` otherwise). */
export async function requireDirectory(dirPath: string, fs: FileSystem = nodeFileSystem): Promise<void> {
  const trimmed = dirPath.trim();
  if (trimmed === '' || trimmed.includes('\0')) {
    throw new HttpError(400, 'INVALID_BODY', 'directory path must be a non-empty string');
  }
  const info = await fs.stat(trimmed).catch(() => null);
  if (!info?.isDirectory()) {
    throw new HttpError(400, 'INVALID_BODY', `directory does not exist: ${trimmed}`);
  }
}

/** Validate `git` panel scope query parameters (`mode=uncommitted|commit` + optional `commit`). */
export function parseGitScopeQuery(
  sessionId: string,
  modeRaw: string | undefined,
  commitRaw: string | undefined,
): GitPanelScope {
  const mode = modeRaw ?? 'uncommitted';
  if (mode !== 'uncommitted' && mode !== 'commit') {
    throw new HttpError(400, 'INVALID_QUERY', "git scope 'mode' must be 'uncommitted' or 'commit'");
  }
  if (mode === 'commit') {
    if (commitRaw === undefined || commitRaw.trim() === '') {
      throw new HttpError(400, 'INVALID_QUERY', "git scope 'commit' is required when mode=commit");
    }
    const commit = commitRaw.trim();
    if (!isCommitSha(commit)) {
      throw new HttpError(400, 'INVALID_QUERY', "git scope 'commit' must be a commit SHA");
    }
    return { sessionId, mode: 'commit', commit };
  }
  return { sessionId, mode: 'uncommitted' };
}
