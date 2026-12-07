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

import { createHash, scrypt, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Context, MiddlewareHandler } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { sign, verify } from 'hono/jwt';
import { HttpError } from './http.ts';
import { openWebDatabase, type WebDatabase } from './state/sqlite-db.ts';

export const ACCESS_COOKIE_NAME = 'dirijen_at';
export const REFRESH_COOKIE_NAME = 'dirijen_rt';

const REFRESH_PREFIX = 'drj_rt_';
const JWT_ISSUER = 'dirijen-web';
const JWT_AUDIENCE = 'dirijen-web';
const SCRYPT_KEY_BYTES = 64;
const SCRYPT_OPTS = { N: 16384, r: 8, p: 1 } as const;
const MAX_PREVIOUS_HASHES_PER_FAMILY = 32;
const MAX_ACTIVE_FAMILIES = 100;

export const PUBLIC_AUTH_PATHS = new Set<string>([
  '/api/auth/status',
  '/api/auth/login',
  '/api/auth/refresh',
  '/api/auth/logout',
]);

export type TokenDelivery = 'cookie' | 'json';

export interface ConnInfo {
  readonly remoteAddress?: string;
  readonly encrypted?: boolean;
}

export type ConnInfoResolver = (c: Context) => ConnInfo;

export interface PasswordHasher {
  readonly saltBytes: number;
  hash(password: string, salt: Uint8Array): Promise<Uint8Array>;
  verify(password: string, salt: Uint8Array, expectedDigest: Uint8Array): Promise<boolean>;
}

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

interface RefreshFamilyRecord {
  readonly id: string;
  readonly transport: TokenDelivery;
  currentTokenHash: string;
  previousTokenHashes: string[];
  readonly createdAt: number;
  readonly absoluteExpiresAt: number;
  expiresAt: number;
  lastUsedAt: number;
}

interface PersistedAuthState {
  version: 1;
  jwtSecret: string;
  families: RefreshFamilyRecord[];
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

interface RateBucket {
  failures: number[];
  lockedUntil: number;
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

function randomTokenBytes(byteLength: number): Uint8Array {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return bytes;
}

function randomBase64Url(byteLength: number): string {
  return Buffer.from(randomTokenBytes(byteLength)).toString('base64url');
}

function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function hashPasswordAsync(password: string, salt: Uint8Array): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, SCRYPT_KEY_BYTES, SCRYPT_OPTS, (error, derivedKey) => {
      if (error) reject(error);
      else resolve(derivedKey);
    });
  });
}

export function createScryptPasswordHasher(): PasswordHasher {
  return {
    saltBytes: 16,
    hash: hashPasswordAsync,
    async verify(candidate: string, salt: Uint8Array, expectedDigest: Uint8Array): Promise<boolean> {
      if (candidate.length === 0 || candidate.length > 4096) return false;
      const candidateDigest = await hashPasswordAsync(candidate, salt);
      if (candidateDigest.length !== expectedDigest.length) return false;
      return timingSafeEqual(candidateDigest, expectedDigest);
    },
  };
}

export function createWebConnInfoResolver(): ConnInfoResolver {
  return (c: Context): ConnInfo => {
    const bindings = c.env as
      | {
          remoteAddress?: string;
          encrypted?: boolean;
          server?: { incoming?: { socket?: { remoteAddress?: string; encrypted?: boolean } } };
          incoming?: { socket?: { remoteAddress?: string; encrypted?: boolean } };
        }
      | undefined;

    const incomingSocket = bindings?.incoming?.socket ?? bindings?.server?.incoming?.socket;
    const remoteAddress = bindings?.remoteAddress ?? incomingSocket?.remoteAddress;
    const encrypted = bindings?.encrypted ?? incomingSocket?.encrypted;

    return {
      ...(remoteAddress !== undefined ? { remoteAddress } : {}),
      ...(encrypted !== undefined ? { encrypted } : {}),
    };
  };
}

function extractBearerToken(authHeader: string | undefined): string | null {
  if (!authHeader) return null;
  const match = /^Bearer\s+([^\s]+)$/i.exec(authHeader.trim());
  return match?.[1] ?? null;
}

function firstHeaderToken(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const first = raw.split(',')[0]?.trim();
  return first && first !== '' ? first : undefined;
}

class AuthStatePersistence {
  private readonly stateDir: string | undefined;
  private readonly injectedDb: WebDatabase | undefined;
  private webDb: WebDatabase | null = null;

  constructor(stateDir?: string, injectedDb?: WebDatabase) {
    this.stateDir = stateDir;
    this.injectedDb = injectedDb;
  }

  private async ensureDb(): Promise<WebDatabase> {
    if (!this.webDb) {
      this.webDb = this.injectedDb ?? (await openWebDatabase(this.stateDir, true));
    }
    return this.webDb;
  }

