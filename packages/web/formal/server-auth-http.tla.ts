/**
 * DIRECT + MODELED — exercises `packages/web/src/server/auth/http-helpers.ts`:
 * `extractBearerToken`, `createWebConnInfoResolver`, and the cookie/CSRF/IP/
 * secure-request helpers from `createAuthRequestHelpers`. Hono/cookie is loaded
 * through production and only a minimal `Context` view is supplied (headers
 * map, URL, env bindings, and a Set-Cookie collector). TLA-ts leaves out the
 * host `URL` constructor, so branches that call `new URL(...)` (Origin parsing,
 * URL-origin derivation and https-URL scheme detection) are replicated as a
 * small fixture-checked model in the same actions and marked `_modeled`.
 *
 * State: `lastCase` selects one of 24 request-inspection scenarios; `caseHolds`
 * records the evaluated result.
 * Bounds: fixed literal headers/URLs/bindings, access TTL 60s, refresh TTL
 * 3600s; no wall clock/network.
 * Properties: bearer requires `Bearer` prefix (case-insensitive), exactly one
 * non-space token after whitespace and surrounding trim; client IP honors
 * CF-Connecting-IP > X-Real-IP > X-Forwarded-For first-token only under
 * `trustProxy` and falls back to connection remote address or `unknown`;
 * secure detection honors trusted X-Forwarded-Proto (https true/http false),
 * then encrypted connection, then https URL, else false; expected origins use
 * derived scheme + Host plus trusted X-Forwarded-Host + URL origin; CSRF accepts
 * `Sec-Fetch-Site: same-origin` (trimmed/lowercased), rejects any other value,
 * validates Origin against expected origins (invalid origin is rejected),
 * ignores Origin checks when header absent unless `requireHeader`; cookies are
 * HttpOnly with path `/api` (SameSite=Lax) and `/api/auth` (SameSite=Strict),
 * Secure only on secure requests, configured maxAge, and logout emits maxAge=0
 * for both paths; web conn resolver prefers direct env fields, then
 * `incoming.socket`, then `server.incoming.socket`.
 * Exclusions: Hono middleware wiring/routes (`routes/auth.ts` separate model),
 * actual network socket/TLS termination, auth service token issuance, cookie
 * signature/parsing round-trips, browser cookie policy, malformed-URL parsing
 * behavior beyond the modeled valid/invalid fixture (production wraps it in
 * try/catch and TLA-ts cannot evaluate host `URL`).
 */
import {
  ACCESS_COOKIE_NAME,
  type ConnInfo,
  createAuthRequestHelpers,
  createWebConnInfoResolver,
  extractBearerToken,
  REFRESH_COOKIE_NAME,
} from '../src/server/auth/http-helpers.ts';

type CaseId =
  | 'bearer_none'
  | 'bearer_valid'
  | 'bearer_case_whitespace'
  | 'bearer_multitoken_rejected'
  | 'bearer_other_scheme'
  | 'cookie_names'
  | 'conn_direct_fields'
  | 'conn_incoming_socket'
  | 'conn_server_incoming_socket'
  | 'conn_missing'
  | 'ip_proxy_precedence'
  | 'ip_first_token_comma'
  | 'ip_proxy_ignored'
  | 'ip_conn_fallback'
  | 'ip_unknown'
  | 'secure_forwarded_proto'
  | 'secure_forwarded_http_beats_encrypted'
  | 'secure_conn_encrypted'
  | 'secure_url_scheme_modeled'
  | 'csrf_sec_fetch_same_origin'
  | 'csrf_sec_fetch_cross_site'
  | 'csrf_origin_match_host_modeled'
  | 'csrf_origin_match_forwarded_host_modeled'
  | 'csrf_origin_mismatch_modeled'
  | 'csrf_invalid_origin_modeled'
  | 'csrf_missing_header_require'
  | 'csrf_missing_header_optional'
  | 'csrf_origin_match_https_url_modeled'
  | 'cookies_secure_attributes'
  | 'cookies_insecure_attributes'
  | 'cookies_cleared';

let lastCase: CaseId | 'none' = 'none';
let caseHolds = true;

interface FakeResponse {
  readonly ctx: never;
  readonly setCookies: string[];
}

