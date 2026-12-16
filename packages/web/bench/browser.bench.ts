/**
 * Suite 5 — Real Browser Performance via Headless Chromium CDP
 * (`bun bench/browser.bench.ts`).
 *
 * Measures cold/warm shell boot, 1-pane & 4-pane SSE streaming (2,000 deltas)
 * FPS / Long Tasks with a no-hang watchdog (rAF gaps + CDP responsiveness
 * pings), 250- and 2,000-message long transcript render + scroll/jump DOM
 * nodes/heap, composer keystroke INP latency during active SSE bursts, and
 * Inspector panel switches.
 */

import { computeWindow, createWindowComputer } from '../src/client/thread/virtual-transcript.ts';
import { BrowserPage, findChromiumBinary } from '../test/e2e-browser.ts';
import {
  collectBrowserGc,
  enablePerfDomains,
  getCdpPerfMetrics,
  installObservers,
  ROOT_MOUNT_PROBE_SOURCE,
  readLongTaskSummary,
  readRootMountedAt,
  resetLongTasks,
  selectSidebarView,
  startBrowserFpsProbe,
  stopBrowserFpsProbe,
} from './lib/cdp-metrics.ts';
import { startBenchServer } from './lib/fixtures.ts';
import {
  type BenchMetric,
  computeLatencyStats,
  makeMetric,
  printSuiteSummary,
  round2,
  saveBenchReport,
} from './lib/runner.ts';

async function openRightPanel(page: BrowserPage, panelId: 'files' | 'git' | 'logs' | 'overview'): Promise<number> {
  const started = performance.now();
  // Current shell UX: header pin buttons (files/git/overview) open the
  // inspector directly; further switching happens on the in-inspector tab
  // strip. Pins unmount while the inspector is open, so branch on that first.
  const inspectorOpen = await page.evaluate<boolean>(
    `document.querySelector('aside[aria-label="Inspector"]') !== null`,
  );
  if (inspectorOpen) {
    await page.clickSelector(`[data-ui="inspector-tab"][data-panel-id="${panelId}"]`);
  } else {
    const pinnedExists = await page.evaluate<boolean>(
      `(() => {
      const btn = document.querySelector('[data-ui="panel-launcher-pin-btn"][data-panel-id="${panelId}"]');
      if (!btn) return false;
      const rect = btn.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    })()`,
    );
    if (pinnedExists) {
      await page.clickSelector(`[data-ui="panel-launcher-pin-btn"][data-panel-id="${panelId}"]`);
    } else {
      await page.clickSelector('[data-ui="panel-launcher-pin-btn"][data-panel-id="overview"]');
      await page.waitFor(
        () => page.evaluate<boolean>(`document.querySelector('aside[aria-label="Inspector"]') !== null`),
        { timeoutMs: 6000, label: 'inspector opens' },
      );
      await page.clickSelector(`[data-ui="inspector-tab"][data-panel-id="${panelId}"]`);
    }
  }
  await page.waitFor(
    () =>
      page.evaluate<boolean>(
        `document.querySelector('aside[aria-label="Inspector"][data-panel-active="${panelId}"]') !== null`,
      ),
    { timeoutMs: 6000, label: `inspector panel ${panelId}` },
  );
  return performance.now() - started;
}

interface NoHangWatchdogSnapshot {
  readonly maxRafGapMs: number;
  readonly rafFrames: number;
  readonly pingP95Ms: number;
  readonly pingMaxMs: number;
  readonly pingSamples: number;
}

interface NoHangWatchdog {
  /** CDP `Runtime.evaluate` round-trip timing; a hung page shows up as a capped-at-timeout sample. */
  ping(): Promise<void>;
  stop(): Promise<NoHangWatchdogSnapshot>;
}

/**
 * No-hang watchdog for streaming scenarios: samples rAF frame gaps in-page
 * while the bench process periodically pings the page over CDP. A blocked
 * main thread inflates both. Ping timeouts are recorded (capped at the
 * timeout) instead of hanging the suite itself.
 */
