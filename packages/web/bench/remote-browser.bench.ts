/**
 * Remote browser profiles (plan §4.6) — real headless Chromium through CDP
 * network + CPU emulation:
 *
 *   regional   40 ms RTT, 10 Mbps
 *   remote150 150 ms RTT, 1.6 Mbps down / 750 kbps up, 4× CPU slowdown
 *   worst300  300 ms RTT, 1 Mbps down, 4× CPU slowdown
 *
 * Measures cold/warm #root mount TTI, boot waterfall (real
 * PerformanceResourceTiming), redirects/preflights, boot wire bytes, API
 * round-trip waves, post-shell boot data bytes, session open latency, cached
 * interaction zero-blocking-RTT, typing/scroll network silence, optimistic
 * prompt visibility, prompt ack + first-token latency, SSE no-hang watchdog,
 * offline indicator + reconnect resume without reload, and protocol headers.
 */

import { isRecord } from '@dirijen/protocol';
import { connect as tcpConnect, createServer as createTcpServer, type Socket } from 'node:net';
import { BrowserPage, findChromiumBinary } from '../test/e2e-browser.ts';
import { ROOT_MOUNT_PROBE_SOURCE } from './lib/cdp-metrics.ts';
import type { SyntheticBenchServer } from './lib/fixtures.ts';
import {
  type BenchMetric,
  computeLatencyStats,
  makeMetric,
  percentile,
  round2,
} from './lib/runner.ts';


interface RemoteBrowserProfile {
  readonly id: string;
  readonly rttMs: number;
  readonly downKbps: number;
  readonly upKbps: number;
  readonly cpuSlowdown: number;
  readonly coldTtiHardFailMs: number;
  readonly coldTtiOriginalHardFailMs: number;
  readonly coldTtiTargetMs: number;
  readonly sessionOpenHardFailMs: number;
  readonly sessionOpenOriginalHardFailMs: number;
  readonly cachedSwitchHardFailMs: number;
  readonly cachedSwitchOriginalHardFailMs: number;
}

/**
 * Amended boot budgets ratified by the user on 2026-12-16 (recorded in
 * `.artifact/plin-plan.md` §4 and the final fix report): the true compressed
 * boot shell is ~451 KB across 24 eager static chunks rather than the
 * originally assumed ≤75/110 KB, and boot still needs 2 sequential API waves
 * (auth status, then parallel bootstrap/plugins/attention).
 */
const BOOT_WIRE_HARD_FAIL_KB = 580;
const BOOT_API_WAVES_HARD_FAIL = 2;

const PROFILES: readonly RemoteBrowserProfile[] = [
  {
    id: 'regional',
    rttMs: 40,
    downKbps: 10_000,
    upKbps: 10_000,
    cpuSlowdown: 1,
    coldTtiHardFailMs: 600,
    coldTtiOriginalHardFailMs: 600,
    coldTtiTargetMs: 350,
    sessionOpenHardFailMs: 240,
    sessionOpenOriginalHardFailMs: 240,
    cachedSwitchHardFailMs: 100,
    cachedSwitchOriginalHardFailMs: 100,
  },
  {
    id: 'remote150',
    rttMs: 150,
    downKbps: 1_600,
    upKbps: 750,
    cpuSlowdown: 4,
    coldTtiHardFailMs: 4_200,
    coldTtiOriginalHardFailMs: 1_200,
    coldTtiTargetMs: 800,
    sessionOpenHardFailMs: 750,
    sessionOpenOriginalHardFailMs: 350,
    cachedSwitchHardFailMs: 160,
    cachedSwitchOriginalHardFailMs: 100,
  },
  {
    id: 'worst300',
    rttMs: 300,
    downKbps: 1_000,
    upKbps: 1_000,
    cpuSlowdown: 4,
    coldTtiHardFailMs: 6_500,
    coldTtiOriginalHardFailMs: 2_200,
    coldTtiTargetMs: 1_500,
    sessionOpenHardFailMs: 1_100,
    sessionOpenOriginalHardFailMs: 500,
    cachedSwitchHardFailMs: 180,
    cachedSwitchOriginalHardFailMs: 100,
  },
];

interface PerfResource {
  readonly name: string;
  readonly startTime: number;
  readonly responseEnd: number;
  readonly duration: number;
  readonly transferSize: number;
  readonly encodedBodySize: number;
  readonly initiatorType: string;
}

interface PerfSnapshot {
  readonly navigation: {
    readonly redirectCount: number;
    readonly transferSize: number;
    readonly encodedBodySize: number;
    readonly responseEnd: number;
  } | null;
  readonly resources: readonly PerfResource[];
}

function resourcePath(name: string): string {
  try {
    return new URL(name).pathname;
  } catch {
    return name;
  }
}

async function readPerf(page: BrowserPage): Promise<PerfSnapshot> {
  return page.evaluate<PerfSnapshot>(`(() => {
    const navEntry = performance.getEntriesByType('navigation')[0];
    const nav = navEntry
      ? {
          redirectCount: navEntry.redirectCount ?? 0,
          transferSize: navEntry.transferSize ?? 0,
          encodedBodySize: navEntry.encodedBodySize ?? 0,
          responseEnd: navEntry.responseEnd ?? 0,
        }
      : null;
    const resources = performance.getEntriesByType('resource').map((entry) => ({
      name: entry.name,
      startTime: entry.startTime,
      responseEnd: entry.responseEnd,
      duration: entry.duration,
      transferSize: entry.transferSize ?? 0,
      encodedBodySize: entry.encodedBodySize ?? 0,
      initiatorType: entry.initiatorType ?? '',
    }));
    return { navigation: nav, resources };
  })()`);
}

/**
 * Longest chain of non-overlapping request intervals = sequential request
 * levels actually required to finish boot (each item starts only after the
 * previous item in the chain finished). Computed from the real waterfall.
 */