const makeContext = (options: {
  readonly headers?: Record<string, string | undefined>;
  readonly url?: string;
  readonly env?: unknown;
  readonly cookie?: string;
}): FakeResponse => {
  const headers = options.headers ?? {};
  const setCookies: string[] = [];
  const ctx = {
    env: options.env,
    req: {
      url: options.url ?? 'http://example.com/api/auth',
      header: (name: string): string | undefined => headers[name.toLowerCase()],
      raw: {
        headers: {
          get: (name: string): string | null =>
            name.toLowerCase() === 'cookie' ? (options.cookie ?? null) : null,
        },
      },
    },
    header: (name: string, value: string): void => {
      setCookies.push(`${name}=${value}`);
    },
  };
  return { ctx: ctx as never, setCookies };
};

const errorOf = (fn: () => void): { status: number; code: string } | null => {
  try {
    fn();
    return null;
  } catch (error) {
    const record = error as { status?: number; code?: string };
    return { status: record.status ?? -1, code: record.code ?? 'unknown' };
  }
};

const helpersFor = (trustProxy: boolean, conn: ConnInfo) =>
  createAuthRequestHelpers({
    trustProxy,
    resolveConnInfo: () => conn,
    accessTtlSeconds: 60,
    refreshTtlSeconds: 3600,
  });

interface OriginModelInput {
  readonly scheme: 'http' | 'https';
  readonly host?: string;
  readonly forwardedHost?: string;
  readonly urlOrigin?: string;
  readonly origin: string;
  readonly originValid: boolean;
  readonly trustProxy: boolean;
}

/** MODELED — mirrors `expectedOriginsForRequest` + Origin branch of `enforceSameOrigin`. */
const modeledOriginAccepted = (input: OriginModelInput): boolean => {
  if (!input.originValid) return false;
  const expected: string[] = [];
  if (input.host !== undefined) expected.push(`${input.scheme}://${input.host}`);
  if (input.trustProxy && input.forwardedHost !== undefined) {
    expected.push(`${input.scheme}://${input.forwardedHost}`);
  }
  if (input.urlOrigin !== undefined) expected.push(input.urlOrigin);
  return expected.includes(input.origin);
};

/** MODELED — mirrors the `new URL(c.req.url).protocol === 'https:'` fallback. */
const modeledSecureFromUrl = (protocol: 'http:' | 'https:'): boolean => protocol === 'https:';

