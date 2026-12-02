#!/usr/bin/env node
/**
 * `dirijen-web` — the Dirijen web server.
 *
 * Promoted from `sample-web-client/server.ts` (PLAN.md slice W0) essentially
 * unchanged. Three jobs, in the order the PRD gives them (ch. 9 §9.2):
 *
 *   1. host ONE core instance (`createDirijen`);
 *   2. expose it over HTTP + SSE, mechanically (`src/server/wire.ts`);
 *   3. serve the chat UI from `public/`.
 *
 * It is a CLIENT of the Dirijen Protocol, so it chooses which wrappers to
 * install — core ships none. This package installs four (`WRAPPERS` below).
 *
 * It holds **no session state of its own** (R4). Restart it and every
 * conversation is still there, because core persisted it — that is the property
 * this sample exists to demonstrate.
 *
 *   node server.ts                       # http://127.0.0.1:8788
 *   node server.ts --port 9000 --host 0.0.0.0 --token s3cret
 *   node server.ts --state-dir ./tmp     # throw the sessions away afterwards
 */
import { createServer } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { CONTRACT_VERSION, createDirijen, type Dirijen } from '@dirijen/core';
import type { AgentAdapter } from '@dirijen/core/adapter';
import { type AdapterSpec, defineExecAdapter } from '@dirijen/exec';
import { createClientState } from './src/server/client-state.ts';
import {
  createDefaultHarnessProviders,
  type HarnessProvider,
  resolveHarnessProviders,
} from './src/server/harness-registry.ts';
import { HttpError, sendError } from './src/server/http.ts';
import { LogBuffer, tapStderrLogs } from './src/server/log-buffer.ts';
import { createWire, type WireModule } from './src/server/wire.ts';

const HERE = dirname(fileURLToPath(import.meta.url));

export interface StartOptions {
  port?: number;
  host?: string;
  /** Where core persists sessions and the event log. */
  stateDir?: string;
  /** Required for any non-loopback bind (ch. 9 §9.6). */
  token?: string;
  /** A turn that asks and is never answered must not hang forever. */
  turnTimeoutMs?: number;
  /** Silence the boot banner (the test wants clean output). */
  quiet?: boolean;
  /** Replace the default wrappers (an empty list runs with only `adapterSpecs`). */
  wrappers?: { adapters: AgentAdapter[]; adapterSpecs: AdapterSpec[] };
  /** Pluggable harness provider registry (used when `wrappers` is not supplied). */
  providers?: readonly HarnessProvider[];
  /** Additional Hono wire route modules mounted onto the API server. */
  extraModules?: readonly WireModule[];
  /**
   * Extra typed specs, registered after the wrappers.
   *
   * This is also how the test stays deterministic: it passes the fixture harness
   * instead of requiring a real CLI and an API key.
   */
  adapterSpecs?: AdapterSpec[];
}

export interface Running {
  url: string;
  port: number;
  host: string;
  dirijen: Dirijen;
  close(): Promise<void>;
}

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1', 'localhost']);

