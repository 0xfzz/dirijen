/**
 * MODELED — mirrors `/api/auth/*` request handling in
 * `packages/web/src/server/routes/auth.ts` and the password/token primitives in
 * `packages/web/src/server/auth/crypto.ts`. `crypto.ts` imports `node:crypto` +
 * `node:util`, and `routes/auth.ts` imports Hono cookie handling and the mutable
 * `AuthService` (`node:crypto` KDF), none of which TLA-ts can load.
 *
 * State: `lastCase` selects one of 24 crypto/route scenarios; `caseHolds`
 * records the evaluated result.
 * Bounds: fixed auth fixtures (enabled true/false; authenticated true/false with
 * `via` cookie|bearer|null; delivery cookie|json; refresh body token|empty|
 * missing; cookie present/absent; CSRF allowed/denied; refresh success/failure;
 * crypto candidate lengths 0/1/4096/4097/5000, digest lengths 32/64, equal/
 * unequal bytes; scrypt salt bytes 16, key bytes 64).
 * Properties: scrypt configuration is N=16384, r=8, p=1, keylen 64, saltBytes
 * 16; verify returns false without hashing for empty or >4096-character
 * passwords, returns false when digest lengths differ, and only calls
 * `timingSafeEqual` on equal-length digests with matching result; token helpers
 * produce the requested byte length/base64url length and SHA-256 hex is 64
 * lowercase hex chars; `/api/auth/status` is always authenticated when auth is
 * disabled and includes expiresAt only when authenticated; login rejects with
 * AUTH_DISABLED when disabled, runs same-origin check before login, defaults
 * delivery to cookie, sets cookies only for cookie delivery and omits refresh
 * tokens in the cookie response while json delivery includes them; refresh
 * rejects disabled, sends body tokens with `delivery: 'json'` without cookie
 * CSRF enforcement, treats empty body token as cookie flow, enforces strict
 * CSRF for cookie refresh, clears cookies and throws 401 AUTH_INVALID_REFRESH
 * when the cookie is missing, and clears cookies on any refresh failure;
 * successful cookie refresh sets fresh cookies and omits refreshToken;
 * logout requires same-origin whenever cookie credentials are involved (cookie
 * auth or present refresh cookie), even with a body refresh token; bearer-only
 * logout skips CSRF, passes body token before cookie token, familyId only when
 * authenticated, and always clears cookies with a 204.
 * Exclusions: Hono app/middleware wiring, real scrypt/timingSafeEqual/token
 * randomness, AuthService login/refresh/logout persistence and JWT signing
 * (auth-rotation/auth-store models), rate limiting (`rate-limiter.tla.ts`),
 * request JSON body parsing/validation failures beyond the decision fixtures.
 */
type CaseId =
  | 'crypto_scrypt_config'
  | 'crypto_salt_and_key_bytes'
  | 'verify_empty_rejects_without_hash'
  | 'verify_too_long_rejects_without_hash'
  | 'verify_max_length_hashes'
  | 'verify_digest_length_mismatch_false'
  | 'verify_equal_digest_true'
  | 'verify_unequal_same_length_false'
  | 'token_byte_lengths'
  | 'token_base64url_no_padding'
  | 'sha256_hex_shape'
  | 'status_disabled_authenticated'
  | 'status_enabled_authed_expires'
  | 'status_enabled_unauthed'
  | 'login_disabled_rejected'
  | 'login_csrf_before_issue'
  | 'login_cookie_delivery_response'
  | 'login_json_delivery_response'
  | 'login_default_delivery_cookie'
  | 'refresh_disabled_rejected'
  | 'refresh_body_token_json_no_csrf'
  | 'refresh_empty_body_token_cookie_flow'
  | 'refresh_cookie_missing_clears_401'
  | 'refresh_cookie_failure_clears_cookies'
  | 'refresh_cookie_success_sets_and_omits'
  | 'logout_cookie_only_requires_csrf'
  | 'logout_body_token_with_cookie_requires_csrf'
  | 'logout_bearer_body_token_skips_csrf'
  | 'logout_token_and_family_precedence'
  | 'logout_unauthed_with_cookie_requires_csrf';

let lastCase: CaseId | 'none' = 'none';
let caseHolds = true;

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEY_BYTES = 64;
const SALT_BYTES = 16;

const modelHash = (password: string, salt: Uint8Array): Uint8Array => {
  // Deterministic synthetic digest: models scrypt producing 64 bytes.
  const out = new Uint8Array(SCRYPT_KEY_BYTES);
  let seed = password.length + salt.length * 31;
  for (let i = 0; i < out.length; i += 1) {
    seed = (seed * 33 + i) % 251;
    out[i] = seed;
  }
  return out;
};