const evaluate = (id: CaseId): boolean => {
  if (id === 'bearer_none') {
    return (
      extractBearerToken(undefined) === null &&
      extractBearerToken('') === null &&
      extractBearerToken('Bearer ') === null &&
      extractBearerToken('Bearer a b') === null
    );
  }
  if (id === 'bearer_valid') return extractBearerToken('Bearer abc123') === 'abc123';
  if (id === 'bearer_case_whitespace') {
    return (
      extractBearerToken('  bearer   token-1  ') === 'token-1' && extractBearerToken('BEARER\txyz') === 'xyz'
    );
  }
  if (id === 'bearer_multitoken_rejected') {
    return extractBearerToken('Bearer a b') === null && extractBearerToken('Bearer a\t b') === null;
  }
  if (id === 'bearer_other_scheme') {
    return extractBearerToken('Basic abc') === null && extractBearerToken('Token abc') === null;
  }
  if (id === 'cookie_names') {
    return ACCESS_COOKIE_NAME === 'dirijen_at' && REFRESH_COOKIE_NAME === 'dirijen_rt';
  }
  if (id === 'conn_direct_fields') {
    const c = makeContext({ env: { remoteAddress: '10.0.0.1', encrypted: true } });
    const info = createWebConnInfoResolver()(c.ctx);
    return info.remoteAddress === '10.0.0.1' && info.encrypted === true;
  }
  if (id === 'conn_incoming_socket') {
    const c = makeContext({
      env: {
        incoming: { socket: { remoteAddress: '10.0.0.2' } },
        server: { incoming: { socket: { remoteAddress: 'other' } } },
      },
    });
    const info = createWebConnInfoResolver()(c.ctx);
    return info.remoteAddress === '10.0.0.2' && info.encrypted === undefined;
  }
  if (id === 'conn_server_incoming_socket') {
    const c = makeContext({ env: { server: { incoming: { socket: { encrypted: true } } } } });
    const info = createWebConnInfoResolver()(c.ctx);
    return info.remoteAddress === undefined && info.encrypted === true;
  }
  if (id === 'conn_missing') {
    const c = makeContext({ env: undefined });
    const info = createWebConnInfoResolver()(c.ctx);
    return info.remoteAddress === undefined && info.encrypted === undefined;
  }
  if (id === 'ip_proxy_precedence') {
    const h = helpersFor(true, { remoteAddress: 'conn-ip' });
    const c = makeContext({
      headers: {
        'cf-connecting-ip': 'cf-ip, proxy',
        'x-real-ip': 'real-ip',
        'x-forwarded-for': 'forwarded-ip',
      },
    });
    if (h.clientIpOf(c.ctx) !== 'cf-ip') return false;
    const c2 = makeContext({ headers: { 'x-real-ip': 'real-ip', 'x-forwarded-for': 'forwarded-ip' } });
    if (h.clientIpOf(c2.ctx) !== 'real-ip') return false;
    const c3 = makeContext({ headers: { 'x-forwarded-for': 'forwarded-ip' } });
    return h.clientIpOf(c3.ctx) === 'forwarded-ip';
  }
  if (id === 'ip_first_token_comma') {
    const h = helpersFor(true, {});
    return (
      h.clientIpOf(makeContext({ headers: { 'x-forwarded-for': ' 1.1.1.1 , 2.2.2.2' } }).ctx) === '1.1.1.1'
    );
  }
  if (id === 'ip_proxy_ignored') {
    const h = helpersFor(false, { remoteAddress: 'conn-ip' });
    const c = makeContext({ headers: { 'cf-connecting-ip': 'spoofed', 'x-real-ip': 'spoofed' } });
    return h.clientIpOf(c.ctx) === 'conn-ip';
  }
  if (id === 'ip_conn_fallback') {
    const h = helpersFor(true, { remoteAddress: 'conn-ip' });
    return h.clientIpOf(makeContext({}).ctx) === 'conn-ip';
  }
  if (id === 'ip_unknown') {
    const h = helpersFor(true, {});
    return h.clientIpOf(makeContext({ headers: { 'x-forwarded-for': '   ' } }).ctx) === 'unknown';
  }
  if (id === 'secure_forwarded_proto') {
    const h = helpersFor(true, { encrypted: false });
    return (
      h.isSecureRequest(makeContext({ headers: { 'x-forwarded-proto': 'https' } }).ctx) === true &&
      h.isSecureRequest(makeContext({ headers: { 'x-forwarded-proto': 'https, http' } }).ctx) === true
    );
  }
  if (id === 'secure_forwarded_http_beats_encrypted') {
    const h = helpersFor(true, { encrypted: true });
    return (
      h.isSecureRequest(
        makeContext({ headers: { 'x-forwarded-proto': 'http' }, url: 'https://x/api' }).ctx,
      ) === false
    );
  }
  if (id === 'secure_conn_encrypted') {
    const h = helpersFor(false, { encrypted: true });
    return h.isSecureRequest(makeContext({ url: 'http://x/api' }).ctx) === true;
  }
  if (id === 'secure_url_scheme_modeled') {
    // MODELED URL branch: https URL => secure, http URL => not secure.
    return modeledSecureFromUrl('https:') && !modeledSecureFromUrl('http:');
  }
  if (id === 'csrf_sec_fetch_same_origin') {
    const h = helpersFor(false, {});
    const err = errorOf(() =>
      h.enforceSameOrigin(
        makeContext({
          headers: { 'sec-fetch-site': '  SAME-ORIGIN ', origin: 'https://evil.example' },
          url: 'http://example.com/api',
        }).ctx,
        { requireHeader: true },
      ),
    );
    return err === null;
  }
  if (id === 'csrf_sec_fetch_cross_site') {
    const h = helpersFor(false, {});
    for (const value of ['same-site', 'cross-site', 'none']) {
      const err = errorOf(() =>
        h.enforceSameOrigin(makeContext({ headers: { 'sec-fetch-site': value } }).ctx),
      );
      if (err === null || err.status !== 403 || err.code !== 'CSRF_REJECTED') return false;
    }
    return true;
  }
  if (id === 'csrf_origin_match_host_modeled') {
    return modeledOriginAccepted({
      scheme: 'http',
      host: 'example.com:8080',
      urlOrigin: 'http://example.com:8080',
      origin: 'http://example.com:8080',
      originValid: true,
      trustProxy: false,
    });
  }
  if (id === 'csrf_origin_match_forwarded_host_modeled') {
    return modeledOriginAccepted({
      scheme: 'https',
      forwardedHost: 'public.example',
      urlOrigin: 'http://internal',
      origin: 'https://public.example',
      originValid: true,
      trustProxy: true,
    });
  }
  if (id === 'csrf_origin_mismatch_modeled') {
    return !modeledOriginAccepted({
      scheme: 'http',
      host: 'example.com',
      urlOrigin: 'http://example.com',
      origin: 'https://evil.example',
      originValid: true,
      trustProxy: false,
    });
  }
  if (id === 'csrf_invalid_origin_modeled') {
    return !modeledOriginAccepted({
      scheme: 'http',
      host: 'example.com',
      urlOrigin: 'http://example.com',
      origin: 'garbage',
      originValid: false,
      trustProxy: false,
    });
  }
  if (id === 'csrf_missing_header_require') {
    const h = helpersFor(false, {});
    const err = errorOf(() => h.enforceSameOrigin(makeContext({}).ctx, { requireHeader: true }));
    return err !== null && err.status === 403 && err.code === 'CSRF_REJECTED';
  }
  if (id === 'csrf_missing_header_optional') {
    const h = helpersFor(false, {});
    return errorOf(() => h.enforceSameOrigin(makeContext({}).ctx, { requireHeader: false })) === null;
  }
  if (id === 'csrf_origin_match_https_url_modeled') {
    return modeledOriginAccepted({
      scheme: 'https',
      urlOrigin: 'https://example.com',
      origin: 'https://example.com',
      originValid: true,
      trustProxy: false,
    });
  }
  if (id === 'cookies_secure_attributes') {
    const h = helpersFor(true, {});
    const c = makeContext({ headers: { 'x-forwarded-proto': 'https' } });
    h.setAuthCookies(c.ctx, { accessToken: 'at1', refreshToken: 'rt1' });
    if (c.setCookies.length !== 2) return false;
    const at = c.setCookies.find((entry) => entry.includes('dirijen_at=at1'));
    const rt = c.setCookies.find((entry) => entry.includes('dirijen_rt=rt1'));
    if (at === undefined || rt === undefined) return false;
    return (
      at.includes('HttpOnly') &&
      at.includes('SameSite=Lax') &&
      at.includes('Path=/api') &&
      at.includes('Max-Age=60') &&
      at.includes('Secure') &&
      rt.includes('HttpOnly') &&
      rt.includes('SameSite=Strict') &&
      rt.includes('Path=/api/auth') &&
      rt.includes('Max-Age=3600') &&
      rt.includes('Secure')
    );
  }
  if (id === 'cookies_insecure_attributes') {
    const h = helpersFor(true, {});
    const c = makeContext({ headers: { 'x-forwarded-proto': 'http' }, url: 'http://example.com/api' });
    h.setAuthCookies(c.ctx, { accessToken: 'at1', refreshToken: 'rt1' });
    if (c.setCookies.length !== 2) return false;
    return (
      c.setCookies.every((entry) => !entry.includes('Secure')) &&
      c.setCookies.some((entry) => entry.includes('dirijen_at=at1')) &&
      c.setCookies.some((entry) => entry.includes('dirijen_rt=rt1'))
    );
  }
  // cookies_cleared
  const h = helpersFor(true, {});
  const c = makeContext({ headers: { 'x-forwarded-proto': 'http' }, url: 'http://example.com/api' });
  h.clearAuthCookies(c.ctx);
  return (
    c.setCookies.length === 2 &&
    c.setCookies.some(
      (entry) => entry.includes('dirijen_at=') && entry.includes('Max-Age=0') && entry.includes('Path=/api'),
    ) &&
    c.setCookies.some(
      (entry) =>
        entry.includes('dirijen_rt=') && entry.includes('Max-Age=0') && entry.includes('Path=/api/auth'),
    )
  );
};

export const checkAuthHttpCase = (id: CaseId) => {
  lastCase = id;
  caseHolds = evaluate(id);
};

export const authHttpCasesHold = () => lastCase === 'none' || caseHolds;