  async loadOrInit(): Promise<PersistedAuthState> {
    if (!this.stateDir && !this.injectedDb) {
      return {
        version: 1,
        jwtSecret: randomBase64Url(32),
        families: [],
      };
    }

    const { db } = await this.ensureDb();
    const cfg = db.prepare('SELECT jwt_secret FROM auth_config WHERE id = 1').get() as
      | { jwt_secret: string }
      | undefined;

    if (cfg && typeof cfg.jwt_secret === 'string' && cfg.jwt_secret.length >= 32) {
      const rows = db.prepare('SELECT * FROM auth_families').all() as Array<{
        id: string;
        transport: TokenDelivery;
        current_token_hash: string;
        previous_token_hashes_json: string;
        created_at: number;
        absolute_expires_at: number;
        expires_at: number;
        last_used_at: number;
      }>;
      const families: RefreshFamilyRecord[] = [];
      for (const row of rows) {
        let prevHashes: string[] = [];
        try {
          const parsed = JSON.parse(row.previous_token_hashes_json) as unknown;
          if (Array.isArray(parsed)) prevHashes = parsed.filter((x): x is string => typeof x === 'string');
        } catch {
          prevHashes = [];
        }
        const record: RefreshFamilyRecord = {
          id: row.id,
          transport: row.transport,
          currentTokenHash: row.current_token_hash,
          previousTokenHashes: prevHashes,
          createdAt: row.created_at,
          absoluteExpiresAt: row.absolute_expires_at,
          expiresAt: row.expires_at,
          lastUsedAt: row.last_used_at,
        };
        if (isValidFamilyRecord(record)) families.push(record);
      }
      return {
        version: 1,
        jwtSecret: cfg.jwt_secret,
        families,
      };
    }

    // One-time import from legacy `auth-state.json` when SQLite auth tables are fresh.
    if (this.stateDir) {
      try {
        const raw = await readFile(join(this.stateDir, 'auth-state.json'), 'utf8');
        const parsed = JSON.parse(raw) as Partial<PersistedAuthState>;
        if (
          parsed.version === 1 &&
          typeof parsed.jwtSecret === 'string' &&
          parsed.jwtSecret.length >= 32 &&
          Array.isArray(parsed.families)
        ) {
          const imported: PersistedAuthState = {
            version: 1,
            jwtSecret: parsed.jwtSecret,
            families: parsed.families.filter(isValidFamilyRecord),
          };
          await this.save(imported);
          return imported;
        }
      } catch {
        // No legacy auth state; initialize fresh keys.
      }
    }

    const initial: PersistedAuthState = {
      version: 1,
      jwtSecret: randomBase64Url(32),
      families: [],
    };
    await this.save(initial);
    return initial;
  }