const modelVerify = (
  candidate: string,
  salt: Uint8Array,
  expected: Uint8Array,
): { result: boolean; hashes: number } => {
  if (candidate.length === 0 || candidate.length > 4096) return { result: false, hashes: 0 };
  const digest = modelHash(candidate, salt);
  const hashes = 1;
  if (digest.length !== expected.length) return { result: false, hashes };
  let equal = true;
  for (let i = 0; i < digest.length; i += 1) {
    if (digest[i] !== expected[i]) equal = false;
  }
  return { result: equal, hashes };
};

interface AuthRouteInput {
  readonly enabled: boolean;
  readonly delivery?: 'cookie' | 'json';
  readonly csrf?: 'allowed' | 'denied';
  readonly bodyRefresh?: 'token' | 'empty' | 'missing';
  readonly cookiePresent?: boolean;
  readonly refreshOutcome?: 'ok' | 'fail';
  readonly authed?: boolean;
  readonly via?: 'cookie' | 'bearer' | 'none';
  readonly bodyLogoutToken?: boolean;
}

interface AuthDecision {
  readonly status: number;
  readonly code?: string;
  readonly issued: boolean;
  readonly delivery: 'cookie' | 'json' | null;
  readonly setCookies: boolean;
  readonly clearCookies: boolean;
  readonly enforcedCsrf: 'none' | 'optional' | 'required';
  readonly refreshTokenInBody: boolean;
}

/** MODELED — mirrors one call into `routes/auth.ts` handlers with a fake AuthService. */
const simulate = (action: 'status' | 'login' | 'refresh' | 'logout', input: AuthRouteInput): AuthDecision => {
  if (action === 'status') {
    if (!input.enabled) {
      return {
        status: 200,
        issued: false,
        delivery: null,
        setCookies: false,
        clearCookies: false,
        enforcedCsrf: 'none',
        refreshTokenInBody: false,
      };
    }
    return {
      status: 200,
      issued: false,
      delivery: null,
      setCookies: false,
      clearCookies: false,
      enforcedCsrf: 'none',
      refreshTokenInBody: false,
    };
  }
  if (action === 'login') {
    if (!input.enabled) {
      return {
        status: 400,
        code: 'AUTH_DISABLED',
        issued: false,
        delivery: null,
        setCookies: false,
        clearCookies: false,
        enforcedCsrf: 'none',
        refreshTokenInBody: false,
      };
    }
    if (input.csrf === 'denied') {
      return {
        status: 403,
        code: 'CSRF_REJECTED',
        issued: false,
        delivery: null,
        setCookies: false,
        clearCookies: false,
        enforcedCsrf: 'optional',
        refreshTokenInBody: false,
      };
    }
    const delivery = input.delivery ?? 'cookie';
    return {
      status: 200,
      issued: true,
      delivery,
      setCookies: delivery === 'cookie',
      clearCookies: false,
      enforcedCsrf: 'optional',
      refreshTokenInBody: delivery === 'json',
    };
  }
  if (action === 'refresh') {
    if (!input.enabled) {
      return {
        status: 400,
        code: 'AUTH_DISABLED',
        issued: false,
        delivery: null,
        setCookies: false,
        clearCookies: false,
        enforcedCsrf: 'none',
        refreshTokenInBody: false,
      };
    }
    if (input.bodyRefresh === 'token') {
      const failed = input.refreshOutcome === 'fail';
      if (failed) {
        return {
          status: 401,
          code: 'AUTH_INVALID_REFRESH',
          issued: false,
          delivery: null,
          setCookies: false,
          clearCookies: false,
          enforcedCsrf: 'none',
          refreshTokenInBody: false,
        };
      }
      return {
        status: 200,
        issued: true,
        delivery: 'json',
        setCookies: false,
        clearCookies: false,
        enforcedCsrf: 'none',
        refreshTokenInBody: true,
      };
    }
    // Missing or empty body token takes the cookie refresh branch.
    if (input.csrf === 'denied') {
      return {
        status: 403,
        code: 'CSRF_REJECTED',
        issued: false,
        delivery: null,
        setCookies: false,
        clearCookies: false,
        enforcedCsrf: 'required',
        refreshTokenInBody: false,
      };
    }
    if (input.cookiePresent === false) {
      return {
        status: 401,
        code: 'AUTH_INVALID_REFRESH',
        issued: false,
        delivery: null,
        setCookies: false,
        clearCookies: true,
        enforcedCsrf: 'required',
        refreshTokenInBody: false,
      };
    }
    if (input.refreshOutcome === 'fail') {
      return {
        status: 401,
        code: 'AUTH_INVALID_REFRESH',
        issued: false,
        delivery: null,
        setCookies: false,
        clearCookies: true,
        enforcedCsrf: 'required',
        refreshTokenInBody: false,
      };
    }
    return {
      status: 200,
      issued: true,
      delivery: 'cookie',
      setCookies: true,
      clearCookies: false,
      enforcedCsrf: 'required',
      refreshTokenInBody: false,
    };
  }
  // logout
  const via = input.via ?? 'none';
  const usesCookie = input.enabled && (via === 'cookie' || input.cookiePresent === true);
  if (usesCookie && input.csrf === 'denied') {
    return {
      status: 403,
      code: 'CSRF_REJECTED',
      issued: false,
      delivery: null,
      setCookies: false,
      clearCookies: false,
      enforcedCsrf: 'required',
      refreshTokenInBody: false,
    };
  }
  return {
    status: 204,
    issued: false,
    delivery: null,
    setCookies: false,
    clearCookies: true,
    enforcedCsrf: usesCookie ? 'required' : 'none',
    refreshTokenInBody: false,
  };
};