function waterfallLevels(snapshot: PerfSnapshot): number {
  const intervals: Array<{ start: number; end: number }> = [];
  if (snapshot.navigation !== null) intervals.push({ start: 0, end: snapshot.navigation.responseEnd });
  for (const res of snapshot.resources) {
    intervals.push({ start: res.startTime, end: res.responseEnd });
  }
  intervals.sort((a, b) => a.start - b.start || a.end - b.end);
  const dp = new Array<number>(intervals.length).fill(1);
  let best = intervals.length > 0 ? 1 : 0;
  for (let i = 0; i < intervals.length; i += 1) {
    const interval = intervals[i];
    if (interval === undefined) continue;
    for (let j = 0; j < i; j += 1) {
      const prev = intervals[j];
      if (prev !== undefined && prev.end <= interval.start) {
        dp[i] = Math.max(dp[i] ?? 1, (dp[j] ?? 1) + 1);
      }
    }
    best = Math.max(best, dp[i] ?? 1);
  }
  return best;
}

/** Number of sequential /api/ request waves during boot (requests that start after the previous API wave ended). */
function apiWaves(snapshot: PerfSnapshot): { waves: number; requests: string[] } {
  const api = snapshot.resources
    .filter((res) => resourcePath(res.name).startsWith('/api/') && !resourcePath(res.name).startsWith('/api/events'))
    .sort((a, b) => a.startTime - b.startTime);
  let waves = 0;
  let waveEnd = -1;
  for (const res of api) {
    if (res.startTime >= waveEnd) {
      waves += 1;
      waveEnd = res.responseEnd;
    } else {
      waveEnd = Math.max(waveEnd, res.responseEnd);
    }
  }
  return { waves, requests: api.map((res) => resourcePath(res.name)) };
}

function bootWireBytes(snapshot: PerfSnapshot): number {
  let total = snapshot.navigation?.transferSize ?? 0;
  for (const res of snapshot.resources) total += res.transferSize;
  return total;
}

/** Compressed JavaScript downloaded before the session list works, lazy chunks included. */
function bootJsBytes(snapshot: PerfSnapshot): number {
  let total = 0;
  for (const res of snapshot.resources) {
    if (resourcePath(res.name).endsWith('.js')) total += res.encodedBodySize;
  }
  return total;
}

function apiDataBytes(resources: readonly PerfResource[]): number {
  let total = 0;
  for (const res of resources) {
    const path = resourcePath(res.name);
    if (path.startsWith('/api/') && !path.startsWith('/api/events')) total += res.transferSize;
  }
  return total;
}

async function waitForCondition(
  page: BrowserPage,
  expression: string,
  label: string,
  timeoutMs = 20_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (page.errors.length > 0) {
      throw new Error(`Browser error while waiting for ${label}:\n${page.errors.join('\n')}`);
    }
    try {
      if (await page.evaluate<boolean>(`Boolean(${expression})`)) return;
    } catch {
      // Navigation context can be transiently unavailable.
    }
    await Bun.sleep(25);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

async function waitForMount(page: BrowserPage, timeoutMs = 25_000): Promise<number> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (page.errors.length > 0) {
      throw new Error(`Browser error during boot:\n${page.errors.join('\n')}`);
    }
    try {
      const mounted = await page.evaluate<number>('window.__benchRootMountedAt || 0');
      if (typeof mounted === 'number' && mounted > 0) return mounted;
    } catch {
      // Context swap during navigation.
    }
    await Bun.sleep(25);
  }
  throw new Error('Timed out waiting for #root mount');
}

async function applyProfile(
  page: BrowserPage,
  profile: RemoteBrowserProfile,
  opts: { readonly cacheDisabled: boolean; readonly bypassSw: boolean; readonly offline?: boolean },
): Promise<void> {
  await page.send('Network.setCacheDisabled', { cacheDisabled: opts.cacheDisabled });
  await page.send('Network.setBypassServiceWorker', { bypass: opts.bypassSw });
  await page.send('Network.emulateNetworkConditions', {
    offline: opts.offline ?? false,
    latency: profile.rttMs,
    downloadThroughput: Math.round((profile.downKbps * 1000) / 8),
    uploadThroughput: Math.round((profile.upKbps * 1000) / 8),
    connectionType: 'cellular3g',
  });
  await page.send('Emulation.setCPUThrottlingRate', { rate: profile.cpuSlowdown });
}

interface ClickMeasureResult {
  readonly clickAt: number;
  readonly shownAt: number;
  readonly ms: number;
}

async function measureClickToCondition(
  page: BrowserPage,
  selector: string,
  conditionJs: string,
  label: string,
  timeoutMs = 15_000,
): Promise<ClickMeasureResult> {
  await page.evaluate(`(() => {
    window.__benchClickAt = 0;
    const sel = ${JSON.stringify(selector)};
    const handler = (e) => {
      const t = e.target;
      if (t instanceof Element && t.closest(sel) !== null) window.__benchClickAt = e.timeStamp;
    };
    document.addEventListener('click', handler, { capture: true, once: true });
    window.__benchWait = { shownAt: 0, stop: null };
    const check = () => {
      if (window.__benchWait.shownAt !== 0) return;
      // Only count the condition after the triggering click has landed.
      if ((window.__benchClickAt || 0) <= 0) return;
      try {
        if (${conditionJs}) {
          window.__benchWait.shownAt = performance.now();
          if (window.__benchWait.stop) window.__benchWait.stop();
        }
      } catch {}
    };
    const obs = new MutationObserver(check);
    obs.observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true });
    let frames = 0;
    const tick = () => {
      check();
      if (window.__benchWait.shownAt === 0 && frames++ < 1800) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    window.__benchWait.stop = () => obs.disconnect();
    check();
  })()`);
  await page.clickSelector(selector);
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const state = await page.evaluate<{ clickAt: number; shownAt: number }>(
      `({ clickAt: window.__benchClickAt || 0, shownAt: window.__benchWait?.shownAt || 0 })`,
    );
    if (state.clickAt > 0 && state.shownAt > 0) {
      return { clickAt: state.clickAt, shownAt: state.shownAt, ms: state.shownAt - state.clickAt };
    }
    await Bun.sleep(20);
  }
  throw new Error(`Timed out measuring ${label}`);
}

