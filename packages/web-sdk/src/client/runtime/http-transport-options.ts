/**
 * Injectable HTTP transport options, defaults, and browser-realm feature detection.
 * Kept separate from the transport implementation so SSR/tests can inject realms and clocks.
 */

import {
  DEFAULT_SSE_BASE_DELAY_MS,
  DEFAULT_SSE_MAX_ATTEMPT_EXPONENT,
  DEFAULT_SSE_MAX_BACKOFF_MS,
} from './client-config.ts';

export {
  DEFAULT_AUTH_PATH_PREFIX,
  DEFAULT_AUTH_REFRESH_PATH,
  DEFAULT_PROACTIVE_REFRESH_SKEW_MS,
  DEFAULT_REQUEST_TIMEOUT_MS,
  DEFAULT_SSE_BASE_DELAY_MS,
  DEFAULT_SSE_MAX_ATTEMPT_EXPONENT,
  DEFAULT_SSE_MAX_BACKOFF_MS,
  DEFAULT_UPLOAD_TIMEOUT_MS,
} from './client-config.ts';
export { DEFAULT_AUTH_CHANNEL_NAME, DEFAULT_AUTH_LOCK_NAME } from './storage-keys.ts';

export type ClientClock = () => number;

export interface ClientClockPort {
  readonly now: ClientClock;
}

/** Minimal cross-tab auth message channel port (implemented by BroadcastChannel). */
export interface AuthBroadcastChannelPort {
  addEventListener(type: 'message', listener: (event: { readonly data: unknown }) => void): void;
  postMessage(message: unknown): void;
  close?(): void;
  unref?(): void;
}

/** Minimal Web Locks port used to serialize refresh-token rotation across tabs. */
export interface AuthLockPort {
  request<T>(name: string, callback: () => Promise<T>): Promise<T>;
}

/** Injectable realm ports: host objects behind feature-detected browser APIs. */
export interface ClientRealmPort {
  /** Create a broadcast channel for the configured auth channel name; return null to disable. */
  readonly createBroadcastChannel?: ((name: string) => AuthBroadcastChannelPort | null) | undefined;
  /** Pre-built channel instance; takes precedence over `createBroadcastChannel`. */
  readonly broadcastChannel?: AuthBroadcastChannelPort | null | undefined;
  /** Lock manager override; `null` disables locking even when navigator.locks exists. */
  readonly locks?: AuthLockPort | null | undefined;
  /** Cancellable sleep override used by SSE reconnect backoff. */
  readonly sleep?: ((ms: number, signal?: AbortSignal) => Promise<void>) | undefined;
}

export interface AuthRefreshResult {
  readonly accessToken: string;
  readonly expiresAt: number;
}

export interface AuthRefreshContext {
  readonly url: string;
  readonly silent: boolean;
  readonly requestTimeoutMs: number;
  readonly signal: AbortSignal;
}

/** Injectable auth/token flow configuration: endpoints, cross-tab names, clock skew, refresh flow. */
export interface ClientAuthOptions {
  /** Auth endpoint path prefix excluded from 401 refresh retry. Default `/api/auth/`. */
  readonly pathPrefix?: string | undefined;
  /** Refresh endpoint path or absolute URL. Default `/api/auth/refresh`. */
  readonly refreshPath?: string | undefined;
  /** Cross-tab BroadcastChannel name; `null` disables. Default `dirijen-web:auth`. */
  readonly channelName?: string | null | undefined;
  /** Web Locks name for serialized refresh. Default `dirijen-web:auth-refresh`. */
  readonly lockName?: string | undefined;
  /** Refresh proactively this many ms before declared expiry. Default 30_000. */
  readonly proactiveRefreshSkewMs?: number | undefined;
  /** Optional token provider overriding the in-memory token when reading. */
  readonly getAccessToken?: (() => string | null) | undefined;
  /** Called whenever the transport rotates or clears its in-memory token. */
  readonly onTokenChanged?: ((token: string | null, expiresAt: number | null) => void) | undefined;
  /** Custom refresh implementation replacing the built-in POST `/refresh` request. */
  readonly refresh?: ((context: AuthRefreshContext) => Promise<AuthRefreshResult | null>) | undefined;
}

/** Backoff policy for SSE reconnection delays. */
export interface ClientRetryPolicy {
  /** First reconnect delay in ms. Default 250. */
  readonly baseDelayMs?: number | undefined;
  /** Upper bound for reconnect delay in ms. Default 10_000. */
  readonly maxBackoffMs?: number | undefined;
  /** Maximum exponent applied to base delay. Default 6. */
  readonly maxAttemptExponent?: number | undefined;
}

export interface ClientOptions {
  /** Defaults to same-origin, which is the only supported topology (§8). */
  baseUrl?: string;
  /** Optional initial access token held in memory (never written to web storage). */
  token?: string;
  /** Injectable for tests. */
  fetchImpl?: typeof fetch;
  /** Invoked when a session expires or is logged out (across tabs too). */
  onUnauthenticated?: () => void;
  /** Per-request deadline (ms) for JSON calls; every call is bounded so a stalled network can never spin forever. Default 30s. */
  requestTimeoutMs?: number;
  /** Per-request deadline (ms) for uploads. Default 120s. */
  uploadTimeoutMs?: number;
  /** Injectable clock function (ms since epoch) for token expiry checks. Default `Date.now`. */
  now?: ClientClock | undefined;
  /** Injectable clock object alternative to `now`. */
  clock?: ClientClockPort | undefined;
  /** Auth endpoints, cross-tab names, token flow, and proactive refresh skew. */
  auth?: ClientAuthOptions | undefined;
  /** SSE reconnect/backoff policy. */
  retry?: ClientRetryPolicy | undefined;
  /** Injectable host realm ports (channels/locks/sleep); browser globals are feature-detected. */
  realm?: ClientRealmPort | undefined;
}