/** Constant-time compare, so the token check is not a timing oracle. */
function tokensMatch(expected: string, given: string): boolean {
  const a = Buffer.from(expected);
  const b = Buffer.from(given);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/** `Authorization: Bearer <t>` or `?token=<t>` — the latter so SSE works in a URL. */
function presentedToken(
  headers: Record<string, string | string[] | undefined>,
  searchParams: URLSearchParams,
): string | null {
  const auth = headers.authorization;
  if (typeof auth === 'string' && auth.toLowerCase().startsWith('bearer ')) {
    return auth.slice(7).trim();
  }
  return searchParams.get('token');
}

export async function startServer(opts: StartOptions = {}): Promise<Running> {
  const host = opts.host ?? '127.0.0.1';
  const port = opts.port ?? 8788;
  const stateDir = opts.stateDir ?? process.env.DIRIJEN_STATE_DIR ?? join(HERE, '.state');
  const turnTimeoutMs =
    opts.turnTimeoutMs ?? Number(process.env.DIRIJEN_WEB_TURN_TIMEOUT_MS ?? 5 * 60 * 1000);

  if (!LOOPBACK.has(host) && !opts.token) {
    throw new Error(
      `refusing to bind ${host} without a token — pass --token <secret> (or set DIRIJEN_WEB_TOKEN). ` +
        'A non-loopback bind exposes every session on this machine (PRD ch. 9 §9.6).',
    );
  }

  const logBuffer = new LogBuffer();
  const detachLogTap = tapStderrLogs(logBuffer);

  try {
    const wrappers = opts.wrappers
      ? { adapters: opts.wrappers.adapters ?? [], adapterSpecs: opts.wrappers.adapterSpecs ?? [] }
      : await resolveHarnessProviders(opts.providers ?? createDefaultHarnessProviders());
    const specs = [...wrappers.adapterSpecs, ...(opts.adapterSpecs ?? [])].map((spec) =>
      defineExecAdapter(spec),
    );
    const dirijen = await createDirijen({
      stateDir,
      // A human is watching a browser: unanswered attention should wait, not
      // silently resolve. Per-adapter capability still wins (only `agy` can ask).
      interactive: true,
      onNoAnswer: 'deny',
      strict: true,
      adapters: [...wrappers.adapters, ...specs],
    });

    const clientState = await createClientState(stateDir);
    const wire = createWire({
      dirijen,
      clientState,
      logBuffer,
      webRoot: join(HERE, 'public'),
      version: '0.1.0',
      startedAt: Date.now(),
      turnTimeoutMs,
      ...(opts.extraModules ? { extraModules: opts.extraModules } : {}),
    });

    const server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);

      // The token guard runs before routing, so not even a 404 is a probe surface.
      if (opts.token) {
        const given = presentedToken(req.headers, url.searchParams);
        if (!given || !tokensMatch(opts.token, given)) {
          sendError(res, new HttpError(401, 'UNAUTHORIZED', 'a token is required on this host'));
          return;
        }
        // Do not echo the token back in a Referer or a redirect.
        if (url.searchParams.has('token')) url.searchParams.delete('token');
      }

      void wire(req, res);
    });

    await new Promise<void>((ok, fail) => {
      const onError = (error: NodeJS.ErrnoException): void => {
        server.off('error', onError);
        fail(
          error.code === 'EADDRINUSE'
            ? new Error(`port ${port} is already in use — pass --port <n>`)
            : error,
        );
      };
      server.once('error', onError);
      server.listen(port, host, () => {
        server.off('error', onError);
        ok();
      });
    });

    const address = server.address();
    const actualPort = typeof address === 'object' && address !== null ? address.port : port;
    const displayHost = host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host;
    const url = `http://${displayHost.includes(':') ? `[${displayHost}]` : displayHost}:${actualPort}`;

    logBuffer.push({
      source: 'web',
      level: 'info',
      message: `dirijen web listening on ${url}`,
      data: { host, port: actualPort, stateDir, adapters: specs.length + wrappers.adapters.length },
    });

    if (!opts.quiet) {
      process.stdout.write(
        [
          '',
          `  dirijen web  ${url}`,
          `  contract ${CONTRACT_VERSION} · state ${stateDir}`,
          opts.token ? '  token required (Authorization: Bearer … or ?token=…)' : '  loopback only, no token',
          '',
          '  adapters are probed on demand — run `dirijen adapters` to see what is installed',
          '',
        ].join('\n'),
      );
    }

    let closing: Promise<void> | null = null;
    const close = (): Promise<void> => {
      closing ??= (async () => {
        detachLogTap();
        wire.dispose?.();
        await new Promise<void>((done) => {
          server.close(() => done());
          // An open SSE connection would otherwise keep `close` waiting forever.
          server.closeAllConnections();
        });
        await dirijen.close();
      })();
      return closing;
    };

    return { url, port: actualPort, host, dirijen, close };
  } catch (error) {
    detachLogTap();
    throw error;
  }
}

// --- CLI --------------------------------------------------------------------

function argValue(argv: string[], flag: string): string | undefined {
  const i = argv.indexOf(flag);
  return i >= 0 ? argv[i + 1] : undefined;
}

async function main(argv: string[]): Promise<void> {
  const portArg = argValue(argv, '--port');
  const turnArg = argValue(argv, '--turn-timeout');

  const running = await startServer({
    ...(portArg ? { port: Number(portArg) } : {}),
    ...(argValue(argv, '--host') ? { host: argValue(argv, '--host') as string } : {}),
    ...(argValue(argv, '--state-dir') ? { stateDir: resolve(argValue(argv, '--state-dir') as string) } : {}),
    ...(argValue(argv, '--token') ?? process.env.DIRIJEN_WEB_TOKEN
      ? { token: (argValue(argv, '--token') ?? process.env.DIRIJEN_WEB_TOKEN) as string }
      : {}),
    ...(turnArg ? { turnTimeoutMs: Number(turnArg) } : {}),
  });

  let stopping = false;
  const stop = (signal: string): void => {
    if (stopping) return;
    stopping = true;
    process.stdout.write(`\n  ${signal} — closing sessions and releasing ${'stateDir'}…\n`);
    void running.close().then(() => process.exit(0));
  };
  process.on('SIGINT', () => stop('SIGINT'));
  process.on('SIGTERM', () => stop('SIGTERM'));
}

// Run only when executed directly (`node server.ts`), not when imported by a test.
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error: unknown) => {
    process.stderr.write(`\n  ${error instanceof Error ? error.message : String(error)}\n\n`);
    process.exit(1);
  });
}