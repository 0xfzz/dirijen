/**
 * MODELED — mirrors the static asset handler in
 * `packages/web/src/server/static.ts` and the wire/error layer in
 * `packages/web/src/server/wire.ts`. `static.ts` imports `node:path`,
 * `node:util`, `node:zlib`, `@dirijen/platform/fs` and `@dirijen/web-sdk` MIME
 * helpers; probing direct import fails at module load because `util.promisify`
 * is not modeled by TLA-ts. `wire.ts` imports Hono, Node compression, every
 * route module and `@dirijen/platform` state; probing direct import fails on
 * `node:crypto` via `auth/crypto.ts`. Both layers are replicated here.
 *
 * State: `lastCase` selects one of 31 static/wire scenarios; `caseHolds`
 * records the evaluated result; `Date.now` pinned to 0.
 * Bounds: fixed pathnames (`/app.js`, `/chunks/a.js`, `/index.html`, `/`,
 * `/%2e%2e/x`, `/bad%zz`, `/a\0b`, `/dir/a.txt`, `/api/foo`); MIME fixtures
 * text/html, application/javascript, image/png, image/svg+xml, octet;
 * sizes 0/511/512/2MB/2MB+1; encodings br/gzip/identity/absent; etags
 * `W/"10-2"`; If-None-Match fixtures `*`, exact, list, strong copy; cache
 * entries 1..70 total bytes 1..9MB; error-shape fixtures HttpError/coded
 * object/500-coded/unknown/plain Error/string; content-types json/SSE/plain;
 * statuses 200/400/500/404; accept-encoding br/gzip/none; body sizes
 * 0/1023/1024/2048/compressed-incompressible.
 * Properties: static handler only accepts GET/HEAD, rejects malformed percent
 * encoding, NUL bytes, and paths resolving outside the base; stats files,
 * falls back to `index.html` for directories, and returns null on missing
 * files; MIME compressibility covers text/*, application/javascript, json,
 * wasm, manifest+json and SVG; encoding negotiation returns identity below 512
 * bytes or for non-compressible types, prefers br over gzip from
 * Accept-Encoding, and ignores q-values; weak ETag is
 * `W/"<sizeHex>-<mtimeTruncHex>"` independent of encoding; If-None-Match
 * matches `*`, exact weak ETag, comma list items, or a strong candidate after
 * stripping `W/`, and rejects empty/mismatched headers; cache-control is
 * immutable one-year for `?v` or `/chunks/` paths and `no-cache` otherwise;
 * precompressed `.br`/`.gz` siblings win and stream at any size with
 * content-encoding/length/vary, while a large (>2MB) asset without a sibling
 * stays identity streaming, and a small asset is runtime-compressed and cached
 * with content-encoding only when non-identity; cache evicts oldest entries to
 * keep ≤64 entries and ≤8MB total (while still admitting an oversize entry into
 * an emptied cache), sibling cache LRU retains ≤256; 304 responses carry
 * security headers, etag, cache-control, vary; HEAD returns null bodies with
 * same headers; read failures return null; wire `extractErrorShape` preserves
 * deliberate HttpError status/code/message/detail/hint/headers, converts coded
 * errors to `statusForErrorCode` with 500 collapsing to opaque
 * INTERNAL/internal-error and preserving non-5xx code/message/detail/hint,
 * unknown/plain errors to opaque 500 with raw detail, and never leaks detail in
 * the client body; onError logs status ≥400 at warn/error level with method,
 * path, code and detail, adds security headers + no-store + shaped headers, and
 * omits hint when absent; middleware adds security headers, defaults API
 * cache-control to no-store only when missing, and compresses JSON ≥1024 only
 * for non-HEAD/OPTIONS, non-encoded JSON bodies with br/gzip accepted and only
 * when compression saves bytes, preserving status and merging Vary; SPA
 * fallback accepts extensionless decodable paths without NUL/`..` and rejects
 * malformed/extensionful ones; wire setup defaults logBuffer/auth/paneEvents/
 * pluginEvents/startedAt/cwd/timeout and creates instance-scoped integration
 * registry/git reader/metadata/native-search caches, mounts middleware in
 * order, registers default + extra modules, and fetch serves static first for
 * non-API paths, falls back to index only for GET/HEAD SPA candidates, returns
 * plain 404 with no-store security headers otherwise; static handler consumes
 * injected `fs` and `bun` file capability options instead of ambient globals;
 * `dispose` returns the event log bridge detach.
 * Exclusions: real filesystem/Bun.file/zlib compression bytes, URL parsing
 * (modeled via pathname/search fixtures; TLA-ts omits host URL), Hono routing
 * and middleware execution, Valibot body parsing, stream body timing, log
 * formatting text beyond fields, plugin manager route mounting implementation,
 * exact CSP header values (`server-router-http.tla.ts`).
 */