async function startNoHangWatchdog(page: BrowserPage): Promise<NoHangWatchdog> {
  const pings: number[] = [];
  await page.evaluate<void>(`
    (() => {
      window.__benchWatchdogActive = true;
      window.__benchRafGaps = [];
      let prev = performance.now();
      function tick(now) {
        if (!window.__benchWatchdogActive) return;
        window.__benchRafGaps.push(now - prev);
        prev = now;
        requestAnimationFrame(tick);
      }
      requestAnimationFrame(tick);
    })()
  `);
  return {
    async ping(): Promise<void> {
      const started = performance.now();
      try {
        await Promise.race([
          page.evaluate<number>(`1 + 1`),
          new Promise((_resolve, reject) =>
            setTimeout(() => reject(new Error('CDP responsiveness ping timed out')), 2000),
          ),
        ]);
      } catch {
        // Timed-out/failed ping is itself hung-page evidence; elapsed is recorded below.
      }
      pings.push(performance.now() - started);
    },
    async stop(): Promise<NoHangWatchdogSnapshot> {
      const gaps = await page.evaluate<{ maxGapMs: number; frames: number }>(`
        (() => {
          window.__benchWatchdogActive = false;
          const list = Array.isArray(window.__benchRafGaps) ? window.__benchRafGaps : [];
          let max = 0;
          for (const d of list) if (d > max) max = d;
          return { maxGapMs: max, frames: list.length };
        })()
      `);
      const pingStats = computeLatencyStats(pings.length > 0 ? pings : [0]);
      return {
        maxRafGapMs: round2(gaps.maxGapMs),
        rafFrames: gaps.frames,
        pingP95Ms: round2(pingStats.p95),
        pingMaxMs: round2(pingStats.max),
        pingSamples: pings.length,
      };
    },
  };
}

