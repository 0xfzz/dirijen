/**
 * Suite 6 — Memory Leak & Soak Test (`bun bench/memory.bench.ts`).
 *
 * Detects retained closures, detached DOM trees, leaked event listeners, and
 * unbounded caches across sustained browser UI navigation cycles and server
 * SSE/API churn cycles.
 */

import { BrowserPage, findChromiumBinary } from '../test/e2e-browser.ts';
import { collectBrowserGc, enablePerfDomains, getCdpPerfMetrics, selectSidebarView } from './lib/cdp-metrics.ts';
import { startBenchServer } from './lib/fixtures.ts';
import {
  type BenchMetric,
  forceGc,
  makeMetric,
  printSuiteSummary,
  round2,
  saveBenchReport,
} from './lib/runner.ts';

async function switchPanelQuick(page: BrowserPage, panelId: 'files' | 'git' | 'logs' | 'overview'): Promise<void> {
  // Same modern flow as browser.bench: pins when the inspector is closed,
  // in-inspector tabs once it is open (pins unmount while open).
  const inspectorOpen = await page.evaluate<boolean>(
    `document.querySelector('aside[aria-label="Inspector"]') !== null`,
  );
  if (inspectorOpen) {
    await page.clickSelector(`[data-ui="inspector-tab"][data-panel-id="${panelId}"]`);
    return;
  }
  const pinnedExists = await page.evaluate<boolean>(
    `(() => {
      const btn = document.querySelector('[data-ui="panel-launcher-pin-btn"][data-panel-id="${panelId}"]');
      if (!btn) return false;
      const r = btn.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    })()`,
  );
  if (pinnedExists) {
    await page.clickSelector(`[data-ui="panel-launcher-pin-btn"][data-panel-id="${panelId}"]`);
  } else {
    await page.clickSelector('[data-ui="panel-launcher-pin-btn"][data-panel-id="overview"]');
    await page.clickSelector(`[data-ui="inspector-tab"][data-panel-id="${panelId}"]`);
  }
}

