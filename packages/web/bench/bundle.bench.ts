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
  gateExitCode,
  gateRequested,
  makeMetric,
  printSuiteSummary,
  round2,
  saveBenchReport,
  WEB_ROOT,
} from './lib/runner.ts';
import { staticImportClosure } from '../scripts/build-helpers/bundler.mjs';

interface DirStats {
  readonly bytes: number;
  readonly files: number;
  /** `.js` totals (source maps excluded) for the chunks directory. */
  readonly jsBytes: number;
  readonly jsFiles: number;
  /** Source-map totals anywhere under the dir (production budget: zero). */
  readonly mapBytes: number;
  readonly mapFiles: number;
  /**
   * Precompressed `.br`/`.gz` siblings derived at build time. Excluded from
   * `bytes`/`files`: they are alternate encodings of assets already counted,
   * so including them would double-count content and punish wire-efficiency.
   */
  readonly siblingBytes: number;
  readonly siblingFiles: number;
}

async function dirSizeRecursive(dir: string): Promise<DirStats> {
  let bytes = 0;
  let files = 0;
  let jsBytes = 0;
  let jsFiles = 0;
  let mapBytes = 0;
  let mapFiles = 0;
  let siblingBytes = 0;
  let siblingFiles = 0;
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        const sub = await dirSizeRecursive(full);
        bytes += sub.bytes;
        files += sub.files;
        jsBytes += sub.jsBytes;
        jsFiles += sub.jsFiles;
        mapBytes += sub.mapBytes;
        mapFiles += sub.mapFiles;
        siblingBytes += sub.siblingBytes;
        siblingFiles += sub.siblingFiles;
      } else if (entry.isFile()) {
        const st = await stat(full);
        if (entry.name.endsWith('.br') || entry.name.endsWith('.gz')) {
          siblingBytes += st.size;
          siblingFiles += 1;
        } else {
          bytes += st.size;
          files += 1;
          if (entry.name.endsWith('.map')) {
            mapBytes += st.size;
            mapFiles += 1;
          } else if (entry.name.endsWith('.js')) {
            jsBytes += st.size;
            jsFiles += 1;
          }
        }
      }
    }
  } catch {
    // Optional asset folder may not exist yet.
  }
  return { bytes, files, jsBytes, jsFiles, mapBytes, mapFiles, siblingBytes, siblingFiles };
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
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
  const cssBrotli = brotliCompressSync(globalsCss);
  const precompressed = {
    appJsBr: await fileExists(join(publicDir, 'app.js.br')),
    appJsGz: await fileExists(join(publicDir, 'app.js.gz')),
    cssBr: await fileExists(join(publicDir, 'globals.css.br')),
    cssGz: await fileExists(join(publicDir, 'globals.css.gz')),
  };
  const precompressedCount = Object.values(precompressed).filter(Boolean).length;

  // `app.js` alone says little: it statically imports large shared chunks.
  const bootFiles = await Promise.all((await staticImportClosure(publicDir)).map((file) => readFile(file)));
  const bootRawKb = bootFiles.reduce((sum, code) => sum + code.byteLength, 0) / 1024;
  const bootBrotliKb = bootFiles.reduce((sum, code) => sum + brotliCompressSync(code).byteLength, 0) / 1024;

  // Budgets are regression guards around the measured React-floor shell:
  // app.js cannot go below React 19's own size without dropping React, so
  // the plan's stretch targets are tracked via these tightened hard gates
  // plus the zero-map / JS-only chunk gates below.
  metrics.push(
    makeMetric({
      id: 'bundle.app_js_raw_kb',
      suite: 'bundle',
      name: 'public/app.js raw size',
      unit: 'kb',
      value: round2(appJs.byteLength / 1024),
      budget: { max: 140, label: '<= 140 KB raw (React floor regression guard)' },
      meta: { bytes: appJs.byteLength },
    }),
    makeMetric({
      id: 'bundle.app_js_gzip_kb',
      suite: 'bundle',
      name: 'public/app.js gzip size',
      unit: 'kb',
      value: round2(appJsGzip.byteLength / 1024),
      budget: { max: 45, label: '<= 45 KB gzip' },
      meta: { bytes: appJsGzip.byteLength, brotliKb: round2(appJsBrotli.byteLength / 1024) },
    }),
    makeMetric({
      id: 'bundle.app_js_brotli_kb',
      suite: 'bundle',
      name: 'public/app.js brotli size',
      unit: 'kb',
      value: round2(appJsBrotli.byteLength / 1024),
      budget: { max: 40, label: '<= 40 KB brotli' },
      meta: { bytes: appJsBrotli.byteLength },
    }),
    makeMetric({
      id: 'bundle.boot_js_brotli_kb',
      suite: 'bundle',
      name: 'JavaScript loaded before app.js can run (Brotli)',
      unit: 'kb',
      value: round2(bootBrotliKb),
      budget: { max: 325, label: '<= 325 KB Brotli' },
      meta: { files: bootFiles.length, rawKb: round2(bootRawKb) },
    }),
    makeMetric({
      id: 'bundle.globals_css_raw_kb',
      suite: 'bundle',
      name: 'public/globals.css raw size',
      unit: 'kb',
      value: round2(globalsCss.byteLength / 1024),
      budget: { max: 135, label: '<= 135 KB' },
      meta: { bytes: globalsCss.byteLength },
    }),
    makeMetric({
      id: 'bundle.globals_css_gzip_kb',
      suite: 'bundle',
      name: 'public/globals.css gzip size',
      unit: 'kb',
      value: round2(cssGzip.byteLength / 1024),
      budget: { max: 22, label: '<= 22 KB gzip' },
      meta: { bytes: cssGzip.byteLength, brotliKb: round2(cssBrotli.byteLength / 1024) },
    }),
    makeMetric({
      id: 'bundle.maps_bytes',
      suite: 'bundle',
      name: 'Source-map bytes inside public/',
      unit: 'bytes',
      value: totalPublicStats.mapBytes,
      budget: { max: 0, label: '0 production .map files in served root' },
      meta: { mapFiles: totalPublicStats.mapFiles },
    }),
    makeMetric({
      id: 'bundle.chunks_count',
      suite: 'bundle',
      name: 'Lazy JS chunk file count (no maps)',
      unit: 'count',
      value: chunksStats.jsFiles,
      budget: { max: 65, label: '<= 65 JS chunk files' },
      meta: { allFiles: chunksStats.files, chunksTotalKb: round2(chunksStats.bytes / 1024) },
    }),
    makeMetric({
      id: 'bundle.chunks_total_kb',
      suite: 'bundle',
      name: 'Lazy JS chunks total size (no maps)',
      unit: 'kb',
      value: round2(chunksStats.jsBytes / 1024),
      budget: { max: 3800, label: '<= 3800 KB JS-only (built-in previewers + lazy pdfjs-dist)' },
      meta: { files: chunksStats.jsFiles },
    }),
    makeMetric({
      id: 'bundle.precompressed_shell_assets',
      suite: 'bundle',
      name: 'Precompressed shell assets present (app.js/css .br+.gz)',
      unit: 'count',
      direction: 'higher',
      value: precompressedCount,
      budget: { min: 4, label: 'app.js.br/.gz + globals.css.br/.gz must exist' },
      meta: precompressed,
    }),
    makeMetric({
      id: 'bundle.file_viewer_mb',
      suite: 'bundle',
      name: 'public/file-viewer staged size (raw, excl. precompressed siblings)',
      unit: 'mb',
      value: round2(viewerStats.bytes / (1024 * 1024)),
      budget: { max: 0, label: '0 MB (obsolete file-viewer staging removed)' },
      meta: {
        files: viewerStats.files,
        publicTotalMb: round2(totalPublicStats.bytes / (1024 * 1024)),
        siblingMb: round2(viewerStats.siblingBytes / (1024 * 1024)),
        siblingFiles: viewerStats.siblingFiles,
      },
    }),
    makeMetric({
      id: 'bundle.public_total_mb',
      suite: 'bundle',
      name: 'Total public/ footprint (raw, excl. precompressed siblings)',
      unit: 'mb',
      value: round2(totalPublicStats.bytes / (1024 * 1024)),
      budget: { max: 4.5, label: '<= 4.5 MB (< 5 MB target, was 195.9 MB)' },
      meta: {
        files: totalPublicStats.files,
        siblingMb: round2(totalPublicStats.siblingBytes / (1024 * 1024)),
        siblingFiles: totalPublicStats.siblingFiles,
      },
    }),
    makeMetric({
      id: 'bundle.build_ms',
      suite: 'bundle',
      name: 'bun build.mjs wall time',
      unit: 'ms',
      value: round2(warmBuildMs),
      budget: { max: 2500, label: '<= 2500 ms incl. CSS + precompression' },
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
  if (gateRequested()) process.exit(gateExitCode(metrics));
}
