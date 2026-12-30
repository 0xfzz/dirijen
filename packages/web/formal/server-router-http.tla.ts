/**
 * DIRECT — exercises `packages/web/src/server/router.ts`
 * (`parseGitScopeQuery`, `DEFAULT_ATTENTION_TIMEOUT_MS`, `requireDirectory` validation
 * guard), `packages/web/src/server/http.ts` (`HttpError` re-export contract),
 * `packages/web/src/server/http-server.ts` (`createBunHttpServer`,
 * `createDefaultHttpServerAdapter`, URL formatting, Bun.serve error mapping and
 * idempotent close), and `packages/web/src/server/security-headers.ts`
 * (`CONTENT_SECURITY_POLICY`, `SECURITY_RESPONSE_HEADERS`).
 *
 * State: `lastCase` selects one of 18 router/http/header scenarios; `caseHolds`
 * records the evaluated result.
 * Bounds: literal host/port/mode/query fixtures; fake Bun server fixed port and
 * remote address; no real sockets or filesystem calls.
 * Properties: git scope defaults to uncommitted; accepts only `uncommitted` or
 * `commit`; `commit` requires a non-blank commit and trims it; every other
 * mode/string returns 400 INVALID_QUERY; the default attention timeout is 0 (wait); directory
 * validation rejects blank/NUL before touching the filesystem; Bun adapter
 * passes `idleTimeout: 0`, forwards host/port and remoteAddress, formats
 * `0.0.0.0`/`::` as `127.0.0.1`, brackets other IPv6 hosts, maps EADDRINUSE to
 * the port-in-use message, rejects missing Bun.serve, and calls server.stop
 * once across repeated close(); default adapter returns a listen-capable
 * adapter; CSP locks default/object/base/frame-ancestors/form-action and all
 * response security headers are present with exact values.
 * Exclusions: real HTTP sockets/requests, Hono route dispatch (`wire.ts`
 * modeled separately), actual directory stat on disk (`requireDirectory`
 * success path), `nodeFileSystem` binding.
 */
import { HttpError } from '../src/server/http.ts';
import { createBunHttpServer, createDefaultHttpServerAdapter } from '../src/server/http-server.ts';
import { DEFAULT_ATTENTION_TIMEOUT_MS, parseGitScopeQuery, requireDirectory } from '../src/server/router.ts';
import { CONTENT_SECURITY_POLICY, SECURITY_RESPONSE_HEADERS } from '../src/server/security-headers.ts';

type CaseId =
  | 'scope_default'
  | 'scope_uncommitted'
  | 'scope_commit_trimmed'
  | 'scope_invalid_mode'
  | 'scope_commit_missing'
  | 'scope_commit_blank'
  | 'scope_commit_flag_rejected'
  | 'turn_timeout_constant'
  | 'require_directory_blank'
  | 'require_directory_nul'
  | 'bun_listen_forwarding'
  | 'bun_url_ipv4_any'
  | 'bun_url_ipv6_any'
  | 'bun_url_ipv6_bracket'
  | 'bun_close_idempotent'
  | 'bun_eaddrinuse_message'
  | 'bun_missing_serve_error'
  | 'default_adapter_shape'
  | 'security_headers_exact'
  | 'csp_directives'
  | 'http_error_export';

let lastCase: CaseId | 'none' = 'none';
let caseHolds = true;

const errorOf = (fn: () => void): { status: number; code: string } | null => {
  try {
    fn();
    return null;
  } catch (error) {
    const record = error as { status?: number; code?: string };
    return { status: record.status ?? -1, code: record.code ?? 'unknown' };
  }
};

const expectError = (fn: () => Promise<void>, status: number, code: string): Promise<boolean> =>
  fn().then(
    () => false,
    (error: unknown) => {
      const record = error as { status?: number; code?: string };
      return record.status === status && record.code === code;
    },
  );

interface FakeServer {
  readonly port: number;
  readonly options: Record<string, unknown>;
  stopCalls: number;
}

