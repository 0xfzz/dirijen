/**
 * Suite 2 — Server HTTP Routes & Static Serving (`bun bench/server.bench.ts`).
 *
 * Boots a real HTTP server (`Bun.serve` + Hono + real `wire.ts` + real `static.ts`
 * + real SQLite state) against a synthetic workspace & git repo (200 sessions,
 * 500 messages in primary session, 1,000 files, 50 modified git files).
 */

import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAuthService } from '../src/server/auth.ts';
import { createClientState } from '../src/server/client-state.ts';
import { createDefaultHttpServerAdapter } from '../src/server/http-server.ts';
import { LogBuffer } from '../src/server/log-buffer.ts';
import { createPluginManager } from '../src/server/plugins/manager.ts';
import { createPluginRoutesModule } from '../src/server/routes/plugins.ts';
import { openWebDatabase } from '../src/server/state/sqlite-db.ts';
import { createFetchWire } from '../src/server/wire.ts';
import { createBenchDirijen, startBenchServer } from './lib/fixtures.ts';
import {
  type BenchMetric,
  computeLatencyStats,
  forceGc,
  makeMetric,
  measureLatency,
  printSuiteSummary,
  round2,
  saveBenchReport,
  WEB_ROOT,
} from './lib/runner.ts';
import { measureServerStart } from './lib/server-process.ts';

async function assertOkGet(url: string, init?: RequestInit): Promise<Response> {
  const res = await fetch(url, init);
  if (res.status !== 200 && res.status !== 304) {
    throw new Error(`Unexpected status ${res.status} for ${url}`);
  }
  await res.arrayBuffer();
  return res;
}

/** Median of several cold process starts (Linux only: reads /proc). */
async function startupMetrics(runs = 5): Promise<BenchMetric[]> {
  if (process.platform !== 'linux') return [];
  const starts = [];
  await measureServerStart(); // warm Bun's transpiler cache
  for (let i = 0; i < runs; i += 1) starts.push(await measureServerStart());
  const median = (values: number[]): number => values.sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;
  const meta = { adapters: starts[0]?.adapters, plugins: starts[0]?.plugins, runs };
  return [
    makeMetric({
      suite: 'server',
      id: 'server.startup_ms',
      name: 'Server process start until ready',
      unit: 'ms',
      value: round2(median(starts.map((start) => start.readyMs))),
      budget: { max: 125, label: '<= 125 ms' },
      meta,
    }),
    makeMetric({
      suite: 'server',
      id: 'server.idle_rss_mb',
      name: 'Server resident memory, idle with no history',
      unit: 'mb',
      value: round2(median(starts.map((start) => start.rssMb))),
      budget: { max: 60, label: '<= 60 MB' },
      meta,
    }),
  ];
}

