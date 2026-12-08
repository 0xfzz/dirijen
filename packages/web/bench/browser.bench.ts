/**
 * Suite 5 — Real Browser Performance via Headless Chromium CDP
 * (`bun bench/browser.bench.ts`).
 *
 * Measures cold/warm shell boot, 1-pane & 4-pane SSE streaming FPS / Long Tasks,
 * 250-message long transcript render + scroll DOM nodes/heap, composer keystroke
 * INP latency during active SSE bursts, and Inspector panel switches.
 */

import { BrowserPage, findChromiumBinary } from '../test/e2e-browser.ts';
import {
  collectBrowserGc,
  enablePerfDomains,
  getCdpPerfMetrics,
  installObservers,
  readLongTaskSummary,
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
    await page.clickSelector('[data-ui="panel-launcher-more"]');
    const ariaMap: Record<string, string> = {
      files: 'Workspace files',
      git: 'Git changes',
      logs: 'Web logs',
      overview: 'Show inspector',
    };
    const label = ariaMap[panelId] ?? panelId;
    await page.clickSelector(`[data-ui="panel-launcher-menu"] [aria-label="${label}"]`);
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

  const metrics: BenchMetric[] = [];
  const page = await BrowserPage.launch(binary, { width: 1440, height: 900 });

  try {
    await enablePerfDomains(page);

    // 1. Cold boot (cache disabled)
    await page.send('Network.setCacheDisabled', { cacheDisabled: true });
    const coldStart = performance.now();
    await page.goto(server.url);
    await installObservers(page);
    const coldMountMs = performance.now() - coldStart;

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
        budget: { max: 800, label: '<= 800 ms' },
        meta: { fcpMs: round2(paintInfo.fcpMs), nodes: coldPerf.nodes },
      }),
      makeMetric({
        suite: 'browser',
        id: 'browser.initial_heap_mb',
        name: 'Initial shell JSHeapUsedSize (post-GC)',
        unit: 'mb',
        value: initialHeapMb,
        budget: { max: 25, label: '<= 25 MB' },
        meta: { initialDomNodes: coldPerf.nodes, initialListeners: coldPerf.jsEventListeners },
      }),
    );

    // Warm reload (cache enabled)
    await page.send('Network.setCacheDisabled', { cacheDisabled: false });
    const warmStart = performance.now();
    await page.goto(server.url);
    await installObservers(page);
    const warmMountMs = performance.now() - warmStart;
    metrics.push(
      makeMetric({
        suite: 'browser',
        id: 'browser.warm_mount_ms',
        name: 'Warm reload shell mount',
        unit: 'ms',
        value: round2(warmMountMs),
      }),
    );

    // 2. Single-pane high-rate SSE token streaming (1,200 deltas + 20 tool calls)
    const streamSess1 = server.sessionIds[1] ?? 'bench_sess_1';
    await page.clickSelector(`li[data-session-id="${streamSess1}"] button`);
    await page.waitFor(
      () => page.evaluate<boolean>(`document.querySelector('[aria-label="Prompt"]') !== null`),
      { label: 'select streamSess1' },
    );

    await resetLongTasks(page);
    await startBrowserFpsProbe(page);
    const turnId1 = 'bench_turn_stream_1';
    server.controller.pushStreamItem({
      stream: 'runtime',
      sessionId: streamSess1,
      event: { type: 'session.state', sessionId: streamSess1, state: 'working' },
    } as never);

    for (let i = 0; i < 1200; i += 1) {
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
    }
    const endMarker1 = 'STREAM_1PANE_DONE';
    server.controller.pushAgentDelta(streamSess1, turnId1, endMarker1);
    await page.waitFor(
      () => page.evaluate<boolean>(`document.body.innerText.includes('${endMarker1}')`),
      { timeoutMs: 8000, label: '1-pane stream completion' },
    );

    const fps1 = await stopBrowserFpsProbe(page);
    const lt1 = await readLongTaskSummary(page);
    await collectBrowserGc(page);
    const perf1 = await getCdpPerfMetrics(page);

    metrics.push(
      makeMetric({
        suite: 'browser',
        id: 'browser.stream_1pane_fps',
        name: '1-pane SSE streaming (1,200 deltas) FPS',
        unit: 'fps',
        direction: 'higher',
        value: fps1.fps,
        budget: { min: 50, label: '>= 50 fps' },
        meta: { p95FrameMs: fps1.p95FrameMs, maxFrameMs: fps1.maxFrameMs, nodes: perf1.nodes },
      }),
      makeMetric({
        suite: 'browser',
        id: 'browser.stream_1pane_max_longtask_ms',
        name: '1-pane SSE streaming max Long Task',
        unit: 'ms',
        value: round2(lt1.maxDurationMs),
        budget: { max: 100, label: '<= 100 ms' },
        meta: { count: lt1.count, totalMs: round2(lt1.totalDurationMs) },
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
    const paneSessions = server.sessionIds.slice(2, 6);
    for (let i = 0; i < 1200; i += 1) {
      const sid = paneSessions[i % paneSessions.length] ?? 'bench_sess_2';
      server.controller.pushAgentDelta(sid, `turn_4p_${sid}`, `p_${i} `);
      if ((i & 7) === 7) {
        await new Promise((r) => setTimeout(r, 4));
      }
    }
    const endMarker4p = 'STREAM_4PANE_DONE';
    server.controller.pushAgentDelta(paneSessions[0] ?? 'bench_sess_2', `turn_4p_${paneSessions[0]}`, endMarker4p);
    await page.waitFor(
      () => page.evaluate<boolean>(`document.body.innerText.includes('${endMarker4p}')`),
      { timeoutMs: 8000, label: '4-pane stream completion' },
    );
    const fps4 = await stopBrowserFpsProbe(page);
    const lt4 = await readLongTaskSummary(page);

    metrics.push(
      makeMetric({
        suite: 'browser',
        id: 'browser.stream_4pane_fps',
        name: '4-pane grid SSE streaming (1,200 deltas) FPS',
        unit: 'fps',
        direction: 'higher',
        value: fps4.fps,
        budget: { min: 45, label: '>= 45 fps' },
        meta: { p95FrameMs: fps4.p95FrameMs, maxFrameMs: fps4.maxFrameMs },
      }),
      makeMetric({
        suite: 'browser',
        id: 'browser.stream_4pane_max_longtask_ms',
        name: '4-pane grid SSE streaming max Long Task',
        unit: 'ms',
        value: round2(lt4.maxDurationMs),
        budget: { max: 100, label: '<= 100 ms' },
        meta: { count: lt4.count },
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
        meta: { nodes: longPerf.nodes, heapMb: longHeapMb },
      }),
      makeMetric({
        suite: 'browser',
        id: 'browser.long_transcript_dom_nodes',
        name: '250-message transcript DOM node count',
        unit: 'count',
        value: longPerf.nodes,
        budget: { max: 4000, label: '<= 4,000 nodes' },
      }),
      makeMetric({
        suite: 'browser',
        id: 'browser.long_transcript_heap_mb',
        name: '250-message transcript JSHeapUsedSize',
        unit: 'mb',
        value: longHeapMb,
        budget: { max: 80, label: '<= 80 MB' },
      }),
      makeMetric({
        suite: 'browser',
        id: 'browser.long_transcript_scroll_max_lt_ms',
        name: '250-message transcript scroll max Long Task',
        unit: 'ms',
        value: round2(scrollLt.maxDurationMs),
        budget: { max: 100, label: '<= 100 ms' },
        meta: { fps: scrollFps.fps, longTaskCount: scrollLt.count },
      }),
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

    const keyLatencies: number[] = [];
    try {
      for (let k = 0; k < 30; k += 1) {
        const ch = String.fromCharCode(97 + (k % 26));
        const t0 = performance.now();
        await page.send('Input.dispatchKeyEvent', { type: 'keyDown', text: ch, key: ch });
        await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch });
        await page.evaluate<void>('new Promise((r) => requestAnimationFrame(() => r()))');
        keyLatencies.push(performance.now() - t0);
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
        budget: { max: 32, label: '<= 32 ms p95' },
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
      }),
      makeMetric({
        suite: 'browser',
        id: 'browser.inspector_file_preview_ms',
        name: 'Inspector 100KB code file preview open',
        unit: 'ms',
        value: round2(previewOpenMs),
      }),
      makeMetric({
        suite: 'browser',
        id: 'browser.inspector_git_ms',
        name: 'Inspector Git Changes (50 files) open',
        unit: 'ms',
        value: round2(gitOpenMs),
      }),
      makeMetric({
        suite: 'browser',
        id: 'browser.inspector_logs_ms',
        name: 'Inspector Logs panel open',
        unit: 'ms',
        value: round2(logsOpenMs),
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
          `document.querySelectorAll('[data-ui="mobile-pane-dot"]').length === 2 && document.querySelectorAll('[data-ui="session-pane"]').length === 2 && document.body.innerText.includes('Analysis Step 248')`,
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
        budget: { max: 120, label: '<= 120 ms p95' },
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
        budget: { max: 150, label: '<= 150 nodes' },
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