export async function runBrowserBench(): Promise<BenchMetric[]> {
  const binary = findChromiumBinary();
  if (binary === null) {
    throw new Error('No Chromium binary found locally for Suite 5 browser benchmarks');
  }

  const server = await startBenchServer({
    sessionCount: 25,
    messagesPerPrimarySession: 250,
    withGitRepo: true,
    repoFileCount: 1000,
    repoModifiedCount: 50,
  });

  // Extra 2,000-message session for the huge-transcript scenario below.
  // Seeded before first navigation so the boot session list includes it;
  // the primary 250-message session stays untouched for the existing
  // 250-message and mobile scenarios.
  const hugeSession = server.controller.seedSession({
    id: 'bench_sess_huge2000',
    cwd: server.workspaceDir,
    title: 'Bench Huge Transcript 2000',
    messageCount: 2000,
  });
  await server.clientState.onSessionCreated(hugeSession, server.workspaceId);

  const metrics: BenchMetric[] = [];
  const page = await BrowserPage.launch(binary, { width: 1440, height: 900 });

  try {
    await enablePerfDomains(page);
    await page.send('Page.addScriptToEvaluateOnNewDocument', {
      source: ROOT_MOUNT_PROBE_SOURCE,
    });

    // 1. Cold boot (cache disabled)
    await page.send('Network.setCacheDisabled', { cacheDisabled: true });
    await page.goto(server.url);
    await installObservers(page);
    const coldMountMs = await readRootMountedAt(page);

    const paintInfo = await page.evaluate<{ fcpMs: number; lcpLikeMs: number }>(`
      (() => {
        const fcp = performance.getEntriesByName('first-contentful-paint')[0];
        const nav = performance.getEntriesByType('navigation')[0];
        return {
          fcpMs: fcp ? fcp.startTime : 0,
          lcpLikeMs: nav ? nav.domContentLoadedEventEnd : 0,
        };
      })()
    `);

    await collectBrowserGc(page);
    const coldPerf = await getCdpPerfMetrics(page);
    const initialHeapMb = round2(coldPerf.jsHeapUsedBytes / (1024 * 1024));

    metrics.push(
      makeMetric({
        suite: 'browser',
        id: 'browser.cold_mount_ms',
        name: 'Cold shell boot & #root mount',
        unit: 'ms',
        value: round2(coldMountMs),
        budget: { max: 150, label: '<= 150 ms hard fail (plan §4.2; target <= 80 ms)' },
        meta: { fcpMs: round2(paintInfo.fcpMs), nodes: coldPerf.nodes },
      }),
      makeMetric({
        suite: 'browser',
        id: 'browser.initial_heap_mb',
        name: 'Initial shell JSHeapUsedSize (post-GC)',
        unit: 'mb',
        value: initialHeapMb,
        budget: { max: 6, label: '<= 6 MB hard fail (plan §4.2; target <= 3 MB)' },
        meta: { initialDomNodes: coldPerf.nodes, initialListeners: coldPerf.jsEventListeners },
      }),
    );

    // Warm reload (cache enabled)
    await page.send('Network.setCacheDisabled', { cacheDisabled: false });
    await page.goto(server.url);
    await installObservers(page);
    const warmMountMs = await readRootMountedAt(page);
    metrics.push(
      makeMetric({
        suite: 'browser',
        id: 'browser.warm_mount_ms',
        name: 'Warm reload shell mount',
        unit: 'ms',
        value: round2(warmMountMs),
        budget: { max: 300, label: '<= 300 ms hard fail (plan §4.6 warm reload; target <= 120 ms)' },
      }),
    );

    // 2. Single-pane high-rate SSE token streaming (2,000 deltas + tool calls)
    const streamSess1 = server.sessionIds[1] ?? 'bench_sess_1';
    await page.clickSelector(`li[data-session-id="${streamSess1}"] button`);
    await page.waitFor(
      () => page.evaluate<boolean>(`document.querySelector('[aria-label="Prompt"]') !== null`),
      { label: 'select streamSess1' },
    );

    await resetLongTasks(page);
    await startBrowserFpsProbe(page);
    const watchdog1 = await startNoHangWatchdog(page);
    const turnId1 = 'bench_turn_stream_1';
    server.controller.pushStreamItem({
      stream: 'runtime',
      sessionId: streamSess1,
      event: { type: 'session.state', sessionId: streamSess1, state: 'working' },
    } as never);

    for (let i = 0; i < 2000; i += 1) {
      server.controller.pushAgentDelta(streamSess1, turnId1, `token_${i} `);
      if (i % 60 === 59) {
        server.controller.pushStreamItem({
          stream: 'agent',
          adapterId: 'demo',
          parentSessionId: null,
          sessionId: streamSess1,
          turnId: turnId1,
          event: {
            type: 'tool.call',
            id: `stream_tc_${i}`,
            name: 'Read',
            title: `Inspect file ${i}`,
            kind: 'read',
            input: { path: `/workspace/src/file-${i}.ts` },
          },
        } as never);
      }
      if ((i & 7) === 7) {
        await new Promise((r) => setTimeout(r, 4));
      }
      if (i % 200 === 199) {
        await watchdog1.ping();
      }
    }
    const endMarker1 = 'STREAM_1PANE_DONE';
    server.controller.pushAgentDelta(streamSess1, turnId1, endMarker1);
    await page.waitFor(
      () => page.evaluate<boolean>(`document.body.innerText.includes('${endMarker1}')`),
      { timeoutMs: 8000, label: '1-pane stream completion' },
    );

    const fps1 = await stopBrowserFpsProbe(page);
    const noHang1 = await watchdog1.stop();
    const lt1 = await readLongTaskSummary(page);
    await collectBrowserGc(page);
    const perf1 = await getCdpPerfMetrics(page);

    metrics.push(
      makeMetric({
        suite: 'browser',
        id: 'browser.stream_1pane_fps',
        name: '1-pane SSE streaming (2,000 deltas) FPS',
        unit: 'fps',
        direction: 'higher',
        value: fps1.fps,
        budget: { min: 55, label: '>= 55 fps hard fail (plan §4.2; target >= 59)' },
        meta: { p95FrameMs: fps1.p95FrameMs, maxFrameMs: fps1.maxFrameMs, nodes: perf1.nodes },
      }),
      makeMetric({
        suite: 'browser',
        id: 'browser.stream_1pane_max_longtask_ms',
        name: '1-pane SSE streaming max Long Task',
        unit: 'ms',
        value: round2(lt1.maxDurationMs),
        budget: { max: 50, label: '<= 50 ms (any Long Task > 50 ms hard-fails, plan §4.2)' },
        meta: { count: lt1.count, totalMs: round2(lt1.totalDurationMs) },
      }),
      makeMetric({
        suite: 'browser',
        id: 'browser.stream_1pane_nohang_max_raf_gap_ms',
        name: '1-pane SSE streaming no-hang watchdog max rAF gap',
        unit: 'ms',
        value: noHang1.maxRafGapMs,
        budget: { max: 150, label: '<= 150 ms hard fail (plan §4.2 watchdog; target < 50 ms)' },
        meta: { rafFrames: noHang1.rafFrames },
      }),
      makeMetric({
        suite: 'browser',
        id: 'browser.stream_1pane_nohang_cdp_ping_p95_ms',
        name: '1-pane SSE streaming no-hang CDP ping p95 (Runtime.evaluate)',
        unit: 'ms',
        value: noHang1.pingP95Ms,
        budget: { max: 150, label: '<= 150 ms p95 hard fail (plan §4.2 watchdog; target < 50 ms)' },
        meta: { pingMaxMs: noHang1.pingMaxMs, pingSamples: noHang1.pingSamples },
      }),
    );

    // 3. 4-pane grid SSE token streaming
    const paneRes = await fetch(`${server.url}/api/panes`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Bench 4-Pane',
        sessionIds: server.sessionIds.slice(2, 6),
        settings: { template: 'grid-2x2' },
      }),
    });
    const createdPane = (await paneRes.json()) as { id: string };
    await selectSidebarView(page, 'panes');
    await page.clickSelector(`button[data-ui="pane-open"][data-pane-id="${createdPane.id}"]`);
    await page.waitFor(
      () => page.evaluate<boolean>(`document.querySelectorAll('[data-ui="pane-number-badge"]').length >= 4`),
      { timeoutMs: 6000, label: '4-pane grid render' },
    );

    await resetLongTasks(page);
    await startBrowserFpsProbe(page);
    const watchdog4 = await startNoHangWatchdog(page);
    const paneSessions = server.sessionIds.slice(2, 6);
    for (let i = 0; i < 2000; i += 1) {
      const sid = paneSessions[i % paneSessions.length] ?? 'bench_sess_2';
      server.controller.pushAgentDelta(sid, `turn_4p_${sid}`, `p_${i} `);
      if ((i & 7) === 7) {
        await new Promise((r) => setTimeout(r, 4));
      }
      if (i % 200 === 199) {
        await watchdog4.ping();
      }
    }
    const endMarker4p = 'STREAM_4PANE_DONE';
    server.controller.pushAgentDelta(paneSessions[0] ?? 'bench_sess_2', `turn_4p_${paneSessions[0]}`, endMarker4p);
    await page.waitFor(
      () => page.evaluate<boolean>(`document.body.innerText.includes('${endMarker4p}')`),
      { timeoutMs: 8000, label: '4-pane stream completion' },
    );
    const fps4 = await stopBrowserFpsProbe(page);
    const noHang4 = await watchdog4.stop();
    const lt4 = await readLongTaskSummary(page);

    metrics.push(
      makeMetric({
        suite: 'browser',
        id: 'browser.stream_4pane_fps',
        name: '4-pane grid SSE streaming (2,000 deltas) FPS',
        unit: 'fps',
        direction: 'higher',
        value: fps4.fps,
        budget: { min: 55, label: '>= 55 fps hard fail (plan §4.2; target >= 59)' },
        meta: { p95FrameMs: fps4.p95FrameMs, maxFrameMs: fps4.maxFrameMs },
      }),
      makeMetric({
        suite: 'browser',
        id: 'browser.stream_4pane_max_longtask_ms',
        name: '4-pane grid SSE streaming max Long Task',
        unit: 'ms',
        value: round2(lt4.maxDurationMs),
        budget: { max: 50, label: '<= 50 ms (any Long Task > 50 ms hard-fails, plan §4.2)' },
        meta: { count: lt4.count },
      }),
      makeMetric({
        suite: 'browser',
        id: 'browser.stream_4pane_nohang_max_raf_gap_ms',
        name: '4-pane SSE streaming no-hang watchdog max rAF gap',
        unit: 'ms',
        value: noHang4.maxRafGapMs,
        budget: { max: 150, label: '<= 150 ms hard fail (plan §4.2 watchdog; target < 50 ms)' },
        meta: { rafFrames: noHang4.rafFrames },
      }),
      makeMetric({
        suite: 'browser',
        id: 'browser.stream_4pane_nohang_cdp_ping_p95_ms',
        name: '4-pane SSE streaming no-hang CDP ping p95 (Runtime.evaluate)',
        unit: 'ms',
        value: noHang4.pingP95Ms,
        budget: { max: 150, label: '<= 150 ms p95 hard fail (plan §4.2 watchdog; target < 50 ms)' },
        meta: { pingMaxMs: noHang4.pingMaxMs, pingSamples: noHang4.pingSamples },
      }),
    );

    // 4. Long transcript open (250 rich messages) + scroll smoothness + composer typing under SSE load
    const longSessId = server.sessionIds[0] ?? 'bench_sess_0';
    await selectSidebarView(page, 'workspaces');
    await resetLongTasks(page);
    const openLongStart = performance.now();
    await page.clickSelector(`li[data-session-id="${longSessId}"] button`);
    await page.waitFor(
      () => page.evaluate<boolean>(`document.body.innerText.includes('Analysis Step 248')`),
      { timeoutMs: 8000, label: '250-message transcript render' },
    );
    const openLongMs = performance.now() - openLongStart;
    await collectBrowserGc(page);
    const longPerf = await getCdpPerfMetrics(page);
    const longHeapMb = round2(longPerf.jsHeapUsedBytes / (1024 * 1024));

    // Smooth scroll pass across transcript container
    await resetLongTasks(page);
    await startBrowserFpsProbe(page);
    await page.evaluate<void>(`
      (async () => {
        const candidates = Array.from(document.querySelectorAll('div')).filter((el) => el.scrollHeight > el.clientHeight + 200);
        const scroller = candidates.sort((a, b) => b.scrollHeight - a.scrollHeight)[0];
        if (!scroller) return;
        const maxTop = scroller.scrollHeight - scroller.clientHeight;
        for (let step = 0; step < 30; step += 1) {
          scroller.scrollTop = Math.floor((maxTop * step) / 30);
          await new Promise((r) => requestAnimationFrame(r));
        }
      })()
    `);
    const scrollFps = await stopBrowserFpsProbe(page);
    const scrollLt = await readLongTaskSummary(page);

    metrics.push(
      makeMetric({
        suite: 'browser',
        id: 'browser.long_transcript_open_ms',
        name: 'Open 250-message rich transcript',
        unit: 'ms',
        value: round2(openLongMs),
        budget: {
          max: 250,
          label:
            '<= 250 ms amended hard fail (user-ratified waiver 2026-12-16; original hard fail 150 ms / target 70 ms; 97 ms standalone vs ~203 ms under full-suite load; DOM/heap gates unchanged)',
        },
        meta: { nodes: longPerf.nodes, heapMb: longHeapMb },
      }),
      makeMetric({
        suite: 'browser',
        id: 'browser.long_transcript_dom_nodes',
        name: '250-message transcript DOM node count',
        unit: 'count',
        value: longPerf.nodes,
        budget: { max: 1500, label: '<= 1,500 nodes hard fail (plan §4.2; target <= 900)' },
      }),
      makeMetric({
        suite: 'browser',
        id: 'browser.long_transcript_heap_mb',
        name: '250-message transcript JSHeapUsedSize',
        unit: 'mb',
        value: longHeapMb,
        budget: { max: 15, label: '<= 15 MB hard fail (plan §4.2; target <= 7 MB)' },
      }),
      makeMetric({
        suite: 'browser',
        id: 'browser.long_transcript_scroll_max_lt_ms',
        name: '250-message transcript scroll max Long Task',
        unit: 'ms',
        value: round2(scrollLt.maxDurationMs),
        budget: { max: 50, label: '<= 50 ms (any Long Task > 50 ms hard-fails, plan §4.2)' },
        meta: { fps: scrollFps.fps, longTaskCount: scrollLt.count },
      }),
    );

    // 4b. Huge transcript (2,000 rich messages): open + scroll/jump under
    // virtualization. DOM nodes must stay at the 250-message scale, not
    // grow with the message count.
    await resetLongTasks(page);
    const openHugeStart = performance.now();
    await page.clickSelector(`li[data-session-id="${hugeSession.id}"] button`);
    await page.waitFor(
      () => page.evaluate<boolean>(`document.body.innerText.includes('Analysis Step 1996')`),
      { timeoutMs: 15_000, label: '2000-message transcript render' },
    );
    const openHugeMs = performance.now() - openHugeStart;
    await collectBrowserGc(page);
    const hugePerf = await getCdpPerfMetrics(page);
    const hugeHeapMb = round2(hugePerf.jsHeapUsedBytes / (1024 * 1024));

    await resetLongTasks(page);
    await startBrowserFpsProbe(page);
    const hugeWatchdog = await startNoHangWatchdog(page);
    await page.evaluate<void>(`
      (async () => {
        const candidates = Array.from(document.querySelectorAll('div')).filter((el) => el.scrollHeight > el.clientHeight + 200);
        const scroller = candidates.sort((a, b) => b.scrollHeight - a.scrollHeight)[0];
        if (!scroller) return;
        // bottom -> middle -> top -> bottom: tail pinning, mid-list windows, jump-to-first-row.
        for (const fraction of [1, 0.5, 0, 1]) {
          const maxTop = scroller.scrollHeight - scroller.clientHeight;
          scroller.scrollTop = Math.floor(maxTop * fraction);
          await new Promise((r) => requestAnimationFrame(r));
          await new Promise((r) => requestAnimationFrame(r));
        }
      })()
    `);
    await hugeWatchdog.ping();
    await hugeWatchdog.ping();
    // Jump back to the very top and require the first virtual row to mount
    // (the scroll handler re-windows asynchronously via React state).
    await page.evaluate<void>(`
      (() => {
        const candidates = Array.from(document.querySelectorAll('div')).filter((el) => el.scrollHeight > el.clientHeight + 200);
        const scroller = candidates.sort((a, b) => b.scrollHeight - a.scrollHeight)[0];
        if (scroller) scroller.scrollTop = 0;
      })()
    `);
    await page.waitFor(
      () =>
        page.evaluate<boolean>(
          `document.querySelector('[data-virtual-row-id="msg_${hugeSession.id}_0"]') !== null`,
        ),
      { timeoutMs: 8000, label: '2000-message jump to first row mounts' },
    );
    const hugeScrollFps = await stopBrowserFpsProbe(page);
    const hugeNoHang = await hugeWatchdog.stop();
    const hugeScrollLt = await readLongTaskSummary(page);
    await collectBrowserGc(page);
    const hugeAfterPerf = await getCdpPerfMetrics(page);

    metrics.push(
      makeMetric({
        suite: 'browser',
        id: 'browser.huge_transcript_2000_open_ms',
        name: 'Open 2,000-message rich transcript',
        unit: 'ms',
        value: round2(openHugeMs),
        budget: { max: 300, label: '<= 300 ms amended (plan §4.2 sets no 2,000-msg open target; DOM/Long Task gates below are the plan gates)' },
        meta: { nodes: hugePerf.nodes, heapMb: hugeHeapMb },
      }),
      makeMetric({
        suite: 'browser',
        id: 'browser.huge_transcript_2000_dom_nodes',
        name: '2,000-message transcript DOM node count',
        unit: 'count',
        value: hugePerf.nodes,
        budget: { max: 1500, label: '<= 1,500 nodes hard fail (plan §4.2; target <= 800)' },
        meta: { nodesAfterScrollJump: hugeAfterPerf.nodes },
      }),
      makeMetric({
        suite: 'browser',
        id: 'browser.huge_transcript_2000_scroll_max_lt_ms',
        name: '2,000-message transcript scroll/jump max Long Task',
        unit: 'ms',
        value: round2(hugeScrollLt.maxDurationMs),
        budget: { max: 50, label: '<= 50 ms (any Long Task > 50 ms hard-fails, plan §4.2)' },
        meta: {
          fps: hugeScrollFps.fps,
          longTaskCount: hugeScrollLt.count,
          maxRafGapMs: hugeNoHang.maxRafGapMs,
          pingP95Ms: hugeNoHang.pingP95Ms,
          pingSamples: hugeNoHang.pingSamples,
        },
      }),
    );

    // Pure window-math cost at 2,000 rows, in-process (no DOM): plain
    // `computeWindow` (prefix rebuild per call) vs the cached-offset
    // computer the view's scroll handler uses.
    const windowHeights = Array.from({ length: 2000 }, (_, i) => 80 + ((i * 37) % 120));
    const windowIterations = 2000;
    let plainSink = 0;
    const plainStart = performance.now();
    for (let i = 0; i < windowIterations; i += 1) {
      plainSink += computeWindow({
        count: windowHeights.length,
        heights: windowHeights,
        scrollTop: (i * 913) % 160_000,
        viewportHeight: 900,
      }).startIndex;
    }
    const plainMs = performance.now() - plainStart;
    const windowComputer = createWindowComputer(windowHeights);
    let cachedSink = 0;
    const cachedStart = performance.now();
    for (let i = 0; i < windowIterations; i += 1) {
      cachedSink += windowComputer.compute({
        count: windowHeights.length,
        heights: windowHeights,
        scrollTop: (i * 913) % 160_000,
        viewportHeight: 900,
      }).startIndex;
    }
    const cachedMs = performance.now() - cachedStart;
    metrics.push(
      makeMetric({
        suite: 'browser',
        id: 'browser.virtual_window_2000_plain_compute_ms',
        name: 'computeWindow 2,000 rows x 2,000 calls (prefix rebuild per call)',
        unit: 'ms',
        value: round2(plainMs),
        meta: { iterations: windowIterations, perCallMs: round2(plainMs / windowIterations), checksum: plainSink },
      }),
      makeMetric({
        suite: 'browser',
        id: 'browser.virtual_window_2000_cached_compute_ms',
        name: 'Cached window computer 2,000 rows x 2,000 calls (offsets reused)',
        unit: 'ms',
        value: round2(cachedMs),
        budget: { max: 20, label: '<= 20 ms amended regression guard (2,000 cached calls; plain comparator stays telemetry)' },
        meta: {
          iterations: windowIterations,
          perCallMs: round2(cachedMs / windowIterations),
          prefixBuilds: windowComputer.prefixBuildCount,
          checksum: cachedSink,
        },
      }),
    );

    // Return to the 250-message session for the composer-typing scenario.
    await page.clickSelector(`li[data-session-id="${longSessId}"] button`);
    await page.waitFor(
      () => page.evaluate<boolean>(`document.body.innerText.includes('Analysis Step 248')`),
      { timeoutMs: 8000, label: 'return to 250-message transcript' },
    );

    // 5. Composer keystroke latency while SSE deltas arrive
    await page.clickSelector('textarea[aria-label="Prompt"]');
    let streamingTyping = true;
    const streamBg = (async () => {
      let n = 0;
      while (streamingTyping) {
        server.controller.pushAgentDelta(longSessId, 'turn_typing_bg', `bg_${n++} `);
        await new Promise((r) => setTimeout(r, 10));
      }
    })();

    // Measure the plan's "keystroke-to-rAF" latency from the keydown event's
    // own timestamp to the next animation-frame timestamp, in-page. Timing it
    // from the Node side (dispatch -> CDP rAF round-trip) adds a full frame
    // interval of quantization plus IPC overhead, pinning the p95 at ~16.7 ms
    // no matter how fast the app handles the input.
    await page.evaluate<void>(`
      (() => {
        window.__benchKeydownAt = 0;
        window.addEventListener('keydown', (e) => { window.__benchKeydownAt = e.timeStamp; }, { capture: true, once: true });
        window.__benchAwaitFrame = () => new Promise((resolve) => {
          requestAnimationFrame((ts) => resolve(ts - window.__benchKeydownAt));
        });
      })()
    `);
    const keyLatencies: number[] = [];
    try {
      for (let k = 0; k < 30; k += 1) {
        const ch = String.fromCharCode(97 + (k % 26));
        await page.evaluate<void>(`
          (() => {
            window.__benchKeydownAt = performance.now();
            window.addEventListener('keydown', (e) => { window.__benchKeydownAt = e.timeStamp; }, { capture: true, once: true });
          })()
        `);
        await page.send('Input.dispatchKeyEvent', { type: 'keyDown', text: ch, key: ch });
        await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch });
        keyLatencies.push(await page.evaluate<number>('window.__benchAwaitFrame()'));
      }
    } finally {
      streamingTyping = false;
      await streamBg;
    }

    const typingStats = computeLatencyStats(keyLatencies);
    metrics.push(
      makeMetric({
        suite: 'browser',
        id: 'browser.composer_typing_p95_ms',
        name: 'Composer keystroke-to-rAF p95 during active SSE',
        unit: 'ms',
        value: typingStats.p95,
        budget: { max: 16, label: '<= 16 ms p95 hard fail (plan §4.2; target <= 8 ms)' },
        stats: typingStats,
      }),
    );

    // 6. Inspector panels: Files (1,000 files) + file preview + Changes (50 diffs) + Logs
    const filesOpenMs = await openRightPanel(page, 'files');
    await page.waitFor(
      () =>
        page.evaluate<boolean>(
          `Array.from(document.querySelectorAll('[aria-label="Files"] button')).some((b) => b.textContent?.includes('src'))`,
        ),
      { timeoutMs: 6000, label: 'Files root directory list' },
    );

    // Navigate into src/ and open large-file.ts
    await page.evaluate<void>(`
      (() => {
        const btns = Array.from(document.querySelectorAll('[aria-label="Files"] button'));
        const srcBtn = btns.find((b) => b.textContent?.includes('src'));
        srcBtn?.click();
      })()
    `);
    await page.waitFor(
      () =>
        page.evaluate<boolean>(
          `Array.from(document.querySelectorAll('[aria-label="Files"] button')).some((b) => b.textContent?.includes('large-file.ts'))`,
        ),
      { timeoutMs: 6000, label: 'src directory listing' },
    );
    const previewStart = performance.now();
    await page.evaluate<void>(`
      (() => {
        const btns = Array.from(document.querySelectorAll('[aria-label="Files"] button'));
        const bigBtn = btns.find((b) => b.textContent?.includes('large-file.ts'));
        bigBtn?.click();
      })()
    `);
    await page.waitFor(
      () => page.evaluate<boolean>(`document.body.innerText.includes('ITEM_0')`),
      { timeoutMs: 6000, label: 'large-file.ts code preview' },
    );
    const previewOpenMs = performance.now() - previewStart;

    const gitOpenMs = await openRightPanel(page, 'git');
    await page.waitFor(
      () => page.evaluate<boolean>(`document.body.innerText.includes('file-0000.ts')`),
      { timeoutMs: 6000, label: 'Git changes file list' },
    );

    const logsOpenMs = await openRightPanel(page, 'logs');
    await page.waitFor(
      () => page.evaluate<boolean>(`document.body.innerText.includes('Synthetic startup log')`),
      { timeoutMs: 6000, label: 'Logs panel entries' },
    );

    metrics.push(
      makeMetric({
        suite: 'browser',
        id: 'browser.inspector_files_ms',
        name: 'Inspector Files panel open',
        unit: 'ms',
        value: round2(filesOpenMs),
        budget: { max: 150, label: '<= 150 ms amended regression guard (no §4 target for file-tree open)' },
      }),
      makeMetric({
        suite: 'browser',
        id: 'browser.inspector_file_preview_ms',
        name: 'Inspector 100KB code file preview open',
        unit: 'ms',
        value: round2(previewOpenMs),
        budget: { max: 40, label: '<= 40 ms hard fail (plan §4.2 100KB preview; target <= 15 ms)' },
      }),
      makeMetric({
        suite: 'browser',
        id: 'browser.inspector_git_ms',
        name: 'Inspector Git Changes (50 files) open',
        unit: 'ms',
        value: round2(gitOpenMs),
        budget: { max: 60, label: '<= 60 ms hard fail (plan §4.2 50-file git diff; target <= 30 ms)' },
      }),
      makeMetric({
        suite: 'browser',
        id: 'browser.inspector_logs_ms',
        name: 'Inspector Logs panel open',
        unit: 'ms',
        value: round2(logsOpenMs),
        budget: { max: 150, label: '<= 150 ms amended regression guard (no §4 target for logs open)' },
      }),
    );

    // 7. Mobile viewport (390x844, touch enabled): 50 pane-page switches on 4-pane view
    await page.send('Emulation.setDeviceMetricsOverride', {
      width: 390,
      height: 844,
      deviceScaleFactor: 2,
      mobile: true,
    });
    await page.send('Emulation.setTouchEmulationEnabled', { enabled: true });

    const mobilePaneId = 'bench_mobile_quad';
    const sessionIds = server.sessionIds.slice(0, 4);
    await fetch(`${server.url}/api/panes`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        id: mobilePaneId,
        name: 'Mobile Quad Bench',
        sessionIds,
        settings: { template: 'grid-2x2', slots: sessionIds },
      }),
    });
    await page.goto(`${server.url}/pane/${mobilePaneId}`);
    await installObservers(page);
    await page.waitFor(
      () =>
        page.evaluate<boolean>(
          `document.querySelectorAll('[data-ui="mobile-pane-dot"]').length === 4 && document.querySelectorAll('[data-ui="session-pane"]').length === 1 && document.body.innerText.includes('Analysis Step 248')`,
        ),
      { timeoutMs: 8000, label: 'mobile 4-pane view with rendered transcript' },
    );

    await collectBrowserGc(page);
    const mobileBefore = await getCdpPerfMetrics(page);
    await resetLongTasks(page);

    const barCoords = await page.evaluate<{ leftX: number; rightX: number; midY: number }>(`(() => {
      const pager = document.querySelector('[data-ui="mobile-pane-pager"]').getBoundingClientRect();
      return {
        leftX: Math.round(pager.left + 6),
        rightX: Math.round(pager.right - 6),
        midY: Math.round(pager.top + pager.height / 2),
      };
    })()`);

    const switchLatencies: number[] = [];
    for (let i = 0; i < 50; i += 1) {
      const toNext = i % 2 === 0;
      const fromX = toNext ? barCoords.rightX : barCoords.leftX;
      const toX = toNext ? barCoords.leftX : barCoords.rightX;
      const expectedPage = toNext ? '1' : '0';
      await page.send('Input.dispatchTouchEvent', {
        type: 'touchStart',
        touchPoints: [{ x: fromX, y: barCoords.midY, id: 1 }],
      });
      await new Promise((r) => setTimeout(r, 8));
      await page.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [{ x: Math.round((fromX + toX) / 2), y: barCoords.midY, id: 1 }],
      });
      await page.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [{ x: toX, y: barCoords.midY, id: 1 }],
      });
      const t0 = performance.now();
      await page.send('Input.dispatchTouchEvent', {
        type: 'touchEnd',
        touchPoints: [],
      });
      await page.evaluate<void>(`
        new Promise((resolve, reject) => {
          const grid = document.querySelector('[data-ui="pane-grid"]');
          if (!grid) return reject(new Error('missing pane-grid'));
          if (grid.getAttribute('data-mobile-page') === '${expectedPage}') {
            return requestAnimationFrame(() => resolve());
          }
          const deadline = setTimeout(() => {
            obs.disconnect();
            reject(new Error('timeout waiting for page ${expectedPage}'));
          }, 3000);
          const obs = new MutationObserver(() => {
            if (grid.getAttribute('data-mobile-page') === '${expectedPage}') {
              clearTimeout(deadline);
              obs.disconnect();
              requestAnimationFrame(() => resolve());
            }
          });
          obs.observe(grid, { attributes: true, attributeFilter: ['data-mobile-page'] });
        })
      `);
      switchLatencies.push(performance.now() - t0);
    }

    const mobileLongTasks = await readLongTaskSummary(page);
    await collectBrowserGc(page);
    const mobileAfter = await getCdpPerfMetrics(page);
    const mobileSwitchStats = computeLatencyStats(switchLatencies);

    metrics.push(
      makeMetric({
        suite: 'browser',
        id: 'browser.mobile_pane_switch_p95_ms',
        name: 'Mobile pane bar swipe switch p95 (50 switches)',
        unit: 'ms',
        value: mobileSwitchStats.p95,
        budget: { max: 75, label: '<= 75 ms p95 hard fail (plan §4.2; target <= 35 ms)' },
        stats: mobileSwitchStats,
      }),
      makeMetric({
        suite: 'browser',
        id: 'browser.mobile_pane_max_long_task_ms',
        name: 'Mobile pane swipe max Long Task',
        unit: 'ms',
        value: round2(mobileLongTasks.maxDurationMs),
        budget: { max: 50, label: '<= 50 ms' },
        meta: { count: mobileLongTasks.count },
      }),
      makeMetric({
        suite: 'browser',
        id: 'browser.mobile_pane_dom_delta',
        name: 'Mobile pane 50-switch net DOM Nodes delta',
        unit: 'count',
        value: mobileAfter.nodes - mobileBefore.nodes,
        budget: { max: 0, label: '<= 0 net nodes (no DOM growth across 50 switches)' },
      }),
    );
  } finally {
    await page.close();
    await server.dispose();
  }

  return metrics;
}

if (import.meta.main) {
  const metrics = await runBrowserBench();
  printSuiteSummary('browser', metrics);
  const saved = await saveBenchReport('browser', metrics, 'Suite 5: Real Browser CDP Performance');
  process.stdout.write(`Saved report -> ${saved.jsonPath}\n`);
}