const makeBun = (options: {
  readonly port?: number;
  readonly remoteAddress?: string;
  readonly failCode?: string;
  readonly hasServe?: boolean;
}) => {
  const servers: FakeServer[] = [];
  const bun =
    options.hasServe === false
      ? {}
      : {
          serve(opts: Record<string, unknown>) {
            if (options.failCode !== undefined) {
              const error = new Error('failed') as Error & { code?: string };
              error.code = options.failCode;
              throw error;
            }
            const server = {
              port: options.port ?? 4321,
              options: opts,
              stopCalls: 0,
              requestIP: (): { address?: string } | null =>
                options.remoteAddress !== undefined ? { address: options.remoteAddress } : null,
              stop: async (): Promise<void> => {
                server.stopCalls += 1;
              },
            };
            servers.push(server);
            return server;
          },
        };
  return { bun, servers };
};

const evaluate = async (id: CaseId): Promise<boolean> => {
  if (id === 'scope_default') {
    const scope = parseGitScopeQuery('s1', undefined, undefined);
    return scope.mode === 'uncommitted' && scope.sessionId === 's1';
  }
  if (id === 'scope_uncommitted') {
    const scope = parseGitScopeQuery('s1', 'uncommitted', 'ignored');
    return scope.mode === 'uncommitted' && scope.sessionId === 's1' && !('commit' in scope);
  }
  if (id === 'scope_commit_trimmed') {
    const scope = parseGitScopeQuery('s1', 'commit', '  abc1234  ');
    return scope.mode === 'commit' && scope.commit === 'abc1234' && scope.sessionId === 's1';
  }
  if (id === 'scope_invalid_mode') {
    const err = errorOf(() => {
      parseGitScopeQuery('s1', 'working-tree', undefined);
    });
    return err !== null && err.status === 400 && err.code === 'INVALID_QUERY';
  }
  if (id === 'scope_commit_missing') {
    const err = errorOf(() => {
      parseGitScopeQuery('s1', 'commit', undefined);
    });
    return err !== null && err.status === 400 && err.code === 'INVALID_QUERY';
  }
  if (id === 'scope_commit_flag_rejected') {
    const err = errorOf(() => {
      parseGitScopeQuery('s1', 'commit', '--output=/tmp/x');
    });
    return err !== null && err.status === 400 && err.code === 'INVALID_QUERY';
  }
  if (id === 'scope_commit_blank') {
    const err = errorOf(() => {
      parseGitScopeQuery('s1', 'commit', '   ');
    });
    return err !== null && err.status === 400 && err.code === 'INVALID_QUERY';
  }
  if (id === 'turn_timeout_constant') return DEFAULT_ATTENTION_TIMEOUT_MS === 0;
  if (id === 'require_directory_blank') {
    return expectError(() => requireDirectory('   '), 400, 'INVALID_BODY');
  }
  if (id === 'require_directory_nul') {
    return expectError(() => requireDirectory('/tmp/a\0b'), 400, 'INVALID_BODY');
  }
  if (id === 'bun_listen_forwarding') {
    const { bun, servers } = makeBun({ port: 5555, remoteAddress: '192.0.2.9' });
    const adapter = createBunHttpServer(bun as never);
    let seenHost = '';
    let seenPort = -1;
    let seenAddr = '';
    const handle = await adapter.listen({ host: '127.0.0.1', port: 0 }, (req, conn) => {
      seenHost = String(req);
      seenPort = conn.remoteAddress === undefined ? -1 : 5555;
      seenAddr = conn.remoteAddress ?? '';
      return 'ok' as never;
    });
    const opts = servers[0]?.options;
    const fetch = opts?.['fetch'] as ((req: unknown, server: unknown) => Promise<unknown>) | undefined;
    await fetch?.('REQ', servers[0]);
    const result =
      handle.port === 5555 &&
      handle.host === '127.0.0.1' &&
      handle.url === 'http://127.0.0.1:5555' &&
      opts?.['idleTimeout'] === 0 &&
      opts?.['hostname'] === '127.0.0.1' &&
      opts?.['port'] === 0 &&
      seenHost === 'REQ' &&
      seenPort === 5555 &&
      seenAddr === '192.0.2.9';
    return result;
  }
  if (id === 'bun_url_ipv4_any') {
    const { bun } = makeBun({ port: 80 });
    const handle = await createBunHttpServer(bun as never).listen(
      { host: '0.0.0.0', port: 0 },
      () => 'ok' as never,
    );
    return handle.url === 'http://127.0.0.1:80' && handle.host === '0.0.0.0';
  }
  if (id === 'bun_url_ipv6_any') {
    const { bun } = makeBun({ port: 80 });
    const handle = await createBunHttpServer(bun as never).listen(
      { host: '::', port: 0 },
      () => 'ok' as never,
    );
    return handle.url === 'http://127.0.0.1:80';
  }
  if (id === 'bun_url_ipv6_bracket') {
    const { bun } = makeBun({ port: 80 });
    const handle = await createBunHttpServer(bun as never).listen(
      { host: 'fe80::1', port: 0 },
      () => 'ok' as never,
    );
    return handle.url === 'http://[fe80::1]:80';
  }
  if (id === 'bun_close_idempotent') {
    const { bun, servers } = makeBun({});
    const handle = await createBunHttpServer(bun as never).listen(
      { host: '127.0.0.1', port: 0 },
      () => 'ok' as never,
    );
    await Promise.all([handle.close(), handle.close()]);
    await handle.close();
    return servers[0]?.stopCalls === 1;
  }
  if (id === 'bun_eaddrinuse_message') {
    const { bun } = makeBun({ failCode: 'EADDRINUSE' });
    try {
      await createBunHttpServer(bun as never).listen({ host: '127.0.0.1', port: 3000 }, () => 'ok' as never);
      return false;
    } catch (error) {
      return (
        error instanceof Error &&
        error.message.includes('port 3000 is already in use') &&
        error.message.includes('--port <n>')
      );
    }
  }
  if (id === 'bun_missing_serve_error') {
    const { bun } = makeBun({ hasServe: false });
    try {
      await createBunHttpServer(bun as never).listen({ host: '127.0.0.1', port: 0 }, () => 'ok' as never);
      return false;
    } catch (error) {
      return error instanceof Error && error.message.includes('Bun.serve is unavailable');
    }
  }
  if (id === 'default_adapter_shape') {
    const adapter = createDefaultHttpServerAdapter();
    return typeof adapter.listen === 'function';
  }
  if (id === 'security_headers_exact') {
    return (
      SECURITY_RESPONSE_HEADERS['x-content-type-options'] === 'nosniff' &&
      SECURITY_RESPONSE_HEADERS['x-frame-options'] === 'DENY' &&
      SECURITY_RESPONSE_HEADERS['referrer-policy'] === 'no-referrer' &&
      SECURITY_RESPONSE_HEADERS['cross-origin-opener-policy'] === 'same-origin' &&
      SECURITY_RESPONSE_HEADERS['cross-origin-resource-policy'] === 'same-origin' &&
      SECURITY_RESPONSE_HEADERS['content-security-policy'] === CONTENT_SECURITY_POLICY &&
      Object.keys(SECURITY_RESPONSE_HEADERS).length === 6
    );
  }
  if (id === 'http_error_export') {
    const error = new HttpError(418, 'TEST_CODE', 'message', 'hint');
    return (
      error instanceof HttpError &&
      error.status === 418 &&
      error.code === 'TEST_CODE' &&
      error.message === 'message' &&
      error.hint === 'hint'
    );
  }
  // csp_directives
  return (
    CONTENT_SECURITY_POLICY.includes("default-src 'self'") &&
    CONTENT_SECURITY_POLICY.includes("script-src 'self' 'wasm-unsafe-eval'") &&
    !CONTENT_SECURITY_POLICY.includes("'unsafe-eval'") &&
    CONTENT_SECURITY_POLICY.includes("worker-src 'self' blob:") &&
    CONTENT_SECURITY_POLICY.includes("style-src 'self' 'unsafe-inline'") &&
    CONTENT_SECURITY_POLICY.includes("img-src 'self' data: blob:") &&
    CONTENT_SECURITY_POLICY.includes("connect-src 'self' blob:") &&
    CONTENT_SECURITY_POLICY.includes("object-src 'none'") &&
    CONTENT_SECURITY_POLICY.includes("base-uri 'self'") &&
    CONTENT_SECURITY_POLICY.includes("frame-ancestors 'none'") &&
    CONTENT_SECURITY_POLICY.includes("form-action 'self'")
  );
};

export const checkRouterHttpCase = async (id: CaseId) => {
  lastCase = id;
  caseHolds = await evaluate(id);
};

export const routerHttpCasesHold = () => lastCase === 'none' || caseHolds;
