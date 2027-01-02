/**
 * Authentication & session-security subsystem for `@dirijen/web`.
 *
 * Designed for safe internet exposure behind HTTPS / reverse proxies as well
 * as local loopback development:
 *   - Fail-closed by default (passphrase required unless `--no-auth` on loopback)
 *   - Scrypt password verification (`node:crypto`) + constant-time compare
 *   - Short-lived HS256 JWT access tokens (`hono/jwt`) + immediate family revocation
 *   - Long-lived 256-bit opaque refresh tokens stored SHA-256 hashed on disk,
 *     with single-use rotation and whole-family revocation on reuse detection
 *   - Dual transport: strict `HttpOnly` cookies (`SameSite=Strict` refresh cookie
 *     on `/api/auth`, `SameSite=Lax` access cookie on `/api`) for browsers, and
 *     explicit JSON/Bearer mode for non-browser API clients (no URL query tokens)
 *   - Per-IP + global sliding-window login rate limiting (`429 RATE_LIMITED`)
 *   - Same-origin / `Sec-Fetch-Site` CSRF guard for cookie-authenticated mutations
 */

import {
  DEFAULT_WEB_AUTH_ACCESS_TTL_SECONDS,
  DEFAULT_WEB_AUTH_LOCKOUT_MS,
  DEFAULT_WEB_AUTH_MAX_FAILED_ATTEMPTS_GLOBAL,
  DEFAULT_WEB_AUTH_MAX_FAILED_ATTEMPTS_PER_IP,
  DEFAULT_WEB_AUTH_MAX_SESSION_SECONDS,
  DEFAULT_WEB_AUTH_RATE_LIMIT_WINDOW_MS,
  DEFAULT_WEB_AUTH_REFRESH_TTL_SECONDS,
} from '@dirijen/platform/timeouts';
import type { Context, MiddlewareHandler } from 'hono';
import { getCookie } from 'hono/cookie';
import { sign, verify } from 'hono/jwt';
import {
  createScryptPasswordHasher,
  type PasswordHasher,
  randomBase64Url,
  randomTokenBytes,
  sha256Hex,
} from './auth/crypto.ts';
import {
  ACCESS_COOKIE_NAME,
  type ConnInfo,
  type ConnInfoResolver,
  createAuthRequestHelpers,
  createWebConnInfoResolver,
  extractBearerToken,
  isSafeMethod,
  REFRESH_COOKIE_NAME,
} from './auth/http-helpers.ts';
import { createHostGuard } from './auth/loopback-guard.ts';
import { LoginRateLimiter } from './auth/rate-limiter.ts';
import { AuthStatePersistence, type RefreshFamilyRecord, type TokenDelivery } from './auth/store.ts';
import { HttpError } from './http.ts';
import type { WebDatabase } from './state/sqlite-db.ts';

export type { ConnInfo, ConnInfoResolver, PasswordHasher, TokenDelivery };
export { ACCESS_COOKIE_NAME, createScryptPasswordHasher, createWebConnInfoResolver, REFRESH_COOKIE_NAME };

const REFRESH_PREFIX = 'drj_rt_';
const JWT_ISSUER = 'dirijen-web';
const JWT_AUDIENCE = 'dirijen-web';
const MAX_PREVIOUS_HASHES_PER_FAMILY = 32;
const MAX_ACTIVE_FAMILIES = 100;

export const PUBLIC_AUTH_PATHS = new Set<string>([
  '/api/auth/status',
  '/api/auth/login',
  '/api/auth/refresh',
  '/api/auth/logout',
]);