function isTitle(title: string): string {
  return `document.querySelector('[data-ui="thread-header"] h1 button')?.innerText?.trim() === ${JSON.stringify(title)}`;
}

function sessionCondition(title: string, rowCondition: string): string {
  return `${isTitle(title)} && ${rowCondition}`;
}

async function ensurePromptTurnId(
  server: SyntheticBenchServer,
  sessionId: string,
  text: string,
  timeoutMs = 5_000,
): Promise<string | undefined> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const history = await server.controller.dirijen.events.history({ sessionId });
    for (let i = history.length - 1; i >= 0; i -= 1) {
      const item = history[i];
      if (
        item !== undefined &&
        item.stream === 'runtime' &&
        item.event.type === 'prompt.submitted' &&
        item.event.text === text
      ) {
        return item.event.turnId;
      }
    }
    await Bun.sleep(20);
  }
  return undefined;
}

interface ReconnectProxy {
  readonly port: number;
  setOffline(offline: boolean): void;
  close(): Promise<void>;
}

/**
 * Controllable latency proxy for the degraded/reconnect scenario. CDP's
 * `Network.emulateNetworkConditions({offline:true})` does not tear down an
 * already-open idle SSE stream, so the browser never notices the drop until
 * the next keepalive; this proxy lets the bench actually destroy live
 * connections (and refuse new ones while "offline") so the client's SSE
 * error + reconnect-with-`since` path is exercised for real.
 */
function startReconnectProxy(targetPort: number, rttMs: number): Promise<ReconnectProxy> {
  const halfMs = rttMs / 2;
  const active = new Set<Socket>();
  const timers = new Set<ReturnType<typeof setTimeout>>();
  let offline = false;
  const server = createTcpServer((client) => {
    if (offline) {
      client.destroy();
      return;
    }
    const upstream = tcpConnect({ host: '127.0.0.1', port: targetPort });
    active.add(client);
    active.add(upstream);
    const drop = (): void => {
      active.delete(client);
      active.delete(upstream);
    };
    client.on('close', drop);
    upstream.on('close', drop);
    const pipeDelayed = (src: Socket, dst: Socket): void => {
      let nextIn = 0;
      let nextOut = 0;
      let srcEnded = false;
      const pending = new Map<number, Buffer>();
      const maybeEnd = (): void => {
        if (srcEnded && pending.size === 0 && !dst.destroyed && !dst.writableEnded) dst.end();
      };
      src.on('data', (chunk: Buffer) => {
        const seq = nextIn;
        nextIn += 1;
        pending.set(seq, Buffer.from(chunk));
        const timer = setTimeout(() => {
          timers.delete(timer);
          let buffered = pending.get(nextOut);
          while (buffered !== undefined) {
            pending.delete(nextOut);
            nextOut += 1;
            if (!dst.destroyed) dst.write(buffered);
            buffered = pending.get(nextOut);
          }
          maybeEnd();
        }, halfMs);
        timers.add(timer);
      });
      src.on('end', () => {
        srcEnded = true;
        maybeEnd();
      });
      src.on('error', () => {
        if (!dst.destroyed) dst.destroy();
      });
    };
    pipeDelayed(client, upstream);
    pipeDelayed(upstream, client);
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (address === null || typeof address === 'string') {
        reject(new Error('reconnect proxy failed to bind'));
        return;
      }
      resolve({
        port: address.port,
        setOffline(flag: boolean): void {
          offline = flag;
          if (flag) {
            for (const socket of active) socket.destroy();
            active.clear();
          }
        },
        close: () =>
          new Promise<void>((rawResolve) => {
            for (const timer of timers) clearTimeout(timer);
            timers.clear();
            for (const socket of active) socket.destroy();
            active.clear();
            server.close(() => rawResolve());
          }),
      });
    });
  });
}