  async save(state: PersistedAuthState): Promise<void> {
    if (!this.stateDir && !this.injectedDb) return;
    const { db } = await this.ensureDb();
    db.exec('BEGIN IMMEDIATE;');
    try {
      db.prepare('INSERT OR REPLACE INTO auth_config (id, jwt_secret, updated_at) VALUES (1, ?, ?)').run(
        state.jwtSecret,
        Date.now(),
      );
      db.prepare('DELETE FROM auth_families').run();
      const insertFamily = db.prepare(
        `INSERT INTO auth_families (
          id, transport, current_token_hash, previous_token_hashes_json,
          created_at, absolute_expires_at, expires_at, last_used_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const family of state.families) {
        insertFamily.run(
          family.id,
          family.transport,
          family.currentTokenHash,
          JSON.stringify(family.previousTokenHashes),
          family.createdAt,
          family.absoluteExpiresAt,
          family.expiresAt,
          family.lastUsedAt,
        );
      }
      db.exec('COMMIT;');
    } catch (error) {
      db.exec('ROLLBACK;');
      throw error;
    }
  }

  async close(): Promise<void> {
    if (this.webDb && !this.injectedDb) {
      await this.webDb.close();
      this.webDb = null;
    }
  }
}

function isValidFamilyRecord(item: unknown): item is RefreshFamilyRecord {
  if (typeof item !== 'object' || item === null) return false;
  const r = item as Record<string, unknown>;
  return (
    typeof r.id === 'string' &&
    (r.transport === 'cookie' || r.transport === 'json') &&
    typeof r.currentTokenHash === 'string' &&
    Array.isArray(r.previousTokenHashes) &&
    r.previousTokenHashes.every((entry) => typeof entry === 'string') &&
    typeof r.createdAt === 'number' &&
    typeof r.absoluteExpiresAt === 'number' &&
    typeof r.expiresAt === 'number' &&
    typeof r.lastUsedAt === 'number'
  );
}

class LoginRateLimiter {
  private readonly perIp = new Map<string, RateBucket>();
  private readonly globalBucket: RateBucket = { failures: [], lockedUntil: 0 };
  private readonly maxPerIp: number;
  private readonly maxGlobal: number;
  private readonly windowMs: number;
  private readonly lockoutMs: number;

  constructor(opts: {
    maxPerIp: number;
    maxGlobal: number;
    windowMs: number;
    lockoutMs: number;
  }) {
    this.maxPerIp = opts.maxPerIp;
    this.maxGlobal = opts.maxGlobal;
    this.windowMs = opts.windowMs;
    this.lockoutMs = opts.lockoutMs;
  }

  private prune(bucket: RateBucket, now: number): void {
    const cutoff = now - this.windowMs;
    if (bucket.failures.length > 0) {
      bucket.failures = bucket.failures.filter((ts) => ts > cutoff);
    }
    if (bucket.lockedUntil > 0 && bucket.lockedUntil <= now) {
      bucket.lockedUntil = 0;
    }
  }

  checkAllowed(
    clientIp: string,
    now = Date.now(),
  ): { allowed: true } | { allowed: false; retryAfterSeconds: number } {
    this.prune(this.globalBucket, now);
    if (this.globalBucket.lockedUntil > now) {
      return {
        allowed: false,
        retryAfterSeconds: Math.max(1, Math.ceil((this.globalBucket.lockedUntil - now) / 1000)),
      };
    }

    const bucket = this.perIp.get(clientIp);
    if (bucket) {
      this.prune(bucket, now);
      if (bucket.lockedUntil > now) {
        return {
          allowed: false,
          retryAfterSeconds: Math.max(1, Math.ceil((bucket.lockedUntil - now) / 1000)),
        };
      }
      if (bucket.failures.length === 0) {
        this.perIp.delete(clientIp);
      }
    }

    return { allowed: true };
  }

  recordFailure(clientIp: string, now = Date.now()): void {
    this.prune(this.globalBucket, now);
    this.globalBucket.failures.push(now);
    if (this.globalBucket.failures.length >= this.maxGlobal) {
      this.globalBucket.lockedUntil = now + this.lockoutMs;
    }

    const bucket = this.perIp.get(clientIp) ?? { failures: [], lockedUntil: 0 };
    this.prune(bucket, now);
    bucket.failures.push(now);
    if (bucket.failures.length >= this.maxPerIp) {
      bucket.lockedUntil = now + this.lockoutMs;
    }
    this.perIp.set(clientIp, bucket);

    // Keep rate-limit map bounded under IP-flooding probes.
    if (this.perIp.size > 1000) {
      for (const [ip, candidate] of this.perIp) {
        this.prune(candidate, now);
        if (candidate.failures.length === 0 && candidate.lockedUntil <= now) {
          this.perIp.delete(ip);
        }
        if (this.perIp.size <= 500) break;
      }
    }
  }

  recordSuccess(clientIp: string): void {
    this.perIp.delete(clientIp);
  }
}

export function createDisabledAuthService(trustProxy = false): AuthService {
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
    enforceSameOrigin() {},
    setAuthCookies() {},
    clearAuthCookies() {},
    middleware() {
      return async (_c, next) => {
        await next();
      };
    },
    async close() {},
  };
}

export async function createAuthService(options: AuthOptions = {}): Promise<AuthService> {
  if (options.enabled === false) {
    return createDisabledAuthService(Boolean(options.trustProxy));
  }

  const password = options.password;
  if (typeof password !== 'string' || password.trim() === '') {
    throw new Error(
      'authentication requires a non-empty passphrase (--password <secret> or DIRIJEN_WEB_PASSWORD)',
    );
  }

  const trustProxy = Boolean(options.trustProxy);
  const accessTtlSeconds = Math.max(1, Math.floor(options.accessTtlSeconds ?? 15 * 60));
  const refreshTtlSeconds = Math.max(1, Math.floor(options.refreshTtlSeconds ?? 7 * 24 * 60 * 60));
  const maxSessionSeconds = Math.max(
    refreshTtlSeconds,
    Math.floor(options.maxSessionSeconds ?? 30 * 24 * 60 * 60),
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
    maxPerIp: Math.max(1, options.maxFailedAttemptsPerIp ?? 10),
    maxGlobal: Math.max(1, options.maxFailedAttemptsGlobal ?? 30),
    windowMs: Math.max(1000, options.rateLimitWindowMs ?? 60_000),
    lockoutMs: Math.max(1000, options.lockoutMs ?? 60_000),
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

  const clientIpOf = (c: Context): string => {
    if (trustProxy) {
      const cfIp = firstHeaderToken(c.req.header('cf-connecting-ip'));
      if (cfIp) return cfIp;
      const realIp = firstHeaderToken(c.req.header('x-real-ip'));
      if (realIp) return realIp;
      const forwardedFor = firstHeaderToken(c.req.header('x-forwarded-for'));
      if (forwardedFor) return forwardedFor;
    }
    const info = resolveConnInfo(c);
    if (info.remoteAddress) return info.remoteAddress;
    return 'unknown';
  };

  const isSecureRequest = (c: Context): boolean => {
    if (trustProxy) {
      const xfProto = firstHeaderToken(c.req.header('x-forwarded-proto'))?.toLowerCase();
      if (xfProto === 'https') return true;
      if (xfProto === 'http') return false;
    }
    const info = resolveConnInfo(c);
    if (info.encrypted === true) return true;
    try {
      return new URL(c.req.url).protocol === 'https:';
    } catch {
      return false;
    }
  };

  const expectedOriginsForRequest = (c: Context): Set<string> => {
    const origins = new Set<string>();
    const scheme = isSecureRequest(c) ? 'https' : 'http';
    const hostHeader = firstHeaderToken(c.req.header('host'));
    if (hostHeader) origins.add(`${scheme}://${hostHeader}`);
    if (trustProxy) {
      const xfHost = firstHeaderToken(c.req.header('x-forwarded-host'));
      if (xfHost) origins.add(`${scheme}://${xfHost}`);
    }
    try {
      origins.add(new URL(c.req.url).origin);
    } catch {
      // Ignore malformed request URL.
    }
    return origins;
  };

  const enforceSameOrigin = (c: Context, opts: { requireHeader?: boolean } = {}): void => {
    const secFetchSite = c.req.header('sec-fetch-site')?.trim().toLowerCase();
    if (secFetchSite !== undefined) {
      if (secFetchSite !== 'same-origin') {
        throw new HttpError(403, 'CSRF_REJECTED', 'cross-origin cookie request rejected');
      }
      return;
    }

    const originHeader = c.req.header('origin')?.trim();
    if (originHeader !== undefined) {
      let parsedOrigin: string;
      try {
        parsedOrigin = new URL(originHeader).origin;
      } catch {
        throw new HttpError(403, 'CSRF_REJECTED', 'invalid request origin');
      }
      if (!expectedOriginsForRequest(c).has(parsedOrigin)) {
        throw new HttpError(403, 'CSRF_REJECTED', 'cross-origin request rejected');
      }
      return;
    }

    if (opts.requireHeader) {
      throw new HttpError(403, 'CSRF_REJECTED', 'same-origin header is required for cookie authentication');
    }
  };

  const setAuthCookies = (c: Context, issued: IssuedAuthSession): void => {
    const secure = isSecureRequest(c);
    setCookie(c, ACCESS_COOKIE_NAME, issued.accessToken, {
      httpOnly: true,
      sameSite: 'Lax',
      secure,
      path: '/api',
      maxAge: accessTtlSeconds,
    });
    setCookie(c, REFRESH_COOKIE_NAME, issued.refreshToken, {
      httpOnly: true,
      sameSite: 'Strict',
      secure,
      path: '/api/auth',
      maxAge: refreshTtlSeconds,
    });
  };

  const clearAuthCookies = (c: Context): void => {
    const secure = isSecureRequest(c);
    deleteCookie(c, ACCESS_COOKIE_NAME, { path: '/api', httpOnly: true, sameSite: 'Lax', secure });
    deleteCookie(c, REFRESH_COOKIE_NAME, { path: '/api/auth', httpOnly: true, sameSite: 'Strict', secure });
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
        payload.sub !== 'owner' ||
        payload.tokenType !== 'access' ||
        typeof payload.sid !== 'string' ||
        typeof payload.jti !== 'string' ||
        typeof payload.exp !== 'number'
      ) {
        return null;
      }
      const family = families.get(payload.sid);
      const now = Date.now();
      if (!family || family.expiresAt <= now || family.absoluteExpiresAt <= now) {
        return null;
      }
      return {
        familyId: payload.sid,
        jti: payload.jti,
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
      const check = rateLimiter.checkAllowed(clientIp);
      if (!check.allowed) {
        throw new HttpError(
          429,
          'RATE_LIMITED',
          `too many failed login attempts; retry after ${check.retryAfterSeconds}s`,
          `Retry after ${check.retryAfterSeconds} seconds`,
          { 'retry-after': String(check.retryAfterSeconds) },
        );
      }

      const ok = await passwordHasher.verify(candidate, passwordSalt, expectedDigest);
      if (!ok) {
        rateLimiter.recordFailure(clientIp);
        throw new HttpError(401, 'AUTH_INVALID_CREDENTIALS', 'invalid passphrase');
      }

      rateLimiter.recordSuccess(clientIp);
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
        const method = c.req.method.toUpperCase();
        if (authed.via === 'cookie' && method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') {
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