export interface AuthOptions {
  /** Set `false` only for explicit `--no-auth` local loopback usage. */
  readonly enabled?: boolean;
  /** Required when `enabled !== false`. Verified via `passwordHasher` (scrypt by default). */
  readonly password?: string;
  /** Persistence directory for `dirijen.db` (`auth_config` & `auth_families`). */
  readonly stateDir?: string;
  /** Optional shared SQLite database handle managed by the caller. */
  readonly webDb?: WebDatabase;
  /** Trust `X-Forwarded-Proto`, `X-Forwarded-Host`, and `X-Forwarded-For` from reverse proxy. */
  readonly trustProxy?: boolean;
  /** Extra `Host` names accepted when auth is disabled (loopback names are always accepted). */
  readonly allowedHosts?: readonly string[];
  /** Optional connection metadata resolver overriding the default Node/Hono lookup. */
  readonly resolveConnInfo?: ConnInfoResolver;
  /** Optional password KDF port overriding the default scrypt hasher. */
  readonly passwordHasher?: PasswordHasher;
  /** Short-lived access token lifetime in seconds (default: 900 = 15 min). */
  readonly accessTtlSeconds?: number;
  /** Refresh token sliding lifetime in seconds (default: 604800 = 7 days). */
  readonly refreshTtlSeconds?: number;
  /** Hard upper bound on a login session family in seconds (default: 2592000 = 30 days). */
  readonly maxSessionSeconds?: number;
  /** Failed attempts per IP before throttling/lockout (default: 10). */
  readonly maxFailedAttemptsPerIp?: number;
  /** Global failed attempts across all IPs before throttling (default: 30). */
  readonly maxFailedAttemptsGlobal?: number;
  /** Sliding window size in ms for failed-attempt counting (default: 60_000). */
  readonly rateLimitWindowMs?: number;
  /** Lockout duration in ms once limit is reached (default: 60_000). */
  readonly lockoutMs?: number;
}

export interface IssuedAuthSession {
  readonly delivery: TokenDelivery;
  readonly familyId: string;
  readonly accessToken: string;
  readonly expiresAt: number;
  readonly expiresInSeconds: number;
  readonly refreshToken: string;
  readonly refreshExpiresAt: number;
}

export interface VerifiedAccessClaims {
  readonly familyId: string;
  readonly jti: string;
  readonly expiresAt: number;
}

export interface AuthenticatedContext {
  readonly via: 'bearer' | 'cookie';
  readonly claims: VerifiedAccessClaims;
}

export interface AuthService {
  readonly enabled: boolean;
  readonly trustProxy: boolean;
  readonly accessTtlSeconds: number;
  readonly refreshTtlSeconds: number;
  login(params: { password: string; delivery: TokenDelivery; clientIp: string }): Promise<IssuedAuthSession>;
  refresh(params: {
    refreshToken: string;
    delivery: TokenDelivery;
    clientIp: string;
  }): Promise<IssuedAuthSession>;
  logout(params: { refreshToken?: string; familyId?: string }): Promise<void>;
  authenticateRequest(c: Context): Promise<AuthenticatedContext | null>;
  isSecureRequest(c: Context): boolean;
  clientIpOf(c: Context): string;
  enforceSameOrigin(c: Context, opts?: { requireHeader?: boolean }): void;
  setAuthCookies(c: Context, issued: IssuedAuthSession): void;
  clearAuthCookies(c: Context): void;
  middleware(): MiddlewareHandler;
  close(): Promise<void>;
}

/**
 * No credentials are checked, but requests are still vetted: the `Host` must be
 * allowed and browser mutations must be same-origin.
 */
export function createDisabledAuthService(
  options: Pick<AuthOptions, 'trustProxy' | 'allowedHosts'> = {},
): AuthService {
  const trustProxy = Boolean(options.trustProxy);
  const assertAllowedHost = createHostGuard(options.allowedHosts);
  const { enforceSameOrigin } = createAuthRequestHelpers({
    trustProxy,
    resolveConnInfo: createWebConnInfoResolver(),
    accessTtlSeconds: 0,
    refreshTtlSeconds: 0,
  });
  const unauthenticatedError = () =>
    new HttpError(400, 'AUTH_DISABLED', 'authentication is disabled on this server');
  return {
    enabled: false,
    trustProxy,
    accessTtlSeconds: 0,
    refreshTtlSeconds: 0,
    async login() {
      throw unauthenticatedError();
    },
    async refresh() {
      throw unauthenticatedError();
    },
    async logout() {},
    async authenticateRequest() {
      return null;
    },
    isSecureRequest() {
      return false;
    },
    clientIpOf() {
      return '127.0.0.1';
    },
    // No cookies exist, so a missing header (non-browser client) is never required.
    enforceSameOrigin: (c) => enforceSameOrigin(c),
    setAuthCookies() {},
    clearAuthCookies() {},
    middleware() {
      return async (c, next) => {
        assertAllowedHost(c);
        if (!isSafeMethod(c.req.method)) enforceSameOrigin(c);
        await next();
      };
    },
    async close() {},
  };
}