/** Compute the reconnect delay for an SSE attempt from the injected retry policy. */
export function sseReconnectDelayMs(attempt: number, policy: ClientRetryPolicy = {}): number {
  const baseDelayMs = policy.baseDelayMs ?? DEFAULT_SSE_BASE_DELAY_MS;
  const maxBackoffMs = policy.maxBackoffMs ?? DEFAULT_SSE_MAX_BACKOFF_MS;
  const maxExponent = policy.maxAttemptExponent ?? DEFAULT_SSE_MAX_ATTEMPT_EXPONENT;
  const exponent = Math.min(Math.max(0, attempt), Math.max(0, maxExponent));
  return Math.min(maxBackoffMs, baseDelayMs * 2 ** exponent);
}

const ABSOLUTE_URL_SCHEME = /^[a-zA-Z][a-zA-Z\d+.-]*:/;

/** Resolve a path against the transport base URL while leaving absolute/protocol-relative URLs intact. */
export function resolveTransportUrl(baseUrl: string, pathOrUrl: string): string {
  if (!pathOrUrl) return pathOrUrl;
  if (ABSOLUTE_URL_SCHEME.test(pathOrUrl) || pathOrUrl.startsWith('//')) return pathOrUrl;
  return `${baseUrl}${pathOrUrl}`;
}

/** Extract the `sid` claim from a JWT access token without verifying it. */
export function sessionIdFromAccessToken(token: string | null): string | null {
  if (token === null) return null;
  const parts = token.split('.');
  const payloadPart = parts[1];
  if (parts.length !== 3 || payloadPart === undefined || payloadPart === '') return null;
  try {
    const base64 = payloadPart.replace(/-/g, '+').replace(/_/g, '/');
    const padded = `${base64}${'='.repeat((4 - (base64.length % 4)) % 4)}`;
    const parsed: unknown = JSON.parse(globalThis.atob(padded));
    if (parsed === null || typeof parsed !== 'object') return null;
    const sid = (parsed as Record<string, unknown>)['sid'];
    return typeof sid === 'string' && sid.trim() !== '' ? sid : null;
  } catch {
    return null;
  }
}

export type AuthBroadcastMessage =
  | { type: 'refreshed'; accessToken: string; expiresAt: number }
  | { type: 'logged-out' };

export function normalizeAuthPathPrefix(prefix: string): string {
  const trimmed = prefix.trim();
  if (trimmed === '' || trimmed === '/') return '/';
  const withLeading = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  return withLeading.endsWith('/') ? withLeading : `${withLeading}/`;
}

/**
 * Feature-detect a browser-like global realm (document or window object) without
 * referencing the bare `window` identifier, so SSR/Node/formal realms stay safe
 * while browser stubs/tests and real pages pick up default channel/lock ports.
 * Workers/embedded realms inject `realm` ports explicitly.
 */
function hasBrowserRealm(): boolean {
  try {
    const realm = globalThis as { readonly document?: unknown; readonly window?: unknown };
    if (typeof realm.document !== 'undefined' && realm.document !== null) return true;
    return typeof realm.window !== 'undefined' && realm.window !== null;
  } catch {
    return false;
  }
}

function createDefaultBroadcastChannel(name: string): AuthBroadcastChannelPort | null {
  try {
    const ctor = (
      globalThis as { readonly BroadcastChannel?: new (channelName: string) => AuthBroadcastChannelPort }
    ).BroadcastChannel;
    if (typeof ctor !== 'function') return null;
    const channel = new ctor(name);
    channel.unref?.();
    return channel;
  } catch {
    return null;
  }
}

function defaultBroadcastChannelFactory(): ((name: string) => AuthBroadcastChannelPort | null) | null {
  if (!hasBrowserRealm()) return null;
  try {
    const ctor = (globalThis as { readonly BroadcastChannel?: unknown }).BroadcastChannel;
    return typeof ctor === 'function' ? createDefaultBroadcastChannel : null;
  } catch {
    return null;
  }
}

function detectLocksPort(): AuthLockPort | null {
  if (!hasBrowserRealm()) return null;
  try {
    const navigatorValue = (globalThis as { readonly navigator?: { readonly locks?: unknown } }).navigator;
    const locks = navigatorValue?.locks;
    if (
      locks !== null &&
      typeof locks === 'object' &&
      typeof (locks as AuthLockPort).request === 'function'
    ) {
      return locks as AuthLockPort;
    }
  } catch {
    // Partial/embedded navigators may throw on property access.
  }
  return null;
}

export function resolveLocksPort(realm: ClientRealmPort | undefined): AuthLockPort | null {
  if (realm !== undefined && 'locks' in realm) return realm.locks ?? null;
  return detectLocksPort();
}

export function resolveBroadcastChannel(
  realm: ClientRealmPort | undefined,
  channelName: string | null,
): AuthBroadcastChannelPort | null {
  if (realm !== undefined && realm.broadcastChannel !== undefined) return realm.broadcastChannel;
  if (channelName === null || channelName === '') return null;
  const factory = realm?.createBroadcastChannel ?? defaultBroadcastChannelFactory();
  if (factory === null) return null;
  try {
    const channel = factory(channelName);
    channel?.unref?.();
    return channel;
  } catch {
    return null;
  }
}