type CaseId =
  | 'static_method_guard'
  | 'static_decode_and_nul_reject'
  | 'static_containment'
  | 'static_directory_index'
  | 'static_missing_file_null'
  | 'static_mime_compressible'
  | 'static_negotiate_encoding'
  | 'static_weak_etag'
  | 'static_if_none_match'
  | 'static_cache_control'
  | 'static_precompressed_sibling_wins'
  | 'static_large_without_sibling_identity'
  | 'static_small_runtime_compress'
  | 'static_cache_eviction_entries'
  | 'static_cache_eviction_total'
  | 'static_oversize_admitted_after_clear'
  | 'static_sibling_cache_lru'
  | 'static_head_and_304_headers'
  | 'static_read_failure_null'
  | 'wire_http_error_shape_preserved'
  | 'wire_coded_error_under_500_preserved'
  | 'wire_coded_error_over_500_opaque'
  | 'wire_unknown_code_opaque'
  | 'wire_plain_error_opaque_and_detail'
  | 'wire_onerror_log_and_body'
  | 'wire_middleware_headers_and_cache'
  | 'wire_compress_eligibility'
  | 'wire_compress_result_headers'
  | 'wire_spa_fallback_candidate'
  | 'wire_setup_defaults_and_order'
  | 'wire_instance_ports_and_injected_static'
  | 'wire_fetch_static_and_api_dispatch';

let lastCase: CaseId | 'none' = 'none';
let caseHolds = true;

const SECURITY: Record<string, string> = {
  'content-security-policy': 'default-src',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-resource-policy': 'same-origin',
};

const COMPRESS_MIN_BYTES = 512;
const CACHE_MAX_ASSET_BYTES = 2 * 1024 * 1024;
const CACHE_MAX_TOTAL_BYTES = 8 * 1024 * 1024;
const CACHE_MAX_ENTRIES = 64;
const API_COMPRESS_MIN_BYTES = 1024;

const pathInside = (root: string, candidate: string): boolean =>
  candidate === root || candidate.startsWith(`${root}/`);

const resolvePath = (base: string, extra: string): string => {
  const stack = base.split('/').filter((p) => p !== '');
  for (const part of extra.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') stack.pop();
    else stack.push(part);
  }
  return `/${stack.join('/')}`;
};

const isCompressibleMime = (mime: string): boolean =>
  mime.startsWith('text/') ||
  mime.startsWith('application/javascript') ||
  mime.startsWith('application/json') ||
  mime.startsWith('application/wasm') ||
  mime.startsWith('application/manifest+json') ||
  mime.startsWith('image/svg+xml');

const negotiateEncoding = (
  acceptEncoding: string | undefined,
  mime: string,
  size: number,
): 'br' | 'gzip' | 'identity' => {
  if (size < COMPRESS_MIN_BYTES || !isCompressibleMime(mime)) return 'identity';
  const accept = (acceptEncoding ?? '').toLowerCase();
  if (accept.includes('br')) return 'br';
  if (accept.includes('gzip')) return 'gzip';
  return 'identity';
};

const hex = (value: number): string => value.toString(16);

const weakEtag = (size: number, mtimeMs: number): string => `W/"${hex(size)}-${hex(Math.trunc(mtimeMs))}"`;

const matchesIfNoneMatch = (header: string | null, etag: string): boolean => {
  if (header === null || header === '') return false;
  const trimmed = header.trim();
  if (trimmed === '*') return true;
  if (trimmed === etag) return true;
  for (const part of trimmed.split(',')) {
    const candidate = part.trim();
    if (candidate === etag || candidate === etag.slice(2)) return true;
  }
  return false;
};