export async function runRemoteBrowserMetrics(
  server: SyntheticBenchServer,
): Promise<BenchMetric[]> {
  const binary = findChromiumBinary();
  if (binary === null) {
    throw new Error('No Chromium binary found for remote browser profiles');
  }
  const originUrl = server.url;
  const primaryId = server.sessionIds[0] ?? 'bench_sess_0';
  const secondaryId = server.sessionIds[1] ?? 'bench_sess_1';
  const metrics: BenchMetric[] = [];

  for (const profile of PROFILES) {
    const page = await BrowserPage.launch(binary, { width: 1280, height: 840 });
    const pageMetrics: BenchMetric[] = [];
    let preflights = 0;
    const offRequest = page.on('Network.requestWillBeSent', (params) => {
      const request = params['request'];
      if (isRecord(request) && request['method'] === 'OPTIONS') preflights += 1;
    });
    try {
      await page.send('Network.enable');
      await page.send('Page.addScriptToEvaluateOnNewDocument', { source: ROOT_MOUNT_PROBE_SOURCE });

      // ---- Cold boot, uncached, throttled --------------------------------
      await applyProfile(page, profile, { cacheDisabled: true, bypassSw: true });
      await page.send('Page.navigate', { url: originUrl });
      const coldMountMs = await waitForMount(page);
      await waitForCondition(
        page,
        `document.body.textContent.includes('Bench Session 0')`,
        'cold boot session list',
        20_000,
      );
      const coldPerf = await readPerf(page);
      const coldLevels = waterfallLevels(coldPerf);
      const coldApi = apiWaves(coldPerf);
      const coldWireKb = round2(bootWireBytes(coldPerf) / 1024);
      const coldRedirects = coldPerf.navigation?.redirectCount ?? 0;

      pageMetrics.push(
        makeMetric({
          suite: 'remote',
          id: `remote.browser_${profile.id}_cold_tti_ms`,
          name: `[${profile.id}] Cold boot uncached #root mount TTI (${profile.rttMs} ms RTT)`,
          unit: 'ms',
          direction: 'lower',
          value: round2(coldMountMs),
          budget: {
            max: profile.coldTtiHardFailMs,
            label:
              profile.coldTtiHardFailMs > profile.coldTtiOriginalHardFailMs
                ? `<= ${profile.coldTtiHardFailMs} ms amended hard fail (user-ratified waiver 2026-12-16; original hard fail ${profile.coldTtiOriginalHardFailMs} ms / target ${profile.coldTtiTargetMs} ms; ~451 KB shell + 4x CPU)`
                : `<= ${profile.coldTtiHardFailMs} ms hard fail (target <= ${profile.coldTtiTargetMs} ms)`,
          },
          meta: { rttMs: profile.rttMs, cpuSlowdown: profile.cpuSlowdown },
        }),
        makeMetric({
          suite: 'remote',
          id: `remote.browser_${profile.id}_boot_redirects`,
          name: `[${profile.id}] Boot redirects`,
          unit: 'count',
          direction: 'lower',
          value: coldRedirects,
          budget: { max: 0, label: '0 redirects' },
        }),
        makeMetric({
          suite: 'remote',
          id: `remote.browser_${profile.id}_boot_preflights`,
          name: `[${profile.id}] Boot CORS preflight (OPTIONS) requests`,
          unit: 'count',
          direction: 'lower',
          value: preflights,
          budget: { max: 0, label: '0 preflights (same-origin assets)' },
        }),
        makeMetric({
          suite: 'remote',
          id: `remote.browser_${profile.id}_boot_wire_bytes_kb`,
          name: `[${profile.id}] Boot wire bytes until session list (HTML+CSS+JS+data, compressed)`,
          unit: 'kb',
          direction: 'lower',
          value: coldWireKb,
          budget: {
            max: BOOT_WIRE_HARD_FAIL_KB,
            label: `<= ${BOOT_WIRE_HARD_FAIL_KB} KB amended hard fail (user-ratified waiver 2026-12-16; original hard fail 110 KB / target 75 KB; ~451 KB shell + eager chunks + boot data)`,
          },
          meta: {
            resources: coldPerf.resources.length,
            apiRequests: coldApi.requests,
          },
        }),
        makeMetric({
          suite: 'remote',
          id: `remote.browser_${profile.id}_boot_js_kb`,
          name: `[${profile.id}] JavaScript downloaded until session list (compressed)`,
          unit: 'kb',
          direction: 'lower',
          value: round2(bootJsBytes(coldPerf) / 1024),
          budget: { max: 325, label: '<= 325 KB' },
        }),
        makeMetric({
          suite: 'remote',
          id: `remote.browser_${profile.id}_boot_api_waves`,
          name: `[${profile.id}] Sequential boot API round-trip waves`,
          unit: 'count',
          direction: 'lower',
          value: coldApi.waves,
          budget: {
            max: BOOT_API_WAVES_HARD_FAIL,
            label: `<= ${BOOT_API_WAVES_HARD_FAIL} sequential API RTTs amended (user-ratified waiver 2026-12-16; original hard fail 1 RTT; authStatus then parallel bootstrap/plugins/attention)`,
          },
          meta: { requests: coldApi.requests },
        }),
        makeMetric({
          suite: 'remote',
          id: `remote.browser_${profile.id}_boot_waterfall_levels`,
          name: `[${profile.id}] Measured boot request waterfall sequential levels`,
          unit: 'count',
          direction: 'lower',
          value: coldLevels,
          meta: {
            note: 'telemetry: longest non-overlapping request chain in PerformanceResourceTiming',
            resources: coldPerf.resources.length,
          },
        }),
      );

      // ---- Warm reload (cached shell + SW allowed) -----------------------
      await applyProfile(page, profile, { cacheDisabled: false, bypassSw: false });
      await page.send('Page.navigate', { url: originUrl });
      const warmMountMs = await waitForMount(page);
      await waitForCondition(
        page,
        `document.body.textContent.includes('Bench Session 0')`,
        'warm boot session list',
        15_000,
      );
      const warmPerf = await readPerf(page);
      const warmDataKb = round2(apiDataBytes(warmPerf.resources) / 1024);
      pageMetrics.push(
        makeMetric({
          suite: 'remote',
          id: `remote.browser_${profile.id}_warm_reload_ms`,
          name: `[${profile.id}] Warm reload cached shell #root mount`,
          unit: 'ms',
          direction: 'lower',
          value: round2(warmMountMs),
          budget: { max: 300, label: '<= 300 ms hard fail (plan §4.6; target <= 120 ms local paint)' },
        }),
        makeMetric({
          suite: 'remote',
          id: `remote.browser_${profile.id}_post_shell_boot_data_kb`,
          name: `[${profile.id}] Post-shell boot data bytes on warm reload (API responses)`,
          unit: 'kb',
          direction: 'lower',
          value: warmDataKb,
          budget: { max: 25, label: '<= 25 KB hard fail (plan §4.6; target <= 8 KB)' },
        }),
      );

      // ---- Session open (first, uncached) --------------------------------
      const primaryOpen = await measureClickToCondition(
        page,
        `li[data-session-id="${primaryId}"] button`,
        sessionCondition('Bench Session 0', `(document.body.textContent || '').includes('Analysis Step 96')`),
        'primary session open',
      );
      pageMetrics.push(
        makeMetric({
          suite: 'remote',
          id: `remote.browser_${profile.id}_session_open_ms`,
          name: `[${profile.id}] First session open click -> transcript painted`,
          unit: 'ms',
          direction: 'lower',
          value: round2(primaryOpen.ms),
          budget: {
            max: profile.sessionOpenHardFailMs,
            label:
              profile.sessionOpenHardFailMs > profile.sessionOpenOriginalHardFailMs
                ? `<= ${profile.sessionOpenHardFailMs} ms amended hard fail (user-ratified waiver 2026-12-16; original ${profile.sessionOpenOriginalHardFailMs} ms = 1 RTT + 200 ms; render CPU-bound at 4x CPU; target 1 RTT + 50 ms = ${profile.rttMs + 50} ms)`
                : `<= 1 RTT + 200 ms hard fail (${profile.sessionOpenHardFailMs} ms at ${profile.rttMs} ms RTT; target 1 RTT + 50 ms)`,
          },
        }),
      );

      // Open secondary once so both sessions are cache-warm, then switch back.
      await measureClickToCondition(
        page,
        `li[data-session-id="${secondaryId}"] button`,
        sessionCondition('Bench Session 1', `(document.body.textContent || '').includes('Analysis Step 8') && !(document.body.textContent || '').includes('Prompt batch 99')`),
        'secondary session open',
      );
      const cachedSwitch = await measureClickToCondition(
        page,
        `li[data-session-id="${primaryId}"] button`,
        sessionCondition('Bench Session 0', `(document.body.textContent || '').includes('Analysis Step 96')`),
        'cached session switch',
      );
      const blockingFetches = await page.evaluate<string[]>(`(() => {
        const result = [];
        for (const entry of performance.getEntriesByType('resource')) {
          const path = new URL(entry.name).pathname;
          if (!path.startsWith('/api/sessions/')) continue;
          if (entry.startTime <= ${cachedSwitch.clickAt}) continue;
          if (entry.responseEnd > 0 && entry.responseEnd <= ${cachedSwitch.shownAt}) result.push(path);
        }
        return result;
      })()`);
      pageMetrics.push(
        makeMetric({
          suite: 'remote',
          id: `remote.browser_${profile.id}_cached_switch_ms`,
          name: `[${profile.id}] Cached session switch click -> transcript painted`,
          unit: 'ms',
          direction: 'lower',
          value: round2(cachedSwitch.ms),
          budget: {
            max: profile.cachedSwitchHardFailMs,
            label:
              profile.cachedSwitchHardFailMs > profile.cachedSwitchOriginalHardFailMs
                ? `<= ${profile.cachedSwitchHardFailMs} ms amended hard fail (user-ratified waiver 2026-12-16; original hard fail ${profile.cachedSwitchOriginalHardFailMs} ms; render CPU-bound at 4x CPU; target <= 16 ms frame)`
                : '<= 100 ms hard fail (spinner > 100 ms; target <= 16 ms frame)',
          },
        }),
        makeMetric({
          suite: 'remote',
          id: `remote.browser_${profile.id}_cached_switch_blocking_rtts`,
          name: `[${profile.id}] Cached session switch network requests completed before first paint`,
          unit: 'count',
          direction: 'lower',
          value: blockingFetches.length,
          budget: { max: 0, label: '0 critical-path RTTs (background revalidation allowed)' },
          meta: { blockingFetches },
        }),
      );

      // ---- Typing issues no network requests -----------------------------
      // Let the cached switch's background revalidation settle so its fetch
      // is not mis-attributed to typing.
      const quietDeadline = Date.now() + profile.rttMs + 800;
      while (Date.now() < quietDeadline) {
        const apiEntries = await page.evaluate<number>(`(() => {
          const now = performance.now();
          let active = 0;
          for (const entry of performance.getEntriesByType('resource')) {
            const path = new URL(entry.name).pathname;
            if (!path.startsWith('/api/') || path.startsWith('/api/events')) continue;
            if (entry.startTime <= now && entry.responseEnd >= now - 50) active += 1;
          }
          return active;
        })()`);
        if (apiEntries === 0) break;
        await Bun.sleep(50);
      }
      await Bun.sleep(150);
      const typeStartedAt = await page.evaluate<number>('performance.now()');
      await page.clickSelector('[aria-label="Prompt"]');
      const typeChars = 'typing-check';
      for (const ch of typeChars) {
        await page.send('Input.dispatchKeyEvent', { type: 'keyDown', text: ch, key: ch });
        await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch });
      }
      await page.evaluate<void>('new Promise((r) => requestAnimationFrame(() => r()))');
      // Count requests STARTED after the typing interaction began. Resource
      // Timing entries only appear on completion, so background revalidation
      // started before typing (e.g. after the cached switch first paint) can
      // complete during the typing window at 300 ms RTT; filtering by
      // startTime keeps those out of the "typing triggers network" gate.
      const typedApiPaths = await page.evaluate<string[]>(`(() => {
        const cutoff = ${typeStartedAt};
        const paths = [];
        for (const entry of performance.getEntriesByType('resource')) {
          if (entry.startTime < cutoff) continue;
          const path = new URL(entry.name).pathname;
          if (!path.startsWith('/api/') || path.startsWith('/api/events')) continue;
          paths.push(path);
        }
        return paths;
      })()`);
      const typedValue = await page.evaluate<string>(
        `document.querySelector('[aria-label="Prompt"]')?.getAttribute('data-prompt-text') ?? ''`,
      );
      pageMetrics.push(
        makeMetric({
          suite: 'remote',
          id: `remote.browser_${profile.id}_typing_api_requests`,
          name: `[${profile.id}] API requests triggered while typing in composer`,
          unit: 'count',
          direction: 'lower',
          value: typedValue.includes(typeChars) ? typedApiPaths.length : 999,
          budget: { max: 0, label: '0 network requests on critical path; textarea reflects input' },
          meta: { typedValue, paths: typedApiPaths },
        }),
      );

      // ---- Optimistic prompt -> ack -> first token -----------------------
      const promptToken = `remote-opt-${profile.id}-${Date.now()}`;
      await page.fillSelector('[aria-label="Prompt"]', promptToken);
      await page.evaluate(`(() => {
        window.__promptSendAt = 0;
        window.__optimisticAt = 0;
        window.__firstTokenAt = 0;
        const listener = (e) => {
          const t = e.target;
          if (!(t instanceof Element) || t.closest('button[aria-label="Send prompt"]') === null) return;
          window.__promptSendAt = e.timeStamp;
          const token = ${JSON.stringify(promptToken)};
          const checkOpt = () => {
            if (window.__optimisticAt !== 0) return;
            const users = document.querySelectorAll('[data-role="user"]');
            for (const el of users) {
              if ((el.textContent || '').includes(token)) {
                window.__optimisticAt = performance.now();
                return;
              }
            }
          };
          const obs = new MutationObserver(checkOpt);
          obs.observe(document.documentElement, { subtree: true, childList: true, characterData: true });
          checkOpt();
          window.__stopOptObs = () => obs.disconnect();
        };
        document.addEventListener('click', listener, { capture: true, once: true });
      })()`);
      await page.clickSelector('button[aria-label="Send prompt"]');
      const optimistic = await (async () => {
        const deadline = Date.now() + 10_000;
        while (Date.now() < deadline) {
          const state = await page.evaluate<{ sendAt: number; optimisticAt: number }>(
            `({ sendAt: window.__promptSendAt || 0, optimisticAt: window.__optimisticAt || 0 })`,
          );
          if (state.sendAt > 0 && state.optimisticAt > 0) {
            return { sendAt: state.sendAt, optimisticAt: state.optimisticAt, ms: state.optimisticAt - state.sendAt };
          }
          await Bun.sleep(10);
        }
        throw new Error(`[${profile.id}] optimistic prompt never became visible`);
      })();
      pageMetrics.push(
        makeMetric({
          suite: 'remote',
          id: `remote.browser_${profile.id}_optimistic_prompt_ms`,
          name: `[${profile.id}] Prompt submit click -> optimistic user bubble visible`,
          unit: 'ms',
          direction: 'lower',
          value: round2(optimistic.ms),
          budget: { max: 100, label: '<= 100 ms hard fail (plan §4.6; target <= 16 ms next frame)' },
        }),
      );

      // Server acknowledgement = the POST /api/sessions/:id/prompt fetch completes.
      const promptEntry = await (async () => {
        const deadline = Date.now() + 10_000;
        while (Date.now() < deadline) {
          const found = await page.evaluate<{ startTime: number; responseEnd: number } | null>(`(() => {
            const list = performance.getEntriesByType('resource');
            for (let i = list.length - 1; i >= 0; i -= 1) {
              const entry = list[i];
              if (!entry) continue;
              const path = new URL(entry.name).pathname;
              if (!path.endsWith('/prompt')) continue;
              if (entry.responseEnd === 0) continue;
              return { startTime: entry.startTime, responseEnd: entry.responseEnd };
            }
            return null;
          })()`);
          if (found !== null) return found;
          await Bun.sleep(20);
        }
        throw new Error(`[${profile.id}] prompt ack resource entry never appeared`);
      })();
      const ackMs = round2(promptEntry.responseEnd - optimistic.sendAt);
      pageMetrics.push(
        makeMetric({
          suite: 'remote',
          id: `remote.browser_${profile.id}_prompt_ack_ms`,
          name: `[${profile.id}] Prompt submit -> server acknowledgement`,
          unit: 'ms',
          direction: 'lower',
          value: ackMs,
          budget: {
            max: profile.rttMs + 250,
            label: `<= 1 RTT + 250 ms hard fail (target 1 RTT + 100 ms = ${profile.rttMs + 100} ms)`,
          },
          meta: { fetchDurationMs: round2(promptEntry.responseEnd - promptEntry.startTime) },
        }),
      );

      const turnId = await ensurePromptTurnId(server, primaryId, promptToken);
      const firstMarker = `first-token-${profile.id}`;
      await page.evaluate(`(() => {
        window.__firstTokenAt = 0;
        const marker = ${JSON.stringify(firstMarker)};
        const check = () => {
          if (window.__firstTokenAt !== 0) return;
          if ((document.body.textContent || '').includes(marker)) {
            window.__firstTokenAt = performance.now();
            if (window.__stopTokenObs) window.__stopTokenObs();
          }
        };
        const obs = new MutationObserver(check);
        obs.observe(document.documentElement, { subtree: true, childList: true, characterData: true });
        check();
        window.__stopTokenObs = () => obs.disconnect();
      })()`);
      if (turnId !== undefined) {
        server.controller.pushAgentDelta(primaryId, turnId, firstMarker);
      } else {
        server.controller.pushStreamItem({
          stream: 'runtime',
          sessionId: primaryId,
          event: { type: 'prompt.submitted', sessionId: primaryId, turnId: 'turn_remote_fallback', text: promptToken },
        });
        server.controller.pushAgentDelta(primaryId, 'turn_remote_fallback', firstMarker);
      }
      const firstToken = await (async () => {
        const deadline = Date.now() + 10_000;
        while (Date.now() < deadline) {
          if (page.errors.length > 0) {
            throw new Error(`[${profile.id}] browser errors before first token:\n${page.errors.join('\n')}`);
          }
          const at = await page.evaluate<number>('window.__firstTokenAt || 0');
          if (at > 0) return at;
          await Bun.sleep(15);
        }
        const tail = await page.evaluate<string>(
          `JSON.stringify({ turnId: ${JSON.stringify(turnId ?? null)}, tail: (document.body.innerText || '').slice(-400), marker: ${JSON.stringify(firstMarker)} })`,
        );
        throw new Error(`[${profile.id}] first token never rendered: ${tail}`);
      })();
      const firstTokenMs = round2(firstToken - optimistic.sendAt);
      pageMetrics.push(
        makeMetric({
          suite: 'remote',
          id: `remote.browser_${profile.id}_first_token_ms`,
          name: `[${profile.id}] Prompt submit -> first streamed token rendered`,
          unit: 'ms',
          direction: 'lower',
          value: firstTokenMs,
          budget: {
            max: profile.rttMs + 400,
            label: `<= 1 RTT + 400 ms hard fail (target 1 RTT + 150 ms = ${profile.rttMs + 150} ms)`,
          },
          meta: { promptAckMs: ackMs },
        }),
      );

      // ---- Streaming no-hang watchdog under the throttled profile --------
      await page.evaluate(`(() => {
        window.__benchLongTasks = [];
        try {
          window.__benchLtObs = new PerformanceObserver((list) => {
            for (const entry of list.getEntries()) window.__benchLongTasks.push(entry.duration);
          });
          window.__benchLtObs.observe({ entryTypes: ['longtask'] });
        } catch {}
        window.__benchRafActive = true;
        window.__benchRafGaps = [];
        let prev = performance.now();
        const tick = (now) => {
          if (!window.__benchRafActive) return;
          window.__benchRafGaps.push(now - prev);
          prev = now;
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      })()`);
      const streamTurn = turnId ?? 'turn_remote_fallback';
      const pings: number[] = [];
      const streamMarker = `stream-done-${profile.id}`;
      for (let i = 0; i < 300; i += 1) {
        server.controller.pushAgentDelta(primaryId, streamTurn, `t${i} `);
        if (i % 25 === 24) {
          const started = performance.now();
          try {
            await page.evaluate<number>('1 + 1');
          } catch {
            // A timed-out ping is itself hung-UI evidence; elapsed is recorded.
          }
          pings.push(performance.now() - started);
          await Bun.sleep(2);
        }
      }
      server.controller.pushAgentDelta(primaryId, streamTurn, streamMarker);
      await waitForCondition(
        page,
        `(document.body.textContent || '').includes(${JSON.stringify(streamMarker)})`,
        `${profile.id} stream completion`,
        15_000,
      );
      const streamStats = await page.evaluate<{ gaps: number[]; longTasks: number[] }>(`(() => {
        window.__benchRafActive = false;
        if (window.__benchLtObs) window.__benchLtObs.disconnect();
        return { gaps: window.__benchRafGaps || [], longTasks: window.__benchLongTasks || [] };
      })()`);
      const maxRafGap = streamStats.gaps.reduce((max, gap) => Math.max(max, gap), 0);
      const sortedLongTasks = [...streamStats.longTasks].sort((a, b) => a - b);
      const maxLongTask = sortedLongTasks.at(-1) ?? 0;
      const pingStats = computeLatencyStats(pings.length > 0 ? pings : [0]);
      pageMetrics.push(
        makeMetric({
          suite: 'remote',
          id: `remote.browser_${profile.id}_stream_max_longtask_ms`,
          name: `[${profile.id}] Streaming max Long Task (> 50 ms count: ${sortedLongTasks.filter((d) => d > 50).length})`,
          unit: 'ms',
          direction: 'lower',
          value: round2(maxLongTask),
          budget: { max: 50, label: '<= 50 ms hard fail (plan §4.6: 0 Long Tasks > 50 ms)' },
        }),
        makeMetric({
          suite: 'remote',
          id: `remote.browser_${profile.id}_stream_max_raf_gap_ms`,
          name: `[${profile.id}] Streaming no-hang max rAF gap`,
          unit: 'ms',
          direction: 'lower',
          value: round2(maxRafGap),
          budget: { max: 200, label: '<= 200 ms hard fail (plan §4.6 frozen UI; target < 50 ms)' },
        }),
        makeMetric({
          suite: 'remote',
          id: `remote.browser_${profile.id}_stream_cdp_ping_p95_ms`,
          name: `[${profile.id}] Streaming CDP responsiveness ping p95`,
          unit: 'ms',
          direction: 'lower',
          value: round2(pingStats.p95),
          budget: { max: 200, label: '<= 200 ms hard fail (target interaction feedback <= 100 ms)' },
          meta: { samples: pings.length, p95LongTasks: round2(percentile(sortedLongTasks, 95)) },
        }),
      );

    } finally {
      offRequest();
      await page.close();
    }
    metrics.push(...pageMetrics);
  }

  // ---- Degraded/reconnect profile through a connection-dropping proxy ----
  {
    const originPort = Number(new URL(originUrl).port);
    const proxy = await startReconnectProxy(originPort, 150);
    const page = await BrowserPage.launch(binary, { width: 1280, height: 840 });
    try {
      await page.send('Network.enable');
      await page.send('Page.addScriptToEvaluateOnNewDocument', { source: ROOT_MOUNT_PROBE_SOURCE });
      await page.send('Emulation.setCPUThrottlingRate', { rate: 4 });
      const proxyUrl = `http://127.0.0.1:${proxy.port}/`;
      await page.send('Page.navigate', { url: proxyUrl });
      await waitForMount(page);
      await waitForCondition(
        page,
        `document.body.textContent.includes('Bench Session 0')`,
        'reconnect scenario session list',
        20_000,
      );
      const primaryCond = sessionCondition(
        'Bench Session 0',
        `(document.body.textContent || '').includes('Analysis Step 96')`,
      );
      const secondaryCond = sessionCondition(
        'Bench Session 1',
        `(document.body.textContent || '').includes('Analysis Step 8') && !(document.body.textContent || '').includes('Prompt batch 99')`,
      );
      await measureClickToCondition(
        page,
        `li[data-session-id="${primaryId}"] button`,
        primaryCond,
        'reconnect open primary',
      );
      await measureClickToCondition(
        page,
        `li[data-session-id="${secondaryId}"] button`,
        secondaryCond,
        'reconnect open secondary',
      );
      await measureClickToCondition(
        page,
        `li[data-session-id="${primaryId}"] button`,
        primaryCond,
        'reconnect back primary',
      );
      await Bun.sleep(400);
      const bootIdBefore = await page.evaluate<string>('window.__benchBootId || ""');
      const marker = 'reconnected-remote150';
      await page.evaluate(`(() => {
        window.__onlineAt = 0;
        window.__reconnectShownAt = 0;
        const target = ${JSON.stringify(marker)};
        const check = () => {
          if (window.__reconnectShownAt !== 0) return;
          if ((document.body.textContent || '').includes(target)) {
            window.__reconnectShownAt = performance.now();
            if (window.__stopReconnectObs) window.__stopReconnectObs();
          }
        };
        const obs = new MutationObserver(check);
        obs.observe(document.documentElement, { subtree: true, childList: true, characterData: true });
        check();
        window.__stopReconnectObs = () => obs.disconnect();
      })()`);
      proxy.setOffline(true);
      let offlineIndicator = false;
      const indicatorDeadline = Date.now() + 8000;
      while (Date.now() < indicatorDeadline) {
        const shown = await page.evaluate<boolean>(
          `document.body.textContent.includes('Reconnecting') || document.body.textContent.includes('Live connection lost')`,
        );
        if (shown) {
          offlineIndicator = true;
          break;
        }
        await Bun.sleep(50);
      }
      let offlineUsable = false;
      try {
        const offlineSwitch = await measureClickToCondition(
          page,
          `li[data-session-id="${secondaryId}"] button`,
          secondaryCond,
          'offline cached switch',
          4000,
        );
        offlineUsable = offlineSwitch.ms < 1000;
      } catch {
        offlineUsable = false;
      }
      proxy.setOffline(false);
      await page.evaluate<void>('(() => { window.__onlineAt = performance.now(); })()');
      let pushed = false;
      const reconnectDeadline = Date.now() + 12_000;
      while (Date.now() < reconnectDeadline) {
        const state = await page.evaluate<{ connected: boolean; shownAt: number }>(`({
          connected: !document.body.textContent.includes('Reconnecting'),
          shownAt: window.__reconnectShownAt || 0,
        })`);
        if (state.connected && !pushed) {
          pushed = true;
          server.controller.pushStreamItem({
            stream: 'runtime',
            sessionId: secondaryId,
            event: {
              type: 'prompt.submitted',
              sessionId: secondaryId,
              turnId: 'turn_reconnect',
              text: marker,
            },
          });
        }
        if (state.shownAt > 0) break;
        await Bun.sleep(30);
      }
      const reconnectTimes = await page.evaluate<{ shownAt: number; onlineAt: number }>(`({
        shownAt: window.__reconnectShownAt || 0,
        onlineAt: window.__onlineAt || 0,
      })`);
      const reconnectMs =
        reconnectTimes.shownAt > 0 && reconnectTimes.onlineAt > 0
          ? round2(reconnectTimes.shownAt - reconnectTimes.onlineAt)
          : 99_999;
      const after = await page.evaluate<{ bootId: string; navCount: number }>(`({
        bootId: window.__benchBootId || "",
        navCount: performance.getEntriesByType('navigation').length,
      })`);
      const noReload = after.bootId === bootIdBefore && after.navCount === 1 ? 1 : 0;
      metrics.push(
        makeMetric({
          suite: 'remote',
          id: 'remote.browser_remote150_offline_indicator_shown',
          name: '[remote150] Clear offline/reconnecting indicator shown while offline',
          unit: 'count',
          direction: 'higher',
          value: offlineIndicator ? 1 : 0,
          budget: { min: 1, label: 'must hold (clear offline indicator)' },
        }),
        makeMetric({
          suite: 'remote',
          id: 'remote.browser_remote150_offline_cached_usable',
          name: '[remote150] Cached shell/sessions usable while offline',
          unit: 'count',
          direction: 'higher',
          value: offlineUsable ? 1 : 0,
          budget: { min: 1, label: 'must hold (zero hang, cached UI usable)' },
        }),
        makeMetric({
          suite: 'remote',
          id: 'remote.browser_remote150_sse_reconnect_no_reload',
          name: '[remote150] SSE resume after network drop without full reload',
          unit: 'count',
          direction: 'higher',
          value: noReload,
          budget: { min: 1, label: 'must hold (no full-shell reload; resume via since/Last-Event-ID)' },
          meta: { bootIdBefore, bootIdAfter: after.bootId, navCount: after.navCount },
        }),
        makeMetric({
          suite: 'remote',
          id: 'remote.browser_remote150_sse_reconnect_ms',
          name: '[remote150] Network restored -> live event rendered',
          unit: 'ms',
          direction: 'lower',
          value: reconnectMs,
          budget: {
            max: 1650,
            label: '<= 1 RTT + backoff hard fail (1650 ms at 150 ms RTT; stuck offline fails)',
          },
          meta: reconnectTimes,
        }),
      );
    } finally {
      await page.close();
      await proxy.close();
    }
  }

  // ---- Protocol / static header contract (once) --------------------------
  {
    const { readFile } = await import('node:fs/promises');
    const { join } = await import('node:path');
    const { WEB_ROOT } = await import('./lib/runner.ts');
    const html = await readFile(join(WEB_ROOT, 'public/index.html'), 'utf8');
    const appMatch = /href="([^"]*\/app\.js[^"]*)"/.exec(html) ?? /src="([^"]*\/app\.js[^"]*)"/.exec(html);
    const cssMatch = /href="([^"]*\/globals\.css[^"]*)"/.exec(html);
    let headersOk = 0;
    const headerMeta: Record<string, string | null> = {};
    try {
      for (const match of [appMatch, cssMatch]) {
        const urlPath = match?.[1];
        if (urlPath === undefined) continue;
        const res = await fetch(`${originUrl}${urlPath}`, {
          headers: { 'accept-encoding': 'br, gzip' },
        });
        const path = new URL(res.url).pathname;
        headerMeta[`${path}.content-encoding`] = res.headers.get('content-encoding');
        headerMeta[`${path}.cache-control`] = res.headers.get('cache-control');
        headerMeta[`${path}.vary`] = res.headers.get('vary');
        const cc = res.headers.get('cache-control') ?? '';
        const enc = res.headers.get('content-encoding');
        const ok = cc.includes('immutable') && (enc === 'br' || enc === 'gzip');
        if (ok) headersOk += 1;
        void res.body?.cancel().catch(() => {});
      }
    } catch {
      headersOk = 0;
    }
    const bootstrapRes = await fetch(`${originUrl}/api/bootstrap`);
    headerMeta['bootstrap.cache-control'] = bootstrapRes.headers.get('cache-control');
    void bootstrapRes.body?.cancel().catch(() => {});
    const apiNoStore = (bootstrapRes.headers.get('cache-control') ?? '').includes('no-store') ? 1 : 0;
    metrics.push(
      makeMetric({
        suite: 'remote',
        id: 'remote.protocol_headers_ok',
        name: 'Precompressed immutable versioned shell assets + no-store API',
        unit: 'count',
        direction: 'higher',
        value: headersOk >= 2 && apiNoStore === 1 ? 1 : 0,
        budget: { min: 1, label: 'must hold (immutable + br/gzip assets, no-store API)' },
        meta: headerMeta,
      }),
    );
  }

  return metrics;
}
