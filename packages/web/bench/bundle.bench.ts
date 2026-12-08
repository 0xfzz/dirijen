/**
 * Suite 1 — Build, Bundle & Asset Footprint (`bun bench/bundle.bench.ts`).
 *
 * Measures raw/gzip/brotli sizes of `public/app.js`, `public/globals.css`,
 * `public/chunks/*`, `public/file-viewer/`, and build wall-clock latency.
 */

import { spawn } from 'node:child_process';
import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { brotliCompressSync, gzipSync } from 'node:zlib';
import {
  type BenchMetric,
  makeMetric,
  printSuiteSummary,
  round2,
  saveBenchReport,
  WEB_ROOT,
} from './lib/runner.ts';

async function dirSizeRecursive(dir: string): Promise<{ bytes: number; files: number }> {
  let bytes = 0;
  let files = 0;
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        const sub = await dirSizeRecursive(full);
        bytes += sub.bytes;
        files += sub.files;
      } else if (entry.isFile()) {
        const st = await stat(full);
        bytes += st.size;
        files += 1;
      }
    }
  } catch {
    // Optional asset folder may not exist yet.
  }
  return { bytes, files };
}

async function runBuildScript(): Promise<number> {
  const started = performance.now();
  await new Promise<void>((resolve, reject) => {
    const child = spawn('bun', ['build.mjs'], {
      cwd: WEB_ROOT,
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let errText = '';
    child.stderr.on('data', (chunk) => {
      errText += String(chunk);
    });
    child.once('error', reject);
    child.once('exit', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`bun build.mjs failed (${String(code)}): ${errText}`));
    });
  });
  return performance.now() - started;
}

export async function runBundleBench(): Promise<BenchMetric[]> {
  const metrics: BenchMetric[] = [];

  // Measure cold/warm build script timing (clean rebuilds)
  const build1Ms = await runBuildScript();
  const build2Ms = await runBuildScript();
  const warmBuildMs = Math.min(build1Ms, build2Ms);

  const publicDir = join(WEB_ROOT, 'public');
  const appJs = await readFile(join(publicDir, 'app.js'));
  const globalsCss = await readFile(join(publicDir, 'globals.css'));

  const appJsGzip = gzipSync(appJs, { level: 9 });
  const appJsBrotli = brotliCompressSync(appJs);
  const cssGzip = gzipSync(globalsCss, { level: 9 });

  const chunksStats = await dirSizeRecursive(join(publicDir, 'chunks'));
  const viewerStats = await dirSizeRecursive(join(publicDir, 'file-viewer'));
  const totalPublicStats = await dirSizeRecursive(publicDir);

  metrics.push(
    makeMetric({
      id: 'bundle.app_js_raw_kb',
      suite: 'bundle',
      name: 'public/app.js raw size',
      unit: 'kb',
      value: round2(appJs.byteLength / 1024),
      budget: { max: 700, label: '<= 700 KB' },
      meta: { bytes: appJs.byteLength },
    }),
    makeMetric({
      id: 'bundle.app_js_gzip_kb',
      suite: 'bundle',
      name: 'public/app.js gzip size',
      unit: 'kb',
      value: round2(appJsGzip.byteLength / 1024),
      budget: { max: 200, label: '<= 200 KB' },
      meta: { bytes: appJsGzip.byteLength, brotliKb: round2(appJsBrotli.byteLength / 1024) },
    }),
    makeMetric({
      id: 'bundle.app_js_brotli_kb',
      suite: 'bundle',
      name: 'public/app.js brotli size',
      unit: 'kb',
      value: round2(appJsBrotli.byteLength / 1024),
      meta: { bytes: appJsBrotli.byteLength },
    }),
    makeMetric({
      id: 'bundle.globals_css_raw_kb',
      suite: 'bundle',
      name: 'public/globals.css raw size',
      unit: 'kb',
      value: round2(globalsCss.byteLength / 1024),
      budget: { max: 120, label: '<= 120 KB' },
      meta: { bytes: globalsCss.byteLength },
    }),
    makeMetric({
      id: 'bundle.globals_css_gzip_kb',
      suite: 'bundle',
      name: 'public/globals.css gzip size',
      unit: 'kb',
      value: round2(cssGzip.byteLength / 1024),
      budget: { max: 22, label: '<= 22 KB' },
      meta: { bytes: cssGzip.byteLength },
    }),
    makeMetric({
      id: 'bundle.chunks_count',
      suite: 'bundle',
      name: 'Lazy JS chunk file count',
      unit: 'count',
      direction: 'higher',
      value: chunksStats.files,
      meta: { chunksTotalKb: round2(chunksStats.bytes / 1024) },
    }),
    makeMetric({
      id: 'bundle.chunks_total_kb',
      suite: 'bundle',
      name: 'Lazy JS chunks total size',
      unit: 'kb',
      value: round2(chunksStats.bytes / 1024),
      meta: { files: chunksStats.files },
    }),
    makeMetric({
      id: 'bundle.file_viewer_mb',
      suite: 'bundle',
      name: 'public/file-viewer staged size',
      unit: 'mb',
      value: round2(viewerStats.bytes / (1024 * 1024)),
      meta: { files: viewerStats.files, publicTotalMb: round2(totalPublicStats.bytes / (1024 * 1024)) },
    }),
    makeMetric({
      id: 'bundle.build_ms',
      suite: 'bundle',
      name: 'bun build.mjs wall time',
      unit: 'ms',
      value: round2(warmBuildMs),
      budget: { max: 5000, label: '<= 5000 ms' },
      meta: { firstRunMs: round2(build1Ms), secondRunMs: round2(build2Ms) },
    }),
  );

  return metrics;
}

if (import.meta.main) {
  const metrics = await runBundleBench();
  printSuiteSummary('bundle', metrics);
  const saved = await saveBenchReport('bundle', metrics, 'Suite 1: Bundle & Asset Footprint');
  process.stdout.write(`Saved report -> ${saved.jsonPath}\n`);
}