export async function createAuthService(options: AuthOptions = {}): Promise<AuthService> {
  if (options.enabled === false) {
    return createDisabledAuthService(options);
  }

  const password = options.password;
  if (typeof password !== 'string' || password.trim() === '') {
    throw new Error(
      'authentication requires a non-empty passphrase (--password <secret> or DIRIJEN_WEB_PASSWORD)',
    );
  }

  const trustProxy = Boolean(options.trustProxy);
  const accessTtlSeconds = Math.max(
    1,
    Math.floor(options.accessTtlSeconds ?? DEFAULT_WEB_AUTH_ACCESS_TTL_SECONDS),
  );
  const refreshTtlSeconds = Math.max(
    1,
    Math.floor(options.refreshTtlSeconds ?? DEFAULT_WEB_AUTH_REFRESH_TTL_SECONDS),
  );
  const maxSessionSeconds = Math.max(
    refreshTtlSeconds,
    Math.floor(options.maxSessionSeconds ?? DEFAULT_WEB_AUTH_MAX_SESSION_SECONDS),
  );

  const passwordHasher = options.passwordHasher ?? createScryptPasswordHasher();
  const resolveConnInfo = options.resolveConnInfo ?? createWebConnInfoResolver();
  const passwordSalt = randomTokenBytes(passwordHasher.saltBytes);
  const expectedDigest = await passwordHasher.hash(password, passwordSalt);

  const persistence = new AuthStatePersistence(options.stateDir, options.webDb);
  const persisted = await persistence.loadOrInit();
  const jwtSecret = persisted.jwtSecret;
  const families = new Map<string, RefreshFamilyRecord>();
  const nowInit = Date.now();
  for (const family of persisted.families) {
    if (family.expiresAt > nowInit && family.absoluteExpiresAt > nowInit) {
      families.set(family.id, family);
    }
  }

  const rateLimiter = new LoginRateLimiter({
    maxPerIp: Math.max(1, options.maxFailedAttemptsPerIp ?? DEFAULT_WEB_AUTH_MAX_FAILED_ATTEMPTS_PER_IP),
    maxGlobal: Math.max(1, options.maxFailedAttemptsGlobal ?? DEFAULT_WEB_AUTH_MAX_FAILED_ATTEMPTS_GLOBAL),
    windowMs: Math.max(1000, options.rateLimitWindowMs ?? DEFAULT_WEB_AUTH_RATE_LIMIT_WINDOW_MS),
    lockoutMs: Math.max(1000, options.lockoutMs ?? DEFAULT_WEB_AUTH_LOCKOUT_MS),
  });

  const { clientIpOf, isSecureRequest, enforceSameOrigin, setAuthCookies, clearAuthCookies } =
    createAuthRequestHelpers({
      trustProxy,
      resolveConnInfo,
      accessTtlSeconds,
      refreshTtlSeconds,
    });

  const pruneExpiredFamilies = (now: number): void => {
    for (const [id, record] of families) {
      if (record.expiresAt <= now || record.absoluteExpiresAt <= now) {
        families.delete(id);
      }
    }
    while (families.size > MAX_ACTIVE_FAMILIES) {
      const oldest = [...families.values()].sort((a, b) => a.lastUsedAt - b.lastUsedAt)[0];
      if (!oldest) break;
      families.delete(oldest.id);
    }
  };

  const persistState = (): Promise<void> =>
    persistence.save({
      version: 1,
      jwtSecret,
      families: [...families.values()],
    });

  const signAccessTokenForFamily = async (
    familyId: string,
  ): Promise<{ accessToken: string; expiresAt: number }> => {
    const iat = Math.floor(Date.now() / 1000);
    const exp = iat + accessTtlSeconds;
    const accessToken = await sign(
      {
        sub: 'owner',
        sid: familyId,
        jti: crypto.randomUUID(),
        tokenType: 'access',
        iss: JWT_ISSUER,
        aud: JWT_AUDIENCE,
        iat,
        nbf: iat,
        exp,
      },
      jwtSecret,
      'HS256',
    );
    return { accessToken, expiresAt: exp * 1000 };
  };

  const verifyAccessToken = async (token: string): Promise<VerifiedAccessClaims | null> => {
    try {
      const payload = await verify(token, jwtSecret, {
        alg: 'HS256',
        typ: 'JWT',
        iss: JWT_ISSUER,
        aud: JWT_AUDIENCE,
        exp: true,
        nbf: true,
        iat: true,
      });
      if (
        payload['sub'] !== 'owner' ||
        payload['tokenType'] !== 'access' ||
        typeof payload['sid'] !== 'string' ||
        typeof payload['jti'] !== 'string' ||
        typeof payload.exp !== 'number'
      ) {
        return null;
      }
      const family = families.get(payload['sid']);
      const now = Date.now();
      if (!family || family.expiresAt <= now || family.absoluteExpiresAt <= now) {
        return null;
      }
      return {
        familyId: payload['sid'],
        jti: payload['jti'],
        expiresAt: payload.exp * 1000,
      };
    } catch {
      return null;
    }
  };

  const authenticateRequest = async (c: Context): Promise<AuthenticatedContext | null> => {
    const bearer = extractBearerToken(c.req.header('authorization'));
    if (bearer !== null) {
      const claims = await verifyAccessToken(bearer);
      return claims ? { via: 'bearer', claims } : null;
    }

    const accessCookie = getCookie(c, ACCESS_COOKIE_NAME);
    if (accessCookie) {
      const claims = await verifyAccessToken(accessCookie);
      return claims ? { via: 'cookie', claims } : null;
    }

    return null;
  };

  const findFamilyByTokenHash = (
    tokenHash: string,
  ): { family: RefreshFamilyRecord; match: 'current' | 'reused' } | null => {
    for (const family of families.values()) {
      if (family.currentTokenHash === tokenHash) return { family, match: 'current' };
      if (family.previousTokenHashes.includes(tokenHash)) return { family, match: 'reused' };
    }
    return null;
  };

  return {
    enabled: true,
    trustProxy,
    accessTtlSeconds,
    refreshTtlSeconds,
    clientIpOf,
    isSecureRequest,
    enforceSameOrigin,
    setAuthCookies,
    clearAuthCookies,
    authenticateRequest,

    async login({ password: candidate, delivery, clientIp }) {
      // Taken before the first await: a burst must not outrun the limit.
      const attempt = rateLimiter.beginAttempt(clientIp);
      if (!attempt.allowed) {
        throw new HttpError(
          429,
          'RATE_LIMITED',
          `too many failed login attempts; retry after ${attempt.retryAfterSeconds}s`,
          `Retry after ${attempt.retryAfterSeconds} seconds`,
          { 'retry-after': String(attempt.retryAfterSeconds) },
        );
      }

      try {
        const ok = await passwordHasher.verify(candidate, passwordSalt, expectedDigest);
        if (!ok) {
          attempt.fail();
          throw new HttpError(401, 'AUTH_INVALID_CREDENTIALS', 'invalid passphrase');
        }
        attempt.succeed();
      } finally {
        attempt.release();
      }
      const now = Date.now();
      pruneExpiredFamilies(now);

      const familyId = crypto.randomUUID();
      const refreshToken = `${REFRESH_PREFIX}${randomBase64Url(32)}`;
      const absoluteExpiresAt = now + maxSessionSeconds * 1000;
      const refreshExpiresAt = Math.min(now + refreshTtlSeconds * 1000, absoluteExpiresAt);

      families.set(familyId, {
        id: familyId,
        transport: delivery,
        currentTokenHash: sha256Hex(refreshToken),
        previousTokenHashes: [],
        createdAt: now,
        absoluteExpiresAt,
        expiresAt: refreshExpiresAt,
        lastUsedAt: now,
      });

      await persistState();
      const { accessToken, expiresAt } = await signAccessTokenForFamily(familyId);
      return {
        delivery,
        familyId,
        accessToken,
        expiresAt,
        expiresInSeconds: accessTtlSeconds,
        refreshToken,
        refreshExpiresAt,
      };
    },

    async refresh({ refreshToken, delivery, clientIp }) {
      const check = rateLimiter.checkAllowed(clientIp);
      if (!check.allowed) {
        throw new HttpError(
          429,
          'RATE_LIMITED',
          `too many authentication attempts; retry after ${check.retryAfterSeconds}s`,
          `Retry after ${check.retryAfterSeconds} seconds`,
          { 'retry-after': String(check.retryAfterSeconds) },
        );
      }

      if (!refreshToken.startsWith(REFRESH_PREFIX) || refreshToken.length < 32) {
        rateLimiter.recordFailure(clientIp);
        throw new HttpError(401, 'AUTH_INVALID_REFRESH', 'invalid refresh token');
      }

      const tokenHash = sha256Hex(refreshToken);
      const found = findFamilyByTokenHash(tokenHash);
      if (!found) {
        rateLimiter.recordFailure(clientIp);
        throw new HttpError(401, 'AUTH_INVALID_REFRESH', 'refresh token is unknown or revoked');
      }

      const { family, match } = found;
      if (match === 'reused') {
        // Replay of an already-rotated token compromises the entire session family.
        families.delete(family.id);
        await persistState();
        throw new HttpError(
          401,
          'AUTH_REFRESH_REUSED',
          'refresh token reuse detected; session has been revoked',
        );
      }

      if (family.transport !== delivery) {
        rateLimiter.recordFailure(clientIp);
        throw new HttpError(401, 'AUTH_INVALID_REFRESH', 'refresh token transport mismatch');
      }

      const now = Date.now();
      if (now >= family.expiresAt || now >= family.absoluteExpiresAt) {
        families.delete(family.id);
        await persistState();
        throw new HttpError(401, 'AUTH_REFRESH_EXPIRED', 'refresh token expired');
      }

      // Synchronously advance rotation state before awaiting I/O so concurrent
      // duplicate requests using the same refresh token cannot both succeed.
      const nextRefreshToken = `${REFRESH_PREFIX}${randomBase64Url(32)}`;
      const nextExpiresAt = Math.min(now + refreshTtlSeconds * 1000, family.absoluteExpiresAt);
      family.previousTokenHashes.push(tokenHash);
      if (family.previousTokenHashes.length > MAX_PREVIOUS_HASHES_PER_FAMILY) {
        family.previousTokenHashes.splice(
          0,
          family.previousTokenHashes.length - MAX_PREVIOUS_HASHES_PER_FAMILY,
        );
      }
      family.currentTokenHash = sha256Hex(nextRefreshToken);
      family.expiresAt = nextExpiresAt;
      family.lastUsedAt = now;

      rateLimiter.recordSuccess(clientIp);
      await persistState();

      const { accessToken, expiresAt } = await signAccessTokenForFamily(family.id);
      return {
        delivery,
        familyId: family.id,
        accessToken,
        expiresAt,
        expiresInSeconds: accessTtlSeconds,
        refreshToken: nextRefreshToken,
        refreshExpiresAt: nextExpiresAt,
      };
    },

    async logout({ refreshToken, familyId }) {
      let changed = false;
      if (familyId && families.delete(familyId)) {
        changed = true;
      }
      if (refreshToken) {
        const found = findFamilyByTokenHash(sha256Hex(refreshToken));
        if (found && families.delete(found.family.id)) {
          changed = true;
        }
      }
      if (changed) {
        await persistState();
      }
    },

    middleware(): MiddlewareHandler {
      return async (c, next) => {
        if (PUBLIC_AUTH_PATHS.has(c.req.path)) {
          await next();
          return;
        }

        const authed = await authenticateRequest(c);
        if (!authed) {
          throw new HttpError(401, 'UNAUTHORIZED', 'authentication is required on this host');
        }

        // Cookie-authenticated mutations require same-origin CSRF verification.
        if (authed.via === 'cookie' && !isSafeMethod(c.req.method)) {
          enforceSameOrigin(c, { requireHeader: true });
        }

        c.set('auth', authed);
        await next();
      };
    },

    async close() {
      await persistence.close();
    },
  };
}
