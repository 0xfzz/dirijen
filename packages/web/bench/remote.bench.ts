/**
 * Suite 7 — Remote Access Budgets (`bun bench/remote.bench.ts`).
 *
 * Proves the shell can boot over a slow link without a browser: sequential
 * request levels and redirects derived from `public/index.html`, compressed
 * wire bytes for the boot assets and bootstrap payload, session-open bytes,
 * HTML latency through a zero-dependency TCP latency proxy (regional 40 ms,
 * remote 150 ms, worst-case 300 ms RTT), and SSE frame sizes.
 */

import { readFile } from 'node:fs/promises';
import { request as httpRequest, type IncomingHttpHeaders } from 'node:http';
import { connect as tcpConnect, createServer as createTcpServer, type Socket } from 'node:net';
import { join } from 'node:path';
import { startBenchServer } from './lib/fixtures.ts';
import { runRemoteBrowserMetrics } from './remote-browser.bench.ts';
import {
  type BenchMetric,
  computeLatencyStats,
  gateExitCode,
  gateRequested,
  makeMetric,
  percentile,
  printSuiteSummary,
  round2,
  saveBenchReport,
  WEB_ROOT,
} from './lib/runner.ts';

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

interface RawHttpResult {
  readonly status: number;
  readonly headers: IncomingHttpHeaders;
  readonly body: Buffer;
}

function headerValue(headers: IncomingHttpHeaders, name: string): string {
  const value = headers[name];
  if (Array.isArray(value)) return value.join(', ');
  return value ?? '';
}

/** Raw HTTP GET (no transparent decompression) so body length is true wire bytes. */
function rawHttpGet(port: number, path: string, timeoutMs = 10_000): Promise<RawHttpResult> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        host: '127.0.0.1',
        port,
        path,
        method: 'GET',
        headers: { 'accept-encoding': 'br, gzip', connection: 'close' },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
        res.on('end', () =>
          resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }),
        );
        res.on('error', reject);
      },
    );
    req.setTimeout(timeoutMs, () =>
      req.destroy(new Error(`raw GET ${path} timed out after ${timeoutMs} ms`)),
    );
    req.on('error', reject);
    req.end();
  });
}

interface LatencyProxy {
  readonly port: number;
  readonly close: () => Promise<void>;
}

/**
 * Zero-dependency TCP proxy that delays every chunk by RTT/2 in each
 * direction (so a request/response costs one full RTT of added latency),
 * preserving per-direction byte order. With `downlinkKbps` set, the
 * server→client direction is additionally serialized at that rate
 * (token-scheduled per chunk), modelling a bandwidth-capped remote link.
 */
function startLatencyProxy(targetPort: number, rttMs: number, downlinkKbps?: number): Promise<LatencyProxy> {
  const halfMs = rttMs / 2;
  const sockets = new Set<Socket>();
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const server = createTcpServer();

  server.on('connection', (client) => {
    const upstream = tcpConnect({ host: '127.0.0.1', port: targetPort });
    sockets.add(client);
    sockets.add(upstream);

    const pipeDelayed = (src: Socket, dst: Socket, rateKbps?: number): void => {
      let nextInSeq = 0;
      let nextOutSeq = 0;
      let nextFreeAtMs = 0;
      let srcEnded = false;
      const pending = new Map<number, Buffer>();
      // Flush-then-FIN: end the destination only once every delayed chunk
      // has been written, so teardown never discards buffered bytes.
      const maybeEndDst = (): void => {
        if (srcEnded && pending.size === 0 && !dst.destroyed && !dst.writableEnded) dst.end();
      };
      src.on('data', (chunk: Buffer) => {
        const seq = nextInSeq;
        nextInSeq += 1;
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        pending.set(seq, buf);
        let delayMs = halfMs;
        if (rateKbps !== undefined && rateKbps > 0) {
          const now = Date.now();
          const startAt = Math.max(now, nextFreeAtMs);
          nextFreeAtMs = startAt + (buf.length * 8) / rateKbps;
          delayMs = halfMs + (startAt - now);
        }
        const timer = setTimeout(() => {
          timers.delete(timer);
          let buffered = pending.get(nextOutSeq);
          while (buffered !== undefined) {
            pending.delete(nextOutSeq);
            nextOutSeq += 1;
            if (!dst.destroyed) dst.write(buffered);
            buffered = pending.get(nextOutSeq);
          }
          maybeEndDst();
        }, delayMs);
        timers.add(timer);
      });
      src.on('end', () => {
        srcEnded = true;
        maybeEndDst();
      });
      src.on('error', () => {
        if (!dst.destroyed) dst.destroy();
      });
    };

    pipeDelayed(client, upstream);
    pipeDelayed(upstream, client, downlinkKbps);
    client.on('close', () => sockets.delete(client));
    upstream.on('close', () => sockets.delete(upstream));
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (address === null || typeof address === 'string') {
        reject(new Error('latency proxy failed to bind a TCP port'));
        return;
      }
      resolve({
        port: address.port,
        close: () =>
          new Promise<void>((rawResolve) => {
            for (const timer of timers) clearTimeout(timer);
            timers.clear();
            for (const socket of sockets) socket.destroy();
            sockets.clear();
            server.close(() => rawResolve());
          }),
      });
    });
  });
}