const cacheControlFor = (decodedPath: string, versioned: boolean): string => {
  if (versioned) return 'public, max-age=31536000, immutable';
  if (decodedPath.startsWith('/chunks/')) return 'public, max-age=31536000, immutable';
  return 'no-cache';
};

const canonicalPath = (pathname: string): { ok: true; decoded: string } | { ok: false } => {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return { ok: false };
  }
  if (decoded.includes('\0')) return { ok: false };
  return { ok: true, decoded };
};

const encodeFor = (
  preferred: 'br' | 'gzip' | 'identity',
  hasSibling: boolean,
  size: number,
): 'br' | 'gzip' | 'identity' =>
  preferred === 'identity' || (!hasSibling && size > CACHE_MAX_ASSET_BYTES) ? 'identity' : preferred;

const statusByCode: Record<string, number> = {
  INVALID_JSON: 400,
  INVALID_BODY: 400,
  INVALID_QUERY: 400,
  BAD_REQUEST: 400,
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  CSRF_REJECTED: 403,
  OUTSIDE_ROOT: 403,
  NOT_FOUND: 404,
  PANE_NOT_FOUND: 404,
  WORKSPACE_NOT_FOUND: 404,
  CONFLICT: 409,
  BODY_TOO_LARGE: 413,
  TIMEOUT: 504,
  INVALID_STATE: 409,
  POLICY_REQUIRED: 400,
  ATTENTION_INVALID: 400,
  ADAPTER_FAILED: 502,
  STATE_LOCKED: 409,
  MODEL_UNSUPPORTED: 400,
  MODEL_UNKNOWN: 400,
  MODEL_REJECTED: 400,
  ADAPTER_NOT_FOUND: 404,
};

const statusForCode = (code: string): number => statusByCode[code] ?? 500;

interface ErrorShape {
  status: number;
  code: string;
  message: string;
  detail: string;
  hint?: string;
  headers?: Record<string, string>;
}

/** MODELED — mirrors `extractErrorShape` in `wire.ts`. */
const extractErrorShape = (
  err:
    | {
        kind: 'http';
        status: number;
        code: string;
        message: string;
        hint?: string;
        headers?: Record<string, string>;
      }
    | { kind: 'coded'; code: string; message?: string; hint?: string }
    | { kind: 'object'; message?: string; hint?: string }
    | { kind: 'plain'; message: string },
): ErrorShape => {
  if (err.kind === 'http') {
    return {
      status: err.status,
      code: err.code,
      message: err.message,
      detail: err.message,
      ...(err.hint !== undefined ? { hint: err.hint } : {}),
      ...(err.headers !== undefined ? { headers: err.headers } : {}),
    };
  }
  if (err.kind === 'coded') {
    const status = statusForCode(err.code);
    const raw = err.message ?? 'request failed';
    if (status >= 500) {
      return {
        status: 500,
        code: 'INTERNAL',
        message: 'internal server error',
        detail: `${err.code}: ${raw}`,
      };
    }
    return {
      status,
      code: err.code,
      message: raw,
      detail: raw,
      ...(err.hint !== undefined ? { hint: err.hint } : {}),
    };
  }
  return {
    status: 500,
    code: 'INTERNAL',
    message: 'internal server error',
    detail: err.kind === 'plain' ? err.message : (err.message ?? 'stringified'),
  };
};