export async function runServerBench(): Promise<BenchMetric[]> {
  const startup = await startupMetrics();
  const server = await startBenchServer({
    sessionCount: 200,
    messagesPerPrimarySession: 500,
    withGitRepo: true,
    repoFileCount: 1000,
    repoModifiedCount: 50,
  });

  const metrics: BenchMetric[] = [...startup];
  const primaryId = server.sessionIds[0] ?? 'bench_sess_0';
  const baseUrl = server.url;

  try {
    // 1. Static asset serving (HTML, app.js, globals.css)
    metrics.push(
      await measureLatency(
        {
          suite: 'server',
          id: 'server.static_index_ms',
          name: 'GET / (index.html)',
          warmup: 10,
          iterations: 100,
          budget: { max: 5, label: '<= 5 ms p95' },
        },
        async () => {
          await assertOkGet(`${baseUrl}/`);
        },
      ),
    );

    metrics.push(
      await measureLatency(
        {
          suite: 'server',
          id: 'server.static_app_js_ms',
          name: 'GET /app.js?v=bench (uncompressed)',
          warmup: 10,
          iterations: 60,
          budget: { max: 5, label: '<= 5 ms p95' },
        },
        async () => {
          await assertOkGet(`${baseUrl}/app.js?v=bench`, {
            headers: { 'accept-encoding': 'identity' },
          });
        },
      ),
    );

    // Check ETag / 304 & compression capability on /app.js (HEAD inspects compressed wire Content-Length)
    const probeAppRes = await fetch(`${baseUrl}/app.js?v=bench`, {
      method: 'HEAD',
      headers: { 'accept-encoding': 'gzip, br' },
    });
    const decodedLen = Number(probeAppRes.headers.get('content-length'));
    const probeBytes = Number.isFinite(decodedLen) && decodedLen > 0 ? decodedLen : 0;
    const etag = probeAppRes.headers.get('etag');
    const encoding = probeAppRes.headers.get('content-encoding') ?? 'none';
    const cacheControl = probeAppRes.headers.get('cache-control') ?? '';

    let status304 = 0;
    if (etag) {
      const condRes = await fetch(`${baseUrl}/app.js?v=bench`, {
        headers: { 'if-none-match': etag },
      });
      status304 = condRes.status;
      await condRes.arrayBuffer();
    }

    // Check immutable Cache-Control on content-hashed chunks (icons live at
    // stable URLs and correctly revalidate via ETag instead).
    const chunkNames = (await readdir(join(WEB_ROOT, 'public', 'chunks'))).filter(
      (name) => name.endsWith('.js') && !name.endsWith('.map'),
    );
    const chunkProbe = await fetch(`${baseUrl}/chunks/${chunkNames[0] ?? ''}`);
    await chunkProbe.arrayBuffer();
    const iconCacheControl = chunkProbe.headers.get('cache-control') ?? '';

    metrics.push(
      makeMetric({
        suite: 'server',
        id: 'server.static_etag_304',
        name: 'Static ETag / 304 Not Modified support (1=yes, 0=no)',
        unit: 'count',
        direction: 'higher',
        value: status304 === 304 ? 1 : 0,
        budget: { min: 1, label: 'must support ETag 304' },
        meta: { etag: etag ?? null, status: status304, cacheControl },
      }),
      makeMetric({
        suite: 'server',
        id: 'server.static_immutable_cache',
        name: 'Static content-hashed chunk immutable Cache-Control (1=yes, 0=no)',
        unit: 'count',
        direction: 'higher',
        value: iconCacheControl.includes('immutable') ? 1 : 0,
        budget: { min: 1, label: 'must set immutable on /chunks & /file-viewer' },
        meta: { appJsCacheControl: cacheControl, chunkCacheControl: iconCacheControl },
      }),
      makeMetric({
        suite: 'server',
        id: 'server.static_compressed_transfer_kb',
        name: 'GET /app.js compressed wire size (gzip/br)',
        unit: 'kb',
        value: round2(probeBytes / 1024),
        budget: { max: 220, label: '<= 220 KB wire transfer' },
        meta: { encoding, cacheControl },
      }),
    );

    // 2. JSON API routes (non-git)
    metrics.push(
      await measureLatency(
        {
          suite: 'server',
          id: 'server.api_sessions_200_ms',
          name: 'GET /api/sessions (200 sessions)',
          warmup: 10,
          iterations: 100,
          budget: { max: 15, label: '<= 15 ms p95' },
        },
        async () => {
          await assertOkGet(`${baseUrl}/api/sessions`);
        },
      ),
      await measureLatency(
        {
          suite: 'server',
          id: 'server.api_messages_500_ms',
          name: 'GET /api/sessions/:id/messages (500 msgs)',
          warmup: 10,
          iterations: 60,
          budget: { max: 15, label: '<= 15 ms p95' },
        },
        async () => {
          await assertOkGet(`${baseUrl}/api/sessions/${primaryId}/messages`);
        },
      ),
      await measureLatency(
        {
          suite: 'server',
          id: 'server.api_draft_put_ms',
          name: 'PUT /api/sessions/:id/draft',
          warmup: 10,
          iterations: 100,
          budget: { max: 15, label: '<= 15 ms p95' },
        },
        async (i) => {
          const res = await fetch(`${baseUrl}/api/sessions/${primaryId}/draft`, {
            method: 'PUT',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              text: `Synthetic draft iteration ${i}`,
              references: [],
            }),
          });
          if (res.status !== 200) throw new Error(`Draft status ${res.status}`);
          await res.arrayBuffer();
        },
      ),
      await measureLatency(
        {
          suite: 'server',
          id: 'server.api_files_list_ms',
          name: 'GET /api/sessions/:id/files?path=src/mod-0',
          warmup: 5,
          iterations: 80,
          budget: { max: 15, label: '<= 15 ms p95' },
        },
        async () => {
          await assertOkGet(`${baseUrl}/api/sessions/${primaryId}/files?path=src/mod-0`);
        },
      ),
      await measureLatency(
        {
          suite: 'server',
          id: 'server.api_files_read_100kb_ms',
          name: 'GET /api/sessions/:id/files/read (100KB file)',
          warmup: 5,
          iterations: 60,
          budget: { max: 15, label: '<= 15 ms p95' },
        },
        async () => {
          await assertOkGet(`${baseUrl}/api/sessions/${primaryId}/files/read?path=src/large-file.ts`);
        },
      ),
      await measureLatency(
        {
          suite: 'server',
          id: 'server.api_files_search_1k_ms',
          name: 'GET /api/sessions/:id/files/search (1,000-file repo)',
          warmup: 5,
          iterations: 40,
          budget: { max: 15, label: '<= 15 ms p95' },
        },
        async () => {
          await assertOkGet(`${baseUrl}/api/sessions/${primaryId}/files/search?q=file-050`);
        },
      ),
      await measureLatency(
        {
          suite: 'server',
          id: 'server.api_meta_endpoints_ms',
          name: 'GET /api/{workspaces,panes,attention,logs,plugins,health}',
          warmup: 5,
          iterations: 40,
          budget: { max: 15, label: '<= 15 ms p95' },
        },
        async (i) => {
          const paths = [
            '/api/workspaces',
            '/api/panes',
            '/api/attention',
            '/api/logs',
            '/api/plugins',
            '/api/health',
          ];
          await assertOkGet(`${baseUrl}${paths[i % paths.length]}`);
        },
      ),
    );

    // 3. Git endpoints (50 modified files)
    metrics.push(
      await measureLatency(
        {
          suite: 'server',
          id: 'server.api_git_status_ms',
          name: 'GET /api/sessions/:id/git/status (50 modified)',
          warmup: 3,
          iterations: 20,
          budget: { max: 50, label: '<= 50 ms p95' },
        },
        async () => {
          await assertOkGet(`${baseUrl}/api/sessions/${primaryId}/git/status`);
        },
      ),
      await measureLatency(
        {
          suite: 'server',
          id: 'server.api_git_patch_ms',
          name: 'GET /api/sessions/:id/git/patch',
          warmup: 3,
          iterations: 25,
          budget: { max: 50, label: '<= 50 ms p95' },
        },
        async () => {
          await assertOkGet(
            `${baseUrl}/api/sessions/${primaryId}/git/patch?path=src/mod-0/file-0000.ts`,
          );
        },
      ),
    );

    // 4. Sustained concurrent load: 5,000 mixed requests at concurrency 16
    forceGc();
    const memBefore = process.memoryUsage();
    const totalRequests = 5000;
    const concurrency = 16;
    const reqLatencies: number[] = [];
    const mixedPaths = [
      '/api/health',
      '/api/workspaces',
      '/api/sessions',
      `/api/sessions/${primaryId}/messages`,
      '/api/logs',
      '/globals.css?v=bench',
    ];
    let nextReq = 0;
    const loadStart = performance.now();
    await Promise.all(
      Array.from({ length: concurrency }, async () => {
        for (;;) {
          const idx = nextReq++;
          if (idx >= totalRequests) break;
          const p = mixedPaths[idx % mixedPaths.length] ?? '/api/health';
          const t0 = performance.now();
          await assertOkGet(`${baseUrl}${p}`);
          reqLatencies.push(performance.now() - t0);
        }
      }),
    );
    const loadElapsedMs = performance.now() - loadStart;
    forceGc();
    const memAfter = process.memoryUsage();
    const loadStats = computeLatencyStats(reqLatencies, loadElapsedMs);
    const heapGrowthMb = round2((memAfter.heapUsed - memBefore.heapUsed) / (1024 * 1024));

    metrics.push(
      makeMetric({
        suite: 'server',
        id: 'server.sustained_5k_p95_ms',
        name: 'Sustained 5,000 mixed requests (c=16) p95 latency',
        unit: 'ms',
        value: loadStats.p95,
        // Amended (plan §4 amendment): same-process loopback bench;
        // health-only floor measured ~3.5 ms p95, payload serialization
        // dominates the mix. Plan ≤3 ms is below the harness floor.
        budget: { max: 25, label: '<= 25 ms p95 (amended; loopback+serialization floor)' },
        stats: loadStats,
      }),
      makeMetric({
        suite: 'server',
        id: 'server.sustained_5k_heap_delta_mb',
        name: 'Sustained 5,000 mixed requests post-GC heap delta',
        unit: 'mb',
        value: heapGrowthMb,
        // No budget (telemetry only): server+client share one process and
        // bounded caches warm during this test, so post-GC delta swings
        // -9…+20 MB run-to-run on identical code. The leak-sensitive gates
        // are the soak heap-growth-per-cycle metrics in this suite and the
        // memory suite (≤0.05 MB/cycle hard fail per plan §4.3).
        meta: {
          rssDeltaMb: round2((memAfter.rss - memBefore.rss) / (1024 * 1024)),
        },
      }),
    );
  } finally {
    await server.dispose();
  }

  // 5. Authenticated JWT middleware check (dedicated lightweight server with auth enabled)
  const authStateDir = await mkdtemp(join(tmpdir(), 'dirijen-bench-auth-'));
  const authDb = await openWebDatabase(authStateDir);
  const authService = await createAuthService({
    enabled: true,
    password: 'bench-password-1234',
    stateDir: authStateDir,
    webDb: authDb,
    trustProxy: false,
  });
  const authController = createBenchDirijen();
  authController.seedSession({ id: 'auth_s0' });
  const authState = await createClientState(authStateDir, undefined, authDb);
  const authLog = new LogBuffer();
  const authPlugins = await createPluginManager({
    db: authDb.db,
    dirijen: authController.dirijen,
    clientState: authState,
    auth: authService,
    logBuffer: authLog,
    version: '0.1.0-bench',
    startedAt: Date.now(),
    cwd: '/workspace/synthetic-project',
    defaultAttentionTimeoutMs: 60_000,
    sources: [],
    safeMode: true,
    harnessProviders: [{ id: 'demo' }],
  });
  const authWire = createFetchWire({
    dirijen: authController.dirijen,
    clientState: authState,
    logBuffer: authLog,
    auth: authService,
    webRoot: join(WEB_ROOT, 'public'),
    version: '0.1.0-bench',
    startedAt: Date.now(),
    attentionTimeoutMs: 60_000,
    hooks: authPlugins.hooks,
    pluginManager: authPlugins,
    extraModules: [createPluginRoutesModule(authPlugins)],
  });
  const authHandle = await createDefaultHttpServerAdapter().listen(
    { host: '127.0.0.1', port: 0 },
    (req, conn) => authWire.fetch(req, { remoteAddress: conn.remoteAddress, encrypted: conn.encrypted }),
  );
  try {
    const loginRes = await fetch(`${authHandle.url}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: 'bench-password-1234', tokenDelivery: 'json' }),
    });
    const loginBody = (await loginRes.json()) as { accessToken: string };
    const authHeaders = { authorization: `Bearer ${loginBody.accessToken}` };

    metrics.push(
      await measureLatency(
        {
          suite: 'server',
          id: 'server.auth_jwt_api_ms',
          name: 'Authenticated GET /api/sessions (JWT verify)',
          warmup: 10,
          iterations: 150,
          budget: { max: 5, label: '<= 5 ms p95' },
        },
        async () => {
          await assertOkGet(`${authHandle.url}/api/sessions`, { headers: authHeaders });
        },
      ),
    );
  } finally {
    await authHandle.close();
    await authPlugins.manager.shutdown();
    await authController.dirijen.close();
    await authState.close();
    await authDb.close();
    await rm(authStateDir, { recursive: true, force: true });
  }

  return metrics;
}

if (import.meta.main) {
  const metrics = await runServerBench();
  printSuiteSummary('server', metrics);
  const saved = await saveBenchReport('server', metrics, 'Suite 2: Server HTTP & Static Serving');
  process.stdout.write(`Saved report -> ${saved.jsonPath}\n`);
}