interface CriticalAssets {
  readonly urls: readonly string[];
  readonly scriptUrls: readonly string[];
  readonly stylesheetUrls: readonly string[];
}

/**
 * Transitive *static* JS chunk URLs (chunks/*.js) reachable from the given
 * script URLs via `import ... from "./main-*.js"` edges. Dynamic
 * `import("./chunks/lazy-*.js")` edges are deliberately excluded — they are
 * not boot-blocking. Reads the actual served bundle so boot wire-byte
 * accounting cannot ignore shell code that was split into chunks.
 */
async function collectTransitiveBootChunks(scriptUrls: readonly string[]): Promise<string[]> {
  const found = new Set<string>();
  const visited = new Set<string>();
  const queue: string[] = [];
  for (const url of scriptUrls) {
    const pathname = url.split('?')[0] ?? url;
    if (pathname.startsWith('/') && pathname.endsWith('.js')) queue.push(pathname);
  }
  while (queue.length > 0) {
    const p = queue.shift();
    if (p === undefined || visited.has(p)) continue;
    visited.add(p);
    let text: string;
    try {
      text = await readFile(join(WEB_ROOT, 'public', p.replace(/^\//, '')), 'utf8');
    } catch {
      continue;
    }
    for (const match of text.matchAll(/(?:from|import)\s*["'](\.\/[^"']+\.js)["']/g)) {
      const rel = match[1];
      if (rel === undefined) continue;
      const dir = p.slice(0, p.lastIndexOf('/') + 1);
      const resolved = `${dir}${rel.slice(2)}`;
      if (found.has(resolved)) continue;
      found.add(resolved);
      queue.push(resolved);
    }
  }
  return [...found].sort();
}

/** Distinct critical (boot-blocking) asset URLs referenced by the shell HTML. */
function parseCriticalAssets(html: string): CriticalAssets {
  const scriptUrls = new Set<string>();
  const stylesheetUrls = new Set<string>();
  const preloadUrls = new Set<string>();

  for (const match of html.matchAll(/<script\b[^>]*\bsrc=["']([^"']+)["'][^>]*>/gi)) {
    if (match[1]) scriptUrls.add(match[1]);
  }
  for (const match of html.matchAll(/<link\b[^>]*>/gi)) {
    const tag = match[0];
    const href = /\bhref=["']([^"']+)["']/i.exec(tag)?.[1];
    if (!href) continue;
    if (/\brel=["'][^"']*stylesheet[^"']*["']/i.test(tag)) stylesheetUrls.add(href);
    else if (/\brel=["'][^"']*(?:module)?preload[^"']*["']/i.test(tag)) preloadUrls.add(href);
  }

  const urls = [...new Set([...scriptUrls, ...stylesheetUrls, ...preloadUrls])];
  return { urls, scriptUrls: [...scriptUrls], stylesheetUrls: [...stylesheetUrls] };
}

function resolveRedirectLocation(currentPath: string, location: string): string {
  if (location.startsWith('http://') || location.startsWith('https://')) {
    try {
      const url = new URL(location);
      return `${url.pathname}${url.search}`;
    } catch {
      return location;
    }
  }
  if (location.startsWith('/')) return location;
  const base = currentPath.slice(0, currentPath.lastIndexOf('/') + 1);
  return `${base}${location}`;
}

interface SseFrameSizes {
  readonly sizes: readonly number[];
  readonly frames: number;
}

async function collectSseFrameSizes(
  originUrl: string,
  sessionId: string,
  pushDelta: (text: string) => void,
  pushedCount: number,
  collectWindowMs: number,
): Promise<SseFrameSizes> {
  const controller = new AbortController();
  const connectTimer = setTimeout(() => controller.abort(), 3_000);
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  const sizes: number[] = [];
  try {
    const res = await fetch(
      `${originUrl}/api/events?sessionId=${encodeURIComponent(sessionId)}&backfill=0`,
      { signal: controller.signal, headers: { accept: 'text/event-stream' } },
    );
    clearTimeout(connectTimer);
    if (!res.ok || !res.body) throw new Error(`SSE connect failed (${res.status})`);
    reader = res.body.getReader();
    const decoder = new TextDecoder();
    const encoder = new TextEncoder();
    let buffer = '';

    const readTask = (async () => {
      try {
        for (;;) {
          const { value, done } = await reader!.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let cut = buffer.indexOf('\n\n');
          while (cut >= 0) {
            const frame = buffer.slice(0, cut);
            buffer = buffer.slice(cut + 2);
            if (frame.trim().length > 0) sizes.push(encoder.encode(frame).length + 2);
            cut = buffer.indexOf('\n\n');
          }
        }
      } catch {
        // Aborted intentionally when collection ends.
      }
    })();
    void readTask;

    const started = performance.now();
    for (let i = 0; i < pushedCount; i += 1) {
      pushDelta(`remote-token-${i} `);
    }
    // With delta coalescing the frame count is smaller than the delta count;
    // stop once the stream has been quiet for 300 ms (or the window closes).
    let lastCount = -1;
    let quietSince = Date.now();
    while (performance.now() - started < collectWindowMs) {
      if (sizes.length >= pushedCount) break;
      if (sizes.length !== lastCount) {
        lastCount = sizes.length;
        quietSince = Date.now();
      } else if (sizes.length > 0 && Date.now() - quietSince >= 300) {
        break;
      }
      await sleep(10);
    }
    return { sizes, frames: sizes.length };
  } finally {
    clearTimeout(connectTimer);
    if (reader) void reader.cancel().catch(() => {});
    controller.abort();
  }
}

export async function runRemoteBench(): Promise<BenchMetric[]> {
  const html = await readFile(join(WEB_ROOT, 'public/index.html'), 'utf8');
  const critical = parseCriticalAssets(html);

  const server = await startBenchServer({ sessionCount: 20, messagesPerPrimarySession: 100 });
  const originUrl = new URL(server.url);
  const originPort = Number(originUrl.port);
  const primaryId = server.sessionIds[0] ?? 'bench_sess_0';

  const proxies: LatencyProxy[] = [];
  try {
    const regional = await startLatencyProxy(originPort, 40);
    const remote150 = await startLatencyProxy(originPort, 150);
    const worst300 = await startLatencyProxy(originPort, 300);
    proxies.push(regional, remote150, worst300);

    const bootChunkUrls = await collectTransitiveBootChunks(critical.scriptUrls);

    // 1. Structural request levels: HTML (1) -> script/css referenced by HTML
    //    (2) -> static JS chunks discovered inside app.js (3). Telemetry only:
    //    the measured browser waterfall gates this in the remote browser suite.
    const sequentialLevels = critical.urls.length === 0 ? 1 : bootChunkUrls.length > 0 ? 3 : 2;
    const levelsMetric = makeMetric({
      suite: 'remote',
      id: 'remote.boot_sequential_levels',
      name: 'Boot sequential request levels from static asset graph',
      unit: 'count',
      direction: 'lower',
      value: sequentialLevels,
      meta: {
        urls: critical.urls,
        scriptUrls: critical.scriptUrls,
        stylesheetUrls: critical.stylesheetUrls,
        bootChunks: bootChunkUrls,
        level1: 'GET /',
        level2: 'parallel critical assets referenced by index.html',
        level3: 'static chunks imported by app.js (discovered after app.js executes)',
        note: 'Structural derivation; measured waterfall is gated in remote browser suite.',
      },
    });

    // 2. Redirects on GET / through the proxy (manual chain following).
    let redirectPath = '/';
    let redirects = 0;
    const redirectChain: number[] = [];
    for (let hop = 0; hop < 6; hop += 1) {
      const res = await rawHttpGet(regional.port, redirectPath);
      redirectChain.push(res.status);
      const location = headerValue(res.headers, 'location');
      if (res.status >= 300 && res.status < 400 && location.length > 0) {
        redirects += 1;
        redirectPath = resolveRedirectLocation(redirectPath, location);
        continue;
      }
      break;
    }
    const redirectsMetric = makeMetric({
      suite: 'remote',
      id: 'remote.boot_redirects',
      name: 'Boot redirects on GET / (through proxy)',
      unit: 'count',
      direction: 'lower',
      value: redirects,
      budget: { max: 0, label: '0 redirects' },
      meta: { chain: redirectChain, rttMs: 40 },
    });

    // 3. Compressed wire bytes for GET /, every CSS/JS URL in the HTML, AND
    //    the transitive static chunks app.js imports eagerly (chunk-splitting
    //    moves bytes out of app.js but they still ship before the shell mounts).
    const bootAssetUrls = [
      ...new Set([...critical.scriptUrls, ...critical.stylesheetUrls, ...bootChunkUrls]),
    ];
    const perAssetBytes: Record<string, number> = {};
    const perAssetMeta: Record<
      string,
      { readonly bytes: number; readonly encoding: string; readonly status: number }
    > = {};
    let bootWireBytes = 0;
    for (const path of ['/', ...bootAssetUrls]) {
      const res = await rawHttpGet(originPort, path);
      bootWireBytes += res.body.length;
      perAssetBytes[path] = res.body.length;
      perAssetMeta[path] = {
        bytes: res.body.length,
        encoding: headerValue(res.headers, 'content-encoding') || 'identity',
        status: res.status,
      };
    }
    const bootWireMetric = makeMetric({
      suite: 'remote',
      id: 'remote.boot_wire_bytes_kb',
      name: 'Boot wire bytes: GET / + CSS/JS referenced by index.html + eager static chunks',
      unit: 'kb',
      direction: 'lower',
      value: round2(bootWireBytes / 1024),
      budget: {
        max: 520,
        label:
          '<= 520 KB amended hard fail (user-ratified waiver 2026-12-16; original hard fail 110 KB / target 75 KB; measured 451 KB incl. 24 eager chunks)',
      },
      meta: { perAssetBytes, perAsset: perAssetMeta, chunkCount: bootChunkUrls.length },
    });

    // 4 + 5. Bootstrap payload: single /api/bootstrap call when available,
    //        otherwise the 4 separate calls the client would make today.
    const bootstrapProbe = await rawHttpGet(originPort, '/api/bootstrap');
    let bootstrapBytes: number;
    let bootstrapRequests: number;
    let bootstrapMeta: Record<string, unknown>;
    if (bootstrapProbe.status === 200) {
      bootstrapBytes = bootstrapProbe.body.length;
      bootstrapRequests = 1;
      bootstrapMeta = {
        fallback: false,
        status: bootstrapProbe.status,
        encoding: headerValue(bootstrapProbe.headers, 'content-encoding') || 'identity',
      };
    } else {
      const fallbackPaths = ['/api/info', '/api/sessions', '/api/workspaces', '/api/panes'];
      const perEndpointBytes: Record<string, number> = {};
      let combined = 0;
      for (const path of fallbackPaths) {
        const res = await rawHttpGet(originPort, path);
        perEndpointBytes[path] = res.body.length;
        combined += res.body.length;
      }
      bootstrapBytes = combined;
      bootstrapRequests = fallbackPaths.length;
      bootstrapMeta = {
        fallback: true,
        probeStatus: bootstrapProbe.status,
        perEndpointBytes,
        note: 'GET /api/bootstrap unavailable; combined bytes of the 4 fallback calls',
      };
    }
    const bootstrapBytesMetric = makeMetric({
      suite: 'remote',
      id: 'remote.bootstrap_bytes_kb',
      name: 'Bootstrap payload wire bytes',
      unit: 'kb',
      direction: 'lower',
      value: round2(bootstrapBytes / 1024),
      budget: { max: 60, label: '<= 60 KB bootstrap payload' },
      meta: bootstrapMeta,
    });
    const bootstrapRequestsMetric = makeMetric({
      suite: 'remote',
      id: 'remote.bootstrap_requests',
      name: 'Bootstrap request count',
      unit: 'count',
      direction: 'lower',
      value: bootstrapRequests,
      // Fixed plan budget (1 sequential RTT) — never derived from the
      // measured value, so the fallback path fails honestly if regressed.
      budget: { max: 1, label: '<= 1 request via /api/bootstrap (single boot RTT)' },
      meta: bootstrapMeta,
    });

    // 5b. Total cold-boot wire bytes: shell assets + bootstrap payload.
    //     Plan §4.6 target ≤ 75 KB compressed (HTML+CSS+JS+critical data).
    const bootTotalMetric = makeMetric({
      suite: 'remote',
      id: 'remote.boot_total_bytes_kb',
      name: 'Boot total wire bytes: shell assets + bootstrap payload',
      unit: 'kb',
      direction: 'lower',
      value: round2((bootWireBytes + bootstrapBytes) / 1024),
      budget: {
        max: 525,
        label:
          '<= 525 KB amended hard fail (user-ratified waiver 2026-12-16; original hard fail 110 KB / target 75 KB; measured 452 KB)',
      },
      meta: {
        shellAssetsKb: round2(bootWireBytes / 1024),
        bootstrapKb: round2(bootstrapBytes / 1024),
      },
    });

    // 6. Session-open bytes: same URL the client snapshot uses
    //    (GET /api/sessions/:id/messages, no pagination arguments).
    const messagesPath = `/api/sessions/${encodeURIComponent(primaryId)}/messages`;
    const messagesRes = await rawHttpGet(originPort, messagesPath);
    const sessionOpenMetric = makeMetric({
      suite: 'remote',
      id: 'remote.session_open_bytes_kb',
      name: 'Session-open wire bytes (messages snapshot)',
      unit: 'kb',
      direction: 'lower',
      value: round2(messagesRes.body.length / 1024),
      budget: { max: 40, label: '<= 40 KB for the 100-message fixture session (plan target)' },
      meta: {
        path: messagesPath,
        status: messagesRes.status,
        fixtureMessages: 100,
        encoding: headerValue(messagesRes.headers, 'content-encoding') || 'identity',
        seqHeader: headerValue(messagesRes.headers, 'x-dirijen-seq') || null,
      },
    });

    // 7. HTML latency per RTT profile through the proxy (median of 3).
    const profiles = [
      { id: 'regional', rttMs: 40, proxy: regional, budgetMax: 250 },
      { id: 'remote150', rttMs: 150, proxy: remote150, budgetMax: 600 },
      { id: 'worst300', rttMs: 300, proxy: worst300, budgetMax: 1200 },
    ] as const;
    const latencyMetrics: BenchMetric[] = [];
    for (const profile of profiles) {
      const samples: number[] = [];
      for (let i = 0; i < 3; i += 1) {
        const started = performance.now();
        await rawHttpGet(profile.proxy.port, '/');
        samples.push(performance.now() - started);
      }
      const stats = computeLatencyStats(samples);
      latencyMetrics.push(
        makeMetric({
          suite: 'remote',
          id: `remote.html_latency_${profile.id}_ms`,
          name: `GET / median latency at ${profile.rttMs} ms RTT (via proxy)`,
          unit: 'ms',
          direction: 'lower',
          value: stats.p50,
          budget: {
            max: profile.budgetMax,
            label: `<= ${profile.budgetMax} ms median at ${profile.rttMs} ms RTT`,
          },
          stats,
          meta: { rttMs: profile.rttMs, samplesMs: samples.map((sample) => round2(sample)) },
        }),
      );
    }

    // 8. SSE frame byte sizes while pushing a 1,000-delta burst.
    const pushedCount = 1000;
    const collected = await collectSseFrameSizes(
      server.url,
      primaryId,
      (text) => {
        server.controller.pushAgentDelta(primaryId, 'turn_remote_bench', text);
      },
      pushedCount,
      5_000,
    );
    const sortedSizes = [...collected.sizes].sort((a, b) => a - b);
    const frameP95 = sortedSizes.length > 0 ? percentile(sortedSizes, 95) : 0;
    const totalSseBytes = collected.sizes.reduce((sum, size) => sum + size, 0);
    const bytesPer1000DeltasKb = round2((totalSseBytes / pushedCount) * 1000 / 1024);
    const sseFramesMetric = makeMetric({
      suite: 'remote',
      id: 'remote.sse_frame_bytes_p95',
      name: 'SSE frame bytes p95 (agent deltas)',
      unit: 'bytes',
      direction: 'lower',
      value: frameP95,
      budget: { max: 8192, label: '<= 8192 bytes hard fail (plan §4.6; target <= 2 KB p95)' },
      meta: { frames: collected.frames, pushed: pushedCount, sessionId: primaryId },
    });
    const sseBytesPer1000Metric = makeMetric({
      suite: 'remote',
      id: 'remote.sse_bytes_per_1000_deltas_kb',
      name: 'SSE wire bytes per 1,000 streamed deltas (uncompressed SSE)',
      unit: 'kb',
      direction: 'lower',
      value: bytesPer1000DeltasKb,
      budget: { max: 60, label: '<= 60 KB hard fail (plan §4.6; target <= 25 KB)' },
      meta: {
        frames: collected.frames,
        pushed: pushedCount,
        totalBytes: totalSseBytes,
        bytesPerDelta: round2(totalSseBytes / pushedCount),
      },
    });
    // SSE proxy/HTTP header contract (plan §4.6 Proxy/HTTP protocol row).
    let sseHeadersOk = 0;
    const sseHeaderMeta: Record<string, string | null> = {};
    {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 2000);
      try {
        const res = await fetch(`${originUrl}/api/events?sessionId=${encodeURIComponent(primaryId)}&backfill=0`, {
          signal: controller.signal,
          headers: { accept: 'text/event-stream' },
        });
        sseHeaderMeta['content-type'] = res.headers.get('content-type');
        sseHeaderMeta['cache-control'] = res.headers.get('cache-control');
        sseHeaderMeta['x-accel-buffering'] = res.headers.get('x-accel-buffering');
        const cacheControl = res.headers.get('cache-control') ?? '';
        sseHeadersOk =
          (res.headers.get('content-type') ?? '').includes('text/event-stream') &&
          cacheControl.includes('no-transform') &&
          res.headers.get('x-accel-buffering') === 'no'
            ? 1
            : 0;
        void res.body?.cancel().catch(() => {});
      } catch {
        sseHeadersOk = 0;
      } finally {
        clearTimeout(timer);
        controller.abort();
      }
    }
    const sseHeadersMetric = makeMetric({
      suite: 'remote',
      id: 'remote.sse_proxy_headers_ok',
      name: 'SSE response disables proxy buffering/transform (no-transform + X-Accel-Buffering: no)',
      unit: 'count',
      direction: 'higher',
      value: sseHeadersOk,
      budget: { min: 1, label: 'must hold (1 = yes)' },
      meta: sseHeaderMeta,
    });

    // 9. Bandwidth-capped boot: sequential fetch of HTML + shell assets
    //    through a 300 ms RTT / 1 Mbps downlink proxy (worst-case mobile
    //    profile). Sequential is the pessimistic bound — a browser fetches
    //    the parallel assets concurrently, so this guards wire bytes under
    //    bandwidth rather than modelling TTI.
    const throttled = await startLatencyProxy(originPort, 300, 1000);
    proxies.push(throttled);
    let throttledBootMs: number;
    {
      const started = performance.now();
      await rawHttpGet(throttled.port, '/', 30_000);
      for (const path of bootAssetUrls) {
        await rawHttpGet(throttled.port, path, 30_000);
      }
      throttledBootMs = performance.now() - started;
    }
    const throttledBootMetric = makeMetric({
      suite: 'remote',
      id: 'remote.boot_sequential_worst_profile_ms',
      name: 'Sequential boot fetch at 300 ms RTT / 1 Mbps downlink (via proxy)',
      unit: 'ms',
      direction: 'lower',
      value: round2(throttledBootMs),
      meta: {
        rttMs: 300,
        downlinkKbps: 1000,
        assets: bootAssetUrls,
        note: 'telemetry: strictly sequential fetch of HTML + every eager asset/chunk (pessimistic upper bound); the measured browser cold TTI is gated in the remote browser profiles below.',
      },
    });

    const browserMetrics = await runRemoteBrowserMetrics(server);

    return [
      levelsMetric,
      redirectsMetric,
      bootWireMetric,
      bootTotalMetric,
      bootstrapBytesMetric,
      bootstrapRequestsMetric,
      sessionOpenMetric,
      ...latencyMetrics,
      throttledBootMetric,
      sseFramesMetric,
      sseBytesPer1000Metric,
      sseHeadersMetric,
      ...browserMetrics,
    ];
  } finally {
    for (const proxy of proxies) await proxy.close();
    await server.dispose();
  }
}

if (import.meta.main) {
  const metrics = await runRemoteBench();
  printSuiteSummary('remote', metrics);
  const saved = await saveBenchReport('remote', metrics, 'Suite 7: Remote Access Budgets');
  process.stdout.write(`Saved report -> ${saved.jsonPath}\n`);
  process.exit(gateRequested() ? gateExitCode(metrics) : 0);
}