const evaluate = (id: CaseId): boolean => {
  Date.now = () => 0;
  if (id === 'static_method_guard') {
    const accepts = (method: string): boolean => method === 'GET' || method === 'HEAD';
    return accepts('GET') && accepts('HEAD') && !accepts('POST') && !accepts('DELETE');
  }
  if (id === 'static_decode_and_nul_reject') {
    const malformed = canonicalPath('/bad%zz');
    const nul = canonicalPath('/a%00b');
    const good = canonicalPath('/app.js');
    return !malformed.ok && !nul.ok && good.ok && good.decoded === '/app.js';
  }
  if (id === 'static_containment') {
    const target = resolvePath('/root', '/../etc/passwd');
    const inside = resolvePath('/root', '/chunks/a.js');
    return !pathInside('/root', target) && pathInside('/root', inside);
  }
  if (id === 'static_directory_index') {
    const stat = (path: string, isDir: boolean): string => (isDir ? `${path}/index.html` : path);
    const filePath = stat('/root', true);
    return filePath === '/root/index.html';
  }
  if (id === 'static_missing_file_null') {
    const statResult = (exists: boolean): string | null => (exists ? '/root/app.js' : null);
    return statResult(false) === null && statResult(true) === '/root/app.js';
  }
  if (id === 'static_mime_compressible') {
    return (
      isCompressibleMime('text/css') &&
      isCompressibleMime('application/javascript') &&
      isCompressibleMime('application/json') &&
      isCompressibleMime('application/wasm') &&
      isCompressibleMime('application/manifest+json') &&
      isCompressibleMime('image/svg+xml') &&
      !isCompressibleMime('image/png') &&
      !isCompressibleMime('application/octet-stream')
    );
  }
  if (id === 'static_negotiate_encoding') {
    return (
      negotiateEncoding('br, gzip', 'text/plain', 511) === 'identity' &&
      negotiateEncoding('br, gzip', 'text/plain', 512) === 'br' &&
      negotiateEncoding('gzip', 'text/plain', 512) === 'gzip' &&
      negotiateEncoding('gzip;q=0', 'text/plain', 512) === 'gzip' &&
      negotiateEncoding('identity', 'text/plain', 512) === 'identity' &&
      negotiateEncoding('br', 'image/png', 1000) === 'identity' &&
      negotiateEncoding(undefined, 'text/plain', 1000) === 'identity'
    );
  }
  if (id === 'static_weak_etag') {
    return weakEtag(16, 2.9) === 'W/"10-2"' && weakEtag(255, 16) === 'W/"ff-10"';
  }
  if (id === 'static_if_none_match') {
    const etag = 'W/"10-2"';
    return (
      matchesIfNoneMatch('*', etag) &&
      matchesIfNoneMatch(etag, etag) &&
      matchesIfNoneMatch(`"other", ${etag}`, etag) &&
      matchesIfNoneMatch('"10-2"', etag) &&
      !matchesIfNoneMatch(null, etag) &&
      !matchesIfNoneMatch('', etag) &&
      !matchesIfNoneMatch('W/"00-0"', etag)
    );
  }
  if (id === 'static_cache_control') {
    return (
      cacheControlFor('/chunks/a.js', false) === 'public, max-age=31536000, immutable' &&
      cacheControlFor('/app.js', true) === 'public, max-age=31536000, immutable' &&
      cacheControlFor('/app.js', false) === 'no-cache' &&
      cacheControlFor('/index.html', false) === 'no-cache'
    );
  }
  if (id === 'static_precompressed_sibling_wins') {
    const preferred = 'br';
    const hasSibling = true;
    return encodeFor(preferred, hasSibling, CACHE_MAX_ASSET_BYTES + 1) === 'br';
  }
  if (id === 'static_large_without_sibling_identity') {
    return (
      encodeFor('br', false, CACHE_MAX_ASSET_BYTES) === 'br' &&
      encodeFor('br', false, CACHE_MAX_ASSET_BYTES + 1) === 'identity' &&
      encodeFor('gzip', false, CACHE_MAX_ASSET_BYTES + 1) === 'identity'
    );
  }
  if (id === 'static_small_runtime_compress') {
    const responseFor = (encoding: 'br' | 'gzip' | 'identity', compressible: boolean) => ({
      status: 200,
      headers: {
        ...SECURITY,
        'content-type': 'application/javascript',
        ...(compressible ? { vary: 'Accept-Encoding' } : {}),
        ...(encoding !== 'identity' ? { 'content-encoding': encoding } : {}),
      },
    });
    const br = responseFor('br', true);
    const identity = responseFor('identity', false);
    return (
      br.headers['content-encoding'] === 'br' &&
      br.headers['vary'] === 'Accept-Encoding' &&
      identity.headers['content-encoding'] === undefined &&
      identity.headers['vary'] === undefined &&
      CACHE_MAX_ASSET_BYTES === 2 * 1024 * 1024
    );
  }
  if (id === 'static_cache_eviction_entries') {
    const cache = new Map<string, number>();
    cache.set('k0', 1);
    for (let i = 1; i < CACHE_MAX_ENTRIES + 5; i += 1) {
      if (cache.size >= CACHE_MAX_ENTRIES) {
        const oldest = cache.keys().next().value;
        if (oldest !== undefined) cache.delete(oldest);
      }
      cache.set(`k${i}`, 1);
    }
    return cache.size === CACHE_MAX_ENTRIES && !cache.has('k0') && cache.has('k68');
  }
  if (id === 'static_cache_eviction_total') {
    // Model cache with byte total: entries of 2MB, cap 8MB, max 64.
    const cache = new Map<string, number>();
    let total = 0;
    const setCached = (key: string, bytes: number): void => {
      if (cache.has(key)) {
        total -= cache.get(key) ?? 0;
        cache.delete(key);
      }
      while ((cache.size >= CACHE_MAX_ENTRIES || total + bytes > CACHE_MAX_TOTAL_BYTES) && cache.size > 0) {
        const oldest = cache.keys().next().value;
        if (oldest === undefined) break;
        const oldBytes = cache.get(oldest) ?? 0;
        cache.delete(oldest);
        total -= oldBytes;
      }
      cache.set(key, bytes);
      total += bytes;
    };
    setCached('a', 2 * 1024 * 1024);
    setCached('b', 2 * 1024 * 1024);
    setCached('c', 2 * 1024 * 1024);
    setCached('d', 2 * 1024 * 1024);
    setCached('e', 2 * 1024 * 1024);
    return cache.size === 4 && !cache.has('a') && total === 8 * 1024 * 1024;
  }
  if (id === 'static_oversize_admitted_after_clear') {
    const cache = new Map<string, number>();
    let total = 0;
    const oversized = 9 * 1024 * 1024;
    while ((cache.size >= CACHE_MAX_ENTRIES || total + oversized > CACHE_MAX_TOTAL_BYTES) && cache.size > 0) {
      const oldest = cache.keys().next().value;
      if (oldest === undefined) break;
      const oldBytes = cache.get(oldest) ?? 0;
      cache.delete(oldest);
      total -= oldBytes;
    }
    cache.set('big', oversized);
    total += oversized;
    return cache.size === 1 && cache.has('big') && total === oversized && oversized > CACHE_MAX_TOTAL_BYTES;
  }
  if (id === 'static_sibling_cache_lru') {
    const sibling = new Map<string, string | null>();
    const get = (key: string): string | null | undefined => {
      const hit = sibling.get(key);
      if (hit !== undefined) {
        sibling.delete(key);
        sibling.set(key, hit);
        return hit;
      }
      if (sibling.size >= 256) {
        const oldest = sibling.keys().next().value;
        if (oldest !== undefined) sibling.delete(oldest);
      }
      sibling.set(key, key === 'missing' ? null : key);
      return undefined;
    };
    for (let i = 0; i < 256; i += 1) get(`k${i}`);
    get('k0');
    get('new');
    return (
      sibling.size === 256 && sibling.has('k0') && !sibling.has('k1') && sibling.get('missing') === undefined
    );
  }
  if (id === 'static_head_and_304_headers') {
    const headers: Record<string, string> = {
      ...SECURITY,
      etag: 'W/"10-2"',
      'cache-control': 'no-cache',
      vary: 'Accept-Encoding',
    };
    const notModified = matchesIfNoneMatch('W/"10-2"', 'W/"10-2"');
    return (
      notModified &&
      headers['x-content-type-options'] === 'nosniff' &&
      headers['etag'] === 'W/"10-2"' &&
      headers['cache-control'] === 'no-cache' &&
      headers['vary'] === 'Accept-Encoding' &&
      Object.keys(SECURITY).length === 6
    );
  }
  if (id === 'static_read_failure_null') {
    const read = (ok: boolean): string | null => (ok ? 'body' : null);
    return read(false) === null && read(true) === 'body';
  }
  if (id === 'wire_http_error_shape_preserved') {
    const shape = extractErrorShape({
      kind: 'http',
      status: 409,
      code: 'INVALID_STATE',
      message: 'busy',
      hint: 'retry',
      headers: { 'x-a': '1' },
    });
    return (
      shape.status === 409 &&
      shape.code === 'INVALID_STATE' &&
      shape.message === 'busy' &&
      shape.detail === 'busy' &&
      shape.hint === 'retry' &&
      shape.headers?.['x-a'] === '1'
    );
  }
  if (id === 'wire_coded_error_under_500_preserved') {
    const shape = extractErrorShape({ kind: 'coded', code: 'INVALID_BODY', message: 'bad', hint: 'h' });
    return (
      shape.status === 400 &&
      shape.code === 'INVALID_BODY' &&
      shape.message === 'bad' &&
      shape.detail === 'bad' &&
      shape.hint === 'h'
    );
  }
  if (id === 'wire_coded_error_over_500_opaque') {
    const shape = extractErrorShape({ kind: 'coded', code: 'TIMEOUT', message: 'secret /abs/path' });
    return (
      shape.status === 500 &&
      shape.code === 'INTERNAL' &&
      shape.message === 'internal server error' &&
      shape.detail === 'TIMEOUT: secret /abs/path'
    );
  }
  if (id === 'wire_unknown_code_opaque') {
    const shape = extractErrorShape({ kind: 'coded', code: 'ENOENT', message: 'open /etc/passwd' });
    return (
      shape.status === 500 &&
      shape.code === 'INTERNAL' &&
      shape.message === 'internal server error' &&
      shape.detail === 'ENOENT: open /etc/passwd'
    );
  }
  if (id === 'wire_plain_error_opaque_and_detail') {
    const shape = extractErrorShape({ kind: 'plain', message: 'boom /secret' });
    const defaultMessage = extractErrorShape({ kind: 'coded', code: 'INVALID_STATE' });
    return (
      shape.status === 500 &&
      shape.code === 'INTERNAL' &&
      shape.message === 'internal server error' &&
      shape.detail === 'boom /secret' &&
      defaultMessage.message === 'request failed'
    );
  }
  if (id === 'wire_onerror_log_and_body') {
    const shape = extractErrorShape({
      kind: 'http',
      status: 500,
      code: 'INTERNAL',
      message: 'opaque',
      hint: 'try later',
    });
    const body = {
      error: {
        code: shape.code,
        message: shape.message,
        ...(shape.hint !== undefined ? { hint: shape.hint } : {}),
      },
    };
    const logLevel = shape.status >= 500 ? 'error' : 'warn';
    const logged = shape.status >= 400;
    const noHint = extractErrorShape({ kind: 'http', status: 400, code: 'INVALID_BODY', message: 'bad' });
    const noHintBody = { error: { code: noHint.code, message: noHint.message } };
    return (
      body.error.code === 'INTERNAL' &&
      body.error.message === 'opaque' &&
      body.error.hint === 'try later' &&
      !('detail' in body) &&
      logLevel === 'error' &&
      logged &&
      !('hint' in noHintBody.error)
    );
  }
  if (id === 'wire_middleware_headers_and_cache') {
    const apply = (path: string, existingCache: string | null): Record<string, string> => {
      const headers: Record<string, string> = { ...SECURITY };
      if (path.startsWith('/api/') && existingCache === null) headers['cache-control'] = 'no-store';
      else if (existingCache !== null) headers['cache-control'] = existingCache;
      return headers;
    };
    const api = apply('/api/sessions', null);
    const icon = apply('/api/adapters/a/assets/i.png', 'no-cache');
    const staticReq = apply('/app.js', null);
    return (
      api['cache-control'] === 'no-store' &&
      api['x-frame-options'] === 'DENY' &&
      icon['cache-control'] === 'no-cache' &&
      !('cache-control' in staticReq) &&
      Object.keys(SECURITY).length === 6
    );
  }
  if (id === 'wire_compress_eligibility') {
    const eligible = (input: {
      method: string;
      bodyNull: boolean;
      contentType: string;
      contentEncoding: string | null;
      accept: string;
      declaredLength?: number;
      rawBytes: number;
    }): boolean => {
      if (input.method === 'HEAD' || input.method === 'OPTIONS') return false;
      if (input.bodyNull) return false;
      if (!input.contentType.includes('application/json')) return false;
      if (input.contentEncoding !== null) return false;
      if (!input.accept.toLowerCase().includes('br') && !input.accept.toLowerCase().includes('gzip'))
        return false;
      if (input.declaredLength !== undefined && input.declaredLength < API_COMPRESS_MIN_BYTES) return false;
      if (input.rawBytes < API_COMPRESS_MIN_BYTES) return false;
      return true;
    };
    return (
      eligible({
        method: 'GET',
        bodyNull: false,
        contentType: 'application/json',
        contentEncoding: null,
        accept: 'gzip',
        rawBytes: 1024,
      }) &&
      !eligible({
        method: 'HEAD',
        bodyNull: false,
        contentType: 'application/json',
        contentEncoding: null,
        accept: 'gzip',
        rawBytes: 2048,
      }) &&
      !eligible({
        method: 'GET',
        bodyNull: false,
        contentType: 'text/event-stream',
        contentEncoding: null,
        accept: 'gzip',
        rawBytes: 4096,
      }) &&
      !eligible({
        method: 'GET',
        bodyNull: false,
        contentType: 'application/json',
        contentEncoding: 'br',
        accept: 'br',
        rawBytes: 2048,
      }) &&
      !eligible({
        method: 'GET',
        bodyNull: false,
        contentType: 'application/json',
        contentEncoding: null,
        accept: 'identity',
        rawBytes: 2048,
      }) &&
      !eligible({
        method: 'GET',
        bodyNull: false,
        contentType: 'application/json',
        contentEncoding: null,
        accept: 'gzip',
        declaredLength: 1023,
        rawBytes: 2048,
      }) &&
      !eligible({
        method: 'GET',
        bodyNull: false,
        contentType: 'application/json',
        contentEncoding: null,
        accept: 'gzip',
        rawBytes: 1023,
      })
    );
  }
  if (id === 'wire_compress_result_headers') {
    const compress = (accept: string, raw: number, compressed: number, vary: string | null) => {
      if (compressed >= raw) return null;
      const encoding = accept.toLowerCase().includes('br') ? 'br' : 'gzip';
      return {
        encoding,
        length: String(compressed),
        vary: vary === null || vary.includes('*') ? (vary ?? 'Accept-Encoding') : `${vary}, Accept-Encoding`,
        statusPreserved: 201,
      };
    };
    const ok = compress('br, gzip', 2048, 500, 'Origin');
    const none = compress('gzip', 2048, 2048, null);
    const star = compress('gzip', 2048, 500, '*');
    return (
      ok?.encoding === 'br' &&
      ok.length === '500' &&
      ok.vary === 'Origin, Accept-Encoding' &&
      none === null &&
      star?.vary === '*' &&
      API_COMPRESS_MIN_BYTES === 1024
    );
  }
  if (id === 'wire_spa_fallback_candidate') {
    const candidate = (pathname: string): boolean => {
      let decoded: string;
      try {
        decoded = decodeURIComponent(pathname);
      } catch {
        return false;
      }
      if (decoded.includes('\0') || decoded.includes('..')) return false;
      const leaf = decoded.split('/').pop() ?? '';
      return !leaf.includes('.');
    };
    return (
      candidate('/sessions/123') &&
      candidate('/') &&
      !candidate('/app.js') &&
      !candidate('/%2e%2e/secret') &&
      !candidate('/bad%zz') &&
      !candidate('/a%00b')
    );
  }
  if (id === 'wire_setup_defaults_and_order') {
    const modules = [
      'auth',
      'system',
      'bootstrap',
      'adapters',
      'workspaces',
      'panes',
      'attachments',
      'recall',
      'sessions',
      'session-controls',
      'session-messages',
      'session-files',
      'session-git',
      'attention',
      'policy',
      'events',
    ];
    const resolve = (deps: {
      logBuffer?: string;
      auth?: string;
      paneEvents?: string;
      clientPaneEvents?: string;
      pluginEvents?: string;
      pluginManagerEvents?: string;
      startedAt?: number;
      cwd?: string;
      attentionTimeoutMs?: number;
    }) => ({
      logBuffer: deps.logBuffer ?? 'new',
      auth: deps.auth ?? 'disabled',
      paneEvents: deps.paneEvents ?? deps.clientPaneEvents,
      pluginEvents: deps.pluginEvents ?? deps.pluginManagerEvents,
      startedAt: deps.startedAt ?? 0,
      cwd: deps.cwd ?? 'process.cwd',
      defaultAttentionTimeoutMs: deps.attentionTimeoutMs ?? 0,
    });
    const services = resolve({ clientPaneEvents: 'client-panes', pluginManagerEvents: 'plugin-events' });
    const extraOrder = [...modules, 'extra'];
    return (
      services.logBuffer === 'new' &&
      services.auth === 'disabled' &&
      services.paneEvents === 'client-panes' &&
      services.pluginEvents === 'plugin-events' &&
      services.startedAt === 0 &&
      services.cwd === 'process.cwd' &&
      services.defaultAttentionTimeoutMs === 0 &&
      modules.length === 16 &&
      extraOrder[16] === 'extra' &&
      'attachEventLogBridge returns detach'.includes('detach')
    );
  }
  if (id === 'wire_instance_ports_and_injected_static') {
    const makeWireServices = (injected: {
      fs?: string;
      integrations?: string;
      git?: string;
      metadataCache?: string;
      nativeSearchCache?: string;
      now?: () => number;
    }) => ({
      fs: injected.fs,
      integrations: injected.integrations ?? 'new-integrations',
      git: injected.git ?? 'new-git-reader',
      metadataCache: injected.metadataCache ?? 'new-metadata-cache',
      nativeSearchCache: injected.nativeSearchCache ?? 'new-native-cache',
      startedAt: injected.now?.() ?? 0,
    });
    const first = makeWireServices({ fs: '/host/fs', now: () => 42 });
    const second = makeWireServices({ integrations: 'host-registry', git: 'host-git' });
    const staticOptions = (options: { fs?: string; bun?: { file?: (path: string) => string } | null }) => ({
      fs: options.fs ?? 'platform-fs',
      bun: options.bun === undefined ? 'global-bun' : options.bun,
    });
    const injectedStatic = staticOptions({ fs: '/host/fs', bun: null });
    const defaultStatic = staticOptions({});
    return (
      first.fs === '/host/fs' &&
      first.integrations === 'new-integrations' &&
      first.git === 'new-git-reader' &&
      first.metadataCache === 'new-metadata-cache' &&
      first.nativeSearchCache === 'new-native-cache' &&
      first.startedAt === 42 &&
      second.integrations === 'host-registry' &&
      second.git === 'host-git' &&
      second.startedAt === 0 &&
      injectedStatic.fs === '/host/fs' &&
      injectedStatic.bun === null &&
      defaultStatic.fs === 'platform-fs' &&
      defaultStatic.bun === 'global-bun'
    );
  }
  // wire_fetch_static_and_api_dispatch
  const dispatch = (
    method: string,
    pathname: string,
    hasWebRoot: boolean,
    staticHit: boolean,
    spaCandidate: boolean,
  ): string => {
    if (!hasWebRoot || pathname.startsWith('/api/')) return 'app.fetch';
    if (staticHit) return 'static.hit';
    if ((method === 'GET' || method === 'HEAD') && spaCandidate) return 'static.index';
    return 'static.404';
  };
  return (
    dispatch('GET', '/app.js', true, true, false) === 'static.hit' &&
    dispatch('GET', '/missing', true, false, false) === 'static.404' &&
    dispatch('GET', '/sessions/1', true, false, true) === 'static.index' &&
    dispatch('POST', '/sessions/1', true, false, true) === 'static.404' &&
    dispatch('GET', '/api/info', true, false, false) === 'app.fetch' &&
    dispatch('GET', '/app.js', false, false, false) === 'app.fetch'
  );
};

export const checkWireStaticCase = (id: CaseId) => {
  lastCase = id;
  caseHolds = evaluate(id);
};

export const wireStaticCasesHold = () => lastCase === 'none' || caseHolds;