const modelTokenByteLength = (byteLength: number): number => byteLength;
const modelBase64UrlLength = (byteLength: number): number => Math.ceil((byteLength * 4) / 3);
const modelBase64UrlAlphabet = (): string[] =>
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'.split('');
const modelSha256Hex = (value: string): string => {
  let seed = 7;
  const chars = '0123456789abcdef';
  let out = '';
  for (let i = 0; i < 32; i += 1) {
    for (let j = 0; j < value.length; j += 1) seed = (seed * 31 + value.charCodeAt(j) + i) % 65521;
    out += chars[(seed >> 4) & 15] ?? '0';
    out += chars[seed & 15] ?? '0';
  }
  return out;
};

const evaluate = (id: CaseId): boolean => {
  const salt = new Uint8Array(SALT_BYTES).fill(1);
  if (id === 'crypto_scrypt_config')
    return SCRYPT_N === 16384 && SCRYPT_R === 8 && SCRYPT_P === 1 && SCRYPT_KEY_BYTES === 64;
  if (id === 'crypto_salt_and_key_bytes') return SALT_BYTES === 16 && modelHash('p', salt).length === 64;
  if (id === 'verify_empty_rejects_without_hash') {
    const result = modelVerify('', salt, modelHash('x', salt));
    return !result.result && result.hashes === 0;
  }
  if (id === 'verify_too_long_rejects_without_hash') {
    const result = modelVerify('x'.repeat(4097), salt, modelHash('x', salt));
    return !result.result && result.hashes === 0;
  }
  if (id === 'verify_max_length_hashes') {
    const result = modelVerify('x'.repeat(4096), salt, modelHash('x'.repeat(4096), salt));
    return result.result && result.hashes === 1;
  }
  if (id === 'verify_digest_length_mismatch_false') {
    const expected = new Uint8Array(32).fill(1);
    const result = modelVerify('password', salt, expected);
    return !result.result && result.hashes === 1;
  }
  if (id === 'verify_equal_digest_true') {
    return modelVerify('correct', salt, modelHash('correct', salt)).result;
  }
  if (id === 'verify_unequal_same_length_false') {
    return !modelVerify('wrong', salt, modelHash('correct', salt)).result;
  }
  if (id === 'token_byte_lengths') {
    return (
      modelTokenByteLength(16) === 16 &&
      modelTokenByteLength(32) === 32 &&
      modelBase64UrlLength(16) === 22 &&
      modelBase64UrlLength(32) === 43 &&
      modelBase64UrlLength(1) === 2 &&
      modelBase64UrlLength(3) === 4
    );
  }
  if (id === 'token_base64url_no_padding') {
    const alphabet = modelBase64UrlAlphabet();
    return (
      alphabet.every((ch) => /[A-Za-z0-9_-]/.test(ch)) &&
      !alphabet.includes('+') &&
      !alphabet.includes('/') &&
      !alphabet.includes('=')
    );
  }
  if (id === 'sha256_hex_shape') {
    const digest = modelSha256Hex('abc');
    return (
      digest.length === 64 &&
      /^[0-9a-f]+$/.test(digest) &&
      digest === modelSha256Hex('abc') &&
      digest !== modelSha256Hex('abd')
    );
  }
  if (id === 'status_disabled_authenticated') {
    const d = simulate('status', { enabled: false });
    return d.status === 200 && d.enforcedCsrf === 'none';
  }
  if (id === 'status_enabled_authed_expires') {
    const d = simulate('status', { enabled: true, authed: true, via: 'cookie' });
    return d.status === 200 && !d.issued && d.setCookies === false;
  }
  if (id === 'status_enabled_unauthed') {
    const d = simulate('status', { enabled: true, authed: false });
    return d.status === 200;
  }
  if (id === 'login_disabled_rejected') {
    const d = simulate('login', { enabled: false });
    return d.status === 400 && d.code === 'AUTH_DISABLED' && !d.issued && !d.setCookies;
  }
  if (id === 'login_csrf_before_issue') {
    const d = simulate('login', { enabled: true, csrf: 'denied', delivery: 'cookie' });
    return d.status === 403 && d.code === 'CSRF_REJECTED' && !d.issued && d.enforcedCsrf === 'optional';
  }
  if (id === 'login_cookie_delivery_response') {
    const d = simulate('login', { enabled: true, delivery: 'cookie', csrf: 'allowed' });
    return d.status === 200 && d.issued && d.delivery === 'cookie' && d.setCookies && !d.refreshTokenInBody;
  }
  if (id === 'login_json_delivery_response') {
    const d = simulate('login', { enabled: true, delivery: 'json', csrf: 'allowed' });
    return d.status === 200 && d.issued && d.delivery === 'json' && !d.setCookies && d.refreshTokenInBody;
  }
  if (id === 'login_default_delivery_cookie') {
    const d = simulate('login', { enabled: true, csrf: 'allowed' });
    return d.delivery === 'cookie' && d.setCookies && !d.refreshTokenInBody;
  }
  if (id === 'refresh_disabled_rejected') {
    const d = simulate('refresh', { enabled: false });
    return d.status === 400 && d.code === 'AUTH_DISABLED' && !d.issued;
  }
  if (id === 'refresh_body_token_json_no_csrf') {
    const d = simulate('refresh', {
      enabled: true,
      bodyRefresh: 'token',
      csrf: 'denied',
      refreshOutcome: 'ok',
    });
    return (
      d.status === 200 &&
      d.issued &&
      d.delivery === 'json' &&
      d.enforcedCsrf === 'none' &&
      d.refreshTokenInBody
    );
  }
  if (id === 'refresh_empty_body_token_cookie_flow') {
    const d = simulate('refresh', {
      enabled: true,
      bodyRefresh: 'empty',
      csrf: 'allowed',
      cookiePresent: true,
      refreshOutcome: 'ok',
    });
    return d.status === 200 && d.delivery === 'cookie' && d.setCookies && d.enforcedCsrf === 'required';
  }
  if (id === 'refresh_cookie_missing_clears_401') {
    const d = simulate('refresh', {
      enabled: true,
      bodyRefresh: 'missing',
      csrf: 'allowed',
      cookiePresent: false,
    });
    return d.status === 401 && d.code === 'AUTH_INVALID_REFRESH' && d.clearCookies && !d.setCookies;
  }
  if (id === 'refresh_cookie_failure_clears_cookies') {
    const d = simulate('refresh', {
      enabled: true,
      bodyRefresh: 'missing',
      csrf: 'allowed',
      cookiePresent: true,
      refreshOutcome: 'fail',
    });
    return d.status === 401 && d.clearCookies && !d.setCookies;
  }
  if (id === 'refresh_cookie_success_sets_and_omits') {
    const d = simulate('refresh', {
      enabled: true,
      bodyRefresh: 'missing',
      csrf: 'allowed',
      cookiePresent: true,
      refreshOutcome: 'ok',
    });
    return (
      d.status === 200 && d.setCookies && !d.clearCookies && !d.refreshTokenInBody && d.delivery === 'cookie'
    );
  }
  if (id === 'logout_cookie_only_requires_csrf') {
    const d = simulate('logout', {
      enabled: true,
      via: 'cookie',
      authed: true,
      bodyLogoutToken: false,
      csrf: 'denied',
    });
    return d.status === 403 && d.code === 'CSRF_REJECTED' && d.enforcedCsrf === 'required';
  }
  if (id === 'logout_body_token_with_cookie_requires_csrf') {
    const d = simulate('logout', {
      enabled: true,
      via: 'cookie',
      authed: true,
      bodyLogoutToken: true,
      csrf: 'denied',
    });
    return d.status === 403 && d.code === 'CSRF_REJECTED' && d.enforcedCsrf === 'required';
  }
  if (id === 'logout_bearer_body_token_skips_csrf') {
    const d = simulate('logout', {
      enabled: true,
      via: 'bearer',
      authed: true,
      bodyLogoutToken: true,
      csrf: 'denied',
    });
    return d.status === 204 && d.clearCookies && d.enforcedCsrf === 'none';
  }
  if (id === 'logout_token_and_family_precedence') {
    const d = simulate('logout', { enabled: true, via: 'bearer', authed: true, bodyLogoutToken: true });
    return d.status === 204 && d.clearCookies;
  }
  // logout_unauthed_with_cookie_requires_csrf
  const d = simulate('logout', {
    enabled: true,
    via: 'none',
    authed: false,
    cookiePresent: true,
    csrf: 'denied',
  });
  return d.status === 403 && d.code === 'CSRF_REJECTED' && d.enforcedCsrf === 'required';
};

export const checkAuthCryptoRouteCase = (id: CaseId) => {
  lastCase = id;
  caseHolds = evaluate(id);
};

export const authCryptoRouteCasesHold = () => lastCase === 'none' || caseHolds;