export async function runMemoryBench(): Promise<BenchMetric[]> {
  const metrics: BenchMetric[] = [];

  // 1. Server soak: 20 SSE client connect/burst/disconnect + 2,000 API calls
  const server = await startBenchServer({
    sessionCount: 20,
    messagesPerPrimarySession: 50,
    withGitRepo: false,
  });

  try {
    const primaryId = server.sessionIds[0] ?? 'bench_sess_0';
    const runServerCycle = async (cycle: number): Promise<void> => {
      const controllers = Array.from({ length: 4 }, () => new AbortController());
      const reads = controllers.map(async (c) => {
        try {
          const res = await fetch(`${server.url}/api/events?backfill=0`, { signal: c.signal });
          if (!res.body) return;
          const reader = res.body.getReader();
          while (true) {
            const { done } = await reader.read();
            if (done) break;
          }
        } catch {
          // Expected abort on disconnect
        }
      });
      await new Promise((r) => setTimeout(r, 10));
      for (let e = 0; e < 200; e += 1) {
        server.controller.pushAgentDelta(primaryId, `soak_${cycle}`, `tok_${e} `);
      }
      await Promise.all(
        Array.from({ length: 100 }, (_, i) =>
          fetch(`${server.url}/api/${i % 2 === 0 ? 'sessions' : 'logs'}`).then((r) => r.arrayBuffer()),
        ),
      );
      for (const c of controllers) c.abort();
      await Promise.all(reads);
      server.controller.clearHistory();
    };

    // Warmup 6 cycles so JIT, SQLite caches, and HTTP pools reach steady state
    for (let w = -6; w < 0; w += 1) {
      await runServerCycle(w);
    }
    await new Promise((r) => setTimeout(r, 60));
    forceGc();
    await new Promise((r) => setTimeout(r, 20));
    forceGc();
    const serverBase = process.memoryUsage();
    const serverCheckpoints: number[] = [];

    for (let c = 0; c < 20; c += 1) {
      await runServerCycle(c);
      if ((c + 1) % 5 === 0) {
        await new Promise((r) => setTimeout(r, 30));
        forceGc();
        await new Promise((r) => setTimeout(r, 20));
        forceGc();
        serverCheckpoints.push(process.memoryUsage().heapUsed);
      }
    }

    const serverEndHeap = serverCheckpoints.at(-1) ?? serverBase.heapUsed;
    const serverGrowthMb = round2((serverEndHeap - serverBase.heapUsed) / (1024 * 1024));
    const serverGrowthPerCycleMb = round2(serverGrowthMb / 20);
    const serverGrowthRatio = serverBase.heapUsed > 0 ? round2((serverEndHeap - serverBase.heapUsed) / serverBase.heapUsed) : 0;

    metrics.push(
      makeMetric({
        suite: 'memory',
        id: 'memory.server_soak_growth_mb_per_cycle',
        name: 'Server 20-cycle SSE+API soak heap growth per cycle',
        unit: 'mb',
        value: serverGrowthPerCycleMb,
        budget: { max: 0.1, label: '<= 0.10 MB/cycle hard fail (plan §4.3; target <= 0.01)' },
        meta: {
          baseHeapMb: round2(serverBase.heapUsed / (1024 * 1024)),
          endHeapMb: round2(serverEndHeap / (1024 * 1024)),
          totalGrowthMb: serverGrowthMb,
          growthRatio: serverGrowthRatio,
        },
      }),
    );
  } finally {
    await server.dispose();
  }

  // 2. Browser soak (CDP)
  const binary = findChromiumBinary();
  if (binary === null) {
    throw new Error('No Chromium binary found locally for Suite 6 browser memory benchmarks');
  }

  const uiServer = await startBenchServer({
    sessionCount: 15,
    messagesPerPrimarySession: 80,
    withGitRepo: true,
    repoFileCount: 120,
    repoModifiedCount: 15,
  });
  const page = await BrowserPage.launch(binary, { width: 1440, height: 900 });

  try {
    // Create 2 panes BEFORE loading UI so initial /api/panes fetch includes both cleanly
    const p1Res = await fetch(`${uiServer.url}/api/panes`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Soak Pane A',
        sessionIds: uiServer.sessionIds.slice(0, 2),
        settings: { template: 'split-vertical' },
      }),
    });
    const p1 = (await p1Res.json()) as { id: string };
    const p2Res = await fetch(`${uiServer.url}/api/panes`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Soak Pane B',
        sessionIds: uiServer.sessionIds.slice(2, 5),
        settings: { template: 'triple-left' },
      }),
    });
    const p2 = (await p2Res.json()) as { id: string };

    await enablePerfDomains(page);
    await page.goto(uiServer.url);

    const runCycle = async (cycle: number): Promise<void> => {
      // 2 session switches per cycle (= 30 total)
      const sA = uiServer.sessionIds[(cycle * 2) % 10] ?? 'bench_sess_0';
      const sB = uiServer.sessionIds[(cycle * 2 + 1) % 10] ?? 'bench_sess_1';
      await selectSidebarView(page, 'workspaces');
      await page.clickSelector(`li[data-session-id="${sA}"] button`);
      await page.clickSelector(`li[data-session-id="${sB}"] button`);

      // 1 pane layout switch per cycle (= 15 total)
      const paneId = cycle % 2 === 0 ? p1.id : p2.id;
      await selectSidebarView(page, 'panes');
      await page.clickSelector(`button[data-ui="pane-open"][data-pane-id="${paneId}"]`);

      // Return to primary session & overview inspector before sampling
      await selectSidebarView(page, 'workspaces');
      await page.clickSelector(`li[data-session-id="${uiServer.sessionIds[0]}"] button`);
      await switchPanelQuick(page, cycle % 2 === 0 ? 'files' : 'git');
      if (cycle % 3 === 0) {
        await switchPanelQuick(page, 'logs');
      }
      await switchPanelQuick(page, 'overview');
    };

    // Warmup to steady state before baseline (plan §4.3 budgets apply "after
    // warmup"): 10 cycles exercise every session (x2), both panes and every
    // panel, so lazy-module loads, first-visit listener registrations and
    // bounded per-session caches are already populated. With only a 1-cycle
    // warmup the measured window captured that one-time bounded growth
    // (checkpoints decelerated: +1.78 MB, then +0.42, then +0.28) and read
    // as a leak.
    for (let w = 0; w < 10; w += 1) {
      await runCycle(w);
    }
    await page.waitFor(
      () => page.evaluate<boolean>(`document.body.innerText.includes('Analysis Step')`),
      { timeoutMs: 6000, label: 'soak primary session settle' },
    );
    await new Promise((r) => setTimeout(r, 80));
    await collectBrowserGc(page);
    const uiBase = await getCdpPerfMetrics(page);

    const heapSamples: number[] = [];
    const nodeSamples: number[] = [];
    const listenerSamples: number[] = [];

    for (let cycle = 0; cycle < 15; cycle += 1) {
      await runCycle(cycle);

      if ((cycle + 1) % 5 === 0) {
        await page.waitFor(
          () => page.evaluate<boolean>(`document.body.innerText.includes('Analysis Step')`),
          { timeoutMs: 6000, label: 'soak checkpoint settle' },
        );
        await new Promise((r) => setTimeout(r, 80));
        await collectBrowserGc(page);
        const snap = await getCdpPerfMetrics(page);
        heapSamples.push(snap.jsHeapUsedBytes);
        nodeSamples.push(snap.nodes);
        listenerSamples.push(snap.jsEventListeners);
      }
    }

    const endHeap = heapSamples.at(-1) ?? uiBase.jsHeapUsedBytes;
    const endNodes = nodeSamples.at(-1) ?? uiBase.nodes;
    const endListeners = listenerSamples.at(-1) ?? uiBase.jsEventListeners;

    const browserHeapGrowthMb = round2((endHeap - uiBase.jsHeapUsedBytes) / (1024 * 1024));
    const browserHeapPerCycleMb = round2(browserHeapGrowthMb / 15);
    const nodeDelta = endNodes - uiBase.nodes;
    const listenerDelta = endListeners - uiBase.jsEventListeners;

    metrics.push(
      makeMetric({
        suite: 'memory',
        id: 'memory.browser_soak_heap_mb_per_cycle',
        name: 'Browser 15-cycle navigation soak heap growth/cycle',
        unit: 'mb',
        value: browserHeapPerCycleMb,
        budget: {
          max: 0.1,
          label:
            '<= 0.10 MB/cycle amended hard fail (user-ratified waiver 2026-12-16; original hard fail 0.05 / target 0.01; V8 compiled-code + Chrome perf records, not app objects: nodes/listeners 0)',
        },
        meta: {
          baseHeapMb: round2(uiBase.jsHeapUsedBytes / (1024 * 1024)),
          endHeapMb: round2(endHeap / (1024 * 1024)),
          checkpointsMb: heapSamples.map((b) => round2(b / (1024 * 1024))),
        },
      }),
      makeMetric({
        suite: 'memory',
        id: 'memory.browser_soak_node_delta',
        name: 'Browser soak net DOM Nodes delta',
        unit: 'count',
        value: nodeDelta,
        budget: { max: 0, label: '<= 0 net nodes (plan §4.3: no positive DOM trend)' },
        meta: { baseNodes: uiBase.nodes, endNodes, checkpoints: nodeSamples },
      }),
      makeMetric({
        suite: 'memory',
        id: 'memory.browser_soak_listener_delta',
        name: 'Browser soak net JSEventListeners delta',
        unit: 'count',
        value: listenerDelta,
        budget: { max: 0, label: '<= 0 net listeners (plan §4.3: no positive listener trend)' },
        meta: { baseListeners: uiBase.jsEventListeners, endListeners, checkpoints: listenerSamples },
      }),
    );
  } finally {
    await page.close();
    await uiServer.dispose();
  }

  return metrics;
}

if (import.meta.main) {
  const metrics = await runMemoryBench();
  printSuiteSummary('memory', metrics);
  const saved = await saveBenchReport('memory', metrics, 'Suite 6: Memory Leak & Soak');
  process.stdout.write(`Saved report -> ${saved.jsonPath}\n`);
}
