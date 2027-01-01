/**
 * Shared Chrome DevTools Protocol telemetry helpers for browser benchmarks &
 * memory leak soak tests (`browser.bench.ts`, `memory.bench.ts`).
 */

import type { BrowserPage } from '../../test/e2e-browser.ts';

export interface CdpMetricsSnapshot {
  readonly jsHeapUsedBytes: number;
  readonly jsHeapTotalBytes: number;
  readonly nodes: number;
  readonly jsEventListeners: number;
  readonly layoutCount: number;
  readonly recalcStyleCount: number;
  readonly scriptDurationMs: number;
}

export interface LongTaskSummary {
  readonly count: number;
  readonly maxDurationMs: number;
  readonly totalDurationMs: number;
}

export async function selectSidebarView(
  page: BrowserPage,
  view: 'workspaces' | 'panes',
): Promise<void> {
  // The sidebar tabs are a segmented radio group titled with their label.
  const label = view === 'workspaces' ? 'Chats' : 'Panes';
  const selector = `[aria-label="Sidebar views"] [role="radio"][title^="${label}"]`;
  await page.waitFor(
    async () => {
      const selected = await page.evaluate<boolean>(
        `document.querySelector('${selector}')?.getAttribute('aria-checked') === 'true'`,
      );
      if (selected) return true;
      await page.evaluate(`document.querySelector('${selector}')?.click()`);
      return false;
    },
    { label: `sidebar view ${view}`, timeoutMs: 8_000 },
  );
}

export async function enablePerfDomains(page: BrowserPage): Promise<void> {
  await page.send('Performance.enable');
  await page.send('HeapProfiler.enable');
  await page.send('Network.enable');
}

export async function collectBrowserGc(page: BrowserPage): Promise<void> {
  await page.send('HeapProfiler.collectGarbage');
}

export async function getCdpPerfMetrics(page: BrowserPage): Promise<CdpMetricsSnapshot> {
  const res = (await page.send('Performance.getMetrics')) as {
    metrics?: Array<{ name: string; value: number }>;
  };
  const map = new Map<string, number>();
  for (const m of res.metrics ?? []) {
    map.set(m.name, m.value);
  }
  return {
    jsHeapUsedBytes: map.get('JSHeapUsedSize') ?? 0,
    jsHeapTotalBytes: map.get('JSHeapTotalSize') ?? 0,
    nodes: map.get('Nodes') ?? 0,
    jsEventListeners: map.get('JSEventListeners') ?? 0,
    layoutCount: map.get('LayoutCount') ?? 0,
    recalcStyleCount: map.get('RecalcStyleCount') ?? 0,
    scriptDurationMs: (map.get('ScriptDuration') ?? 0) * 1000,
  };
}

/**
 * In-page `#root` mount timestamp probe (performance.now at first child
 * mount), installed before navigation via Page.addScriptToEvaluateOnNewDocument.
 * Shared by browser and remote-browser suites so cold/warm boot means the same
 * thing: navigation start -> #root mounted (not CDP poll / load-event wall time).
 */
export const ROOT_MOUNT_PROBE_SOURCE = `(() => {
  try {
    window.__benchBootId = Math.random().toString(36).slice(2);
    window.__benchRootMountedAt = 0;
    const mark = () => {
      const root = document.getElementById('root');
      if (root && root.childElementCount > 0 && window.__benchRootMountedAt === 0) {
        window.__benchRootMountedAt = performance.now();
      }
    };
    const obs = new MutationObserver(mark);
    obs.observe(document, { childList: true, subtree: true });
    const tick = () => {
      mark();
      if (window.__benchRootMountedAt === 0) requestAnimationFrame(tick);
      else obs.disconnect();
    };
    requestAnimationFrame(tick);
    mark();
  } catch (error) {
    window.__probeErr = String(error);
  }
})();`;

export async function readRootMountedAt(page: BrowserPage): Promise<number> {
  const mountedAt = await page.evaluate<number>('window.__benchRootMountedAt || 0');
  if (typeof mountedAt !== 'number' || mountedAt <= 0) {
    throw new Error('Root mount probe did not record a #root mount timestamp');
  }
  return mountedAt;
}

export async function installObservers(page: BrowserPage): Promise<void> {
  await page.evaluate<void>(`
    (() => {
      if (window.__benchObserversInstalled) return;
      window.__benchObserversInstalled = true;
      window.__benchLongTasks = [];
      try {
        const obs = new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) {
            window.__benchLongTasks.push(entry.duration);
          }
        });
        obs.observe({ type: 'longtask', buffered: true });
      } catch {
        // Ignore if longtask entryType unsupported
      }
    })()
  `);
}

export async function resetLongTasks(page: BrowserPage): Promise<void> {
  await page.evaluate<void>(`
    (() => {
      window.__benchLongTasks = [];
    })()
  `);
}

export async function readLongTaskSummary(page: BrowserPage): Promise<LongTaskSummary> {
  return page.evaluate<LongTaskSummary>(`
    (() => {
      const list = Array.isArray(window.__benchLongTasks) ? window.__benchLongTasks : [];
      let max = 0;
      let total = 0;
      for (const d of list) {
        if (d > max) max = d;
        total += d;
      }
      return { count: list.length, maxDurationMs: max, totalDurationMs: total };
    })()
  `);
}

export async function startBrowserFpsProbe(page: BrowserPage): Promise<void> {
  await page.evaluate<void>(`
    (() => {
      window.__benchFpsActive = true;
      window.__benchFrameDeltas = [];
      let prev = performance.now();
      function tick(now) {
        if (!window.__benchFpsActive) return;
        window.__benchFrameDeltas.push(now - prev);
        prev = now;
        requestAnimationFrame(tick);
      }
      requestAnimationFrame(tick);
    })()
  `);
}

export async function stopBrowserFpsProbe(
  page: BrowserPage,
): Promise<{ readonly fps: number; readonly p95FrameMs: number; readonly maxFrameMs: number; readonly frames: number }> {
  return page.evaluate(`
    (() => {
      window.__benchFpsActive = false;
      const deltas = Array.isArray(window.__benchFrameDeltas) ? window.__benchFrameDeltas : [];
      if (deltas.length === 0) return { fps: 0, p95FrameMs: 0, maxFrameMs: 0, frames: 0 };
      const sorted = [...deltas].sort((a, b) => a - b);
      const total = deltas.reduce((a, b) => a + b, 0);
      const avg = total / deltas.length;
      const p95 = sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)] ?? 0;
      const max = sorted[sorted.length - 1] ?? 0;
      return {
        fps: avg > 0 ? Math.min(120, Math.round((1000 / avg) * 100) / 100) : 0,
        p95FrameMs: Math.round(p95 * 100) / 100,
        maxFrameMs: Math.round(max * 100) / 100,
        frames: deltas.length,
      };
    })()
  `);
}
