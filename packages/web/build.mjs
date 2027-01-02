#!/usr/bin/env bun
/**
 * The build — the one place in this repo where a build step exists.
 *
 * PLAN §4.2 fixes the toolchain deliberately: **Bun.build + the Tailwind v4 CLI**,
 * driven entirely from CSS. No Vite, no PostCSS, no `tailwind.config.js`. The
 * reference UI this package must stay visually consistent with builds the same
 * way, so we add no dependency it does not already use.
 *
 * Inputs → outputs:
 *
 *   src/client/main.tsx                 → public/app.js      (Bun.build, ESM, minified)
 *   src/client/styles/globals.css       → public/globals.css (Tailwind CLI)
 *   index.html                          → public/index.html  (copied)
 *
 * `public/` is the server's web root, so what is emitted here is exactly what a
 * browser can fetch — nothing else is reachable (§8).
 *
 *   bun build.mjs             # production build
 *   bun build.mjs --watch     # rebuild on change (dev)
 *
 * Implementation lives in `scripts/build-helpers/` (manifest, versioning, staging/assets,
 * optimization, bundler configuration); this entry owns CLI flags, staging
 * orchestration, budgets, and watch mode.
 */
import { watch } from 'node:fs';
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createDefaultBundler } from '@dirijen/web-sdk/dev';
import {
  clean,
  emitIndex,
  emitPwa,
  publishStaged,
  removeSourceMaps,
  stagePdfWorker,
  stagePwaIcons,
} from './scripts/build-helpers/assets.mjs';
import {
  BOOT_JS_MAX_BYTES,
  BUDGET,
  buildCss,
  collectAllowedWeightsByIcon,
  createAliasPlugin,
  createPhosphorWeightsPlugin,
  devBundleRequest,
  kb,
  PUBLIC_TOTAL_MAX_BYTES,
  productionBundleRequest,
  sizeOf,
  staticImportClosure,
} from './scripts/build-helpers/bundler.mjs';
import { renderBrandTemplate } from './scripts/build-helpers/manifest.mjs';
import { createOpenUiPlugin } from './scripts/build-helpers/openui.mjs';
import {
  measurePublicRawBytes,
  minifyScripts,
  precompressAssets,
} from './scripts/build-helpers/optimize.mjs';
import {
  assertShellVersioning,
  devPrecache,
  shellPrecache,
  shellVersion,
  shellVersions,
} from './scripts/build-helpers/versioning.mjs';

export { ICON_ASSETS, renderBrandTemplate, SHELL_ASSETS } from './scripts/build-helpers/manifest.mjs';
export {
  assertShellVersioning,
  assetVersion,
  devPrecache,
  shellPrecache,
  shellVersion,
  shellVersions,
  versionShellUrls,
} from './scripts/build-helpers/versioning.mjs';
export { measurePublicRawBytes, precompressAssets };

const ROOT = dirname(fileURLToPath(import.meta.url));
const SRC = join(ROOT, 'src', 'client');
const PWA = join(SRC, 'pwa');
/** Workspace sources bundled into the client; `--watch` rebuilds when one changes. */
const WATCHED_PACKAGES = ['web-sdk', 'protocol', 'platform'];
const WATCH = process.argv.includes('--watch');

/**
 * `--entry <path>` / `--out <dir>` let the pipeline be exercised against a
 * throwaway entry (a smoke test for the bundler itself) without touching the
 * real app or the served `public/` directory.
 */
function arg(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  const value = index >= 0 ? process.argv[index + 1] : undefined;
  return value === undefined ? fallback : value;
}

const ENTRY = arg('entry', join(SRC, 'main.tsx'));
/**
 * The live web root. It becomes the staging directory during a production
 * build (see `publishStaged`): `public/` is NEVER cleaned or written in
 * place, because a running server serves it throughout the build — deleting
 * `app.js`/`index.html` first (the old `clean()` behaviour) opened a window
 * where a reload got a 404/HTML instead of the bundle and the page died
 * unstyled. Production builds emit into a sibling staging dir and swap it
 * in wholesale; the previous shell stays servable until the swap lands.
 */
let PUBLIC = arg('out', join(ROOT, 'public'));
/** Staging sibling while a production build runs; `null` in `--watch` (in-place dev builds). */
let STAGED_PUBLIC = null;

/**
 * Only the bare production invocation may write repo-level build artifacts
 * (`.artifact/benchmarks/metafile-latest.json`): `--entry`/`--out` smoke
 * builds (as the tests spawn) and `--watch` must never clobber the artifact
 * the benchmark gate reads with a throwaway temp metafile.
 */
const isProductionBuild = !WATCH && !process.argv.includes('--entry') && !process.argv.includes('--out');
const includePdfWorker = !process.argv.includes('--entry');

async function main() {
  const LIVE_PUBLIC = PUBLIC;
  if (!WATCH) {
    STAGED_PUBLIC = `${LIVE_PUBLIC}.staging-${process.pid}`;
    await rm(STAGED_PUBLIC, { recursive: true, force: true });
    PUBLIC = STAGED_PUBLIC;
  }
  await clean(PUBLIC);

  const started = Date.now();
  const bundler = await createDefaultBundler();
  const phosphorWeights = createPhosphorWeightsPlugin(await collectAllowedWeightsByIcon());
  const plugins = [createAliasPlugin(SRC), phosphorWeights, createOpenUiPlugin()];
  if (WATCH) {
    const buildDevOnce = async () => {
      await bundler.build(devBundleRequest({ entry: ENTRY, publicDir: PUBLIC, plugins }));
      buildCss(PUBLIC);
      await stagePdfWorker(PUBLIC, includePdfWorker);
      await copyFile(join(SRC, 'theme', 'prepaint.js'), join(PUBLIC, 'theme-init.js'));
      await writeFile(
        join(PUBLIC, 'index.html'),
        renderBrandTemplate(await readFile(join(ROOT, 'index.html'), 'utf8')),
      );
      // Registration is disabled in development, but keeping `public/` complete
      // means a production build and `--watch` serve the same shape of shell.
      await stagePwaIcons({ srcDir: SRC, pwaDir: PWA, publicDir: PUBLIC });
      await emitPwa({ pwaDir: PWA, publicDir: PUBLIC, version: 'dev', precache: devPrecache() });
    };

    await buildDevOnce();
    let timer;
    let building = false;
    let rerun = false;
    const scheduleRebuild = () => {
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(async () => {
        timer = undefined;
        if (building) {
          rerun = true;
          return;
        }
        building = true;
        try {
          await buildDevOnce();
          process.stdout.write('  rebuilt the client\n');
        } catch (error) {
          process.stderr.write(
            `  rebuild failed: ${error instanceof Error ? error.message : String(error)}\n`,
          );
        } finally {
          building = false;
          if (rerun) {
            rerun = false;
            scheduleRebuild();
          }
        }
      }, 100);
    };

    const watchers = [
      watch(SRC, { recursive: true }, scheduleRebuild),
      ...WATCHED_PACKAGES.map((name) =>
        watch(join(ROOT, '..', name, 'src'), { recursive: true }, scheduleRebuild),
      ),
      watch(join(ROOT, 'index.html'), scheduleRebuild),
    ];
    process.on('SIGINT', () => {
      for (const w of watchers) w.close();
      process.exit(0);
    });
    process.stdout.write('\n  watching the client sources — Ctrl-C to stop\n\n');
    return;
  }

  let metafileSummary = null;
  await bundler.build(
    productionBundleRequest({
      entry: ENTRY,
      publicDir: PUBLIC,
      plugins,
      onMetafile: (summary) => {
        metafileSummary = summary;
      },
    }),
  );
  // Repo-level benchmark artifact: production builds only. A smoke/test
  // build (`--entry`/`--out`) writes its metafile nowhere rather than
  // clobbering `metafile-latest.json` with a throwaway temp entry.
  if (metafileSummary !== null && isProductionBuild) {
    const artifactDir = join(ROOT, '..', '..', '.artifact', 'benchmarks');
    await mkdir(artifactDir, { recursive: true });
    await writeFile(
      join(artifactDir, 'metafile-latest.json'),
      `${JSON.stringify({ generatedAt: new Date().toISOString(), outputs: metafileSummary.outputs }, null, 2)}\n`,
    );
  }
  await minifyScripts(PUBLIC);
  buildCss(PUBLIC);
  await stagePdfWorker(PUBLIC, includePdfWorker);

  // The HTML entry and pre-paint theme helper are served statically (strict CSP: no inline scripts).
  await copyFile(join(SRC, 'theme', 'prepaint.js'), join(PUBLIC, 'theme-init.js'));

  // Stage manifest + icons before hashing: `shellVersion()` folds the icon bytes
  // in so an icon-only edit still rotates the service-worker cache name.
  await stagePwaIcons({ srcDir: SRC, pwaDir: PWA, publicDir: PUBLIC });

  // Version every bundle URL. A new build therefore points the browser (and the
  // service worker precache) at new URLs instead of a cached older bundle.
  const versions = await shellVersions(PUBLIC);
  await emitIndex({ rootDir: ROOT, publicDir: PUBLIC, versions });
  const precache = shellPrecache(versions);
  await emitPwa({ pwaDir: PWA, publicDir: PUBLIC, version: await shellVersion(PUBLIC), precache });
  await removeSourceMaps(PUBLIC);
  const precompressedCount = await precompressAssets(PUBLIC);

  const bundle = await sizeOf(join(PUBLIC, 'app.js'));
  const css = await sizeOf(join(PUBLIC, 'globals.css'));
  const worker = await sizeOf(join(PUBLIC, 'sw.js'));
  const totalRawBytes = await measurePublicRawBytes(PUBLIC);

  // Over the hard budget the build FAILS without publishing: the live shell
  // keeps serving the previous complete build instead of being half-swapped.
  if (bundle > BUDGET.fail) {
    await rm(PUBLIC, { recursive: true, force: true });
    STAGED_PUBLIC = null;
    process.stderr.write(`\n  app.js exceeds the hard budget (${kb(BUDGET.fail)})\n\n`);
    process.exit(1);
  }
  const bootFiles = isProductionBuild ? await staticImportClosure(PUBLIC) : [];
  const bootBytes = (await Promise.all(bootFiles.map(sizeOf))).reduce((sum, size) => sum + size, 0);
  if (bootBytes > BOOT_JS_MAX_BYTES) {
    await rm(PUBLIC, { recursive: true, force: true });
    STAGED_PUBLIC = null;
    process.stderr.write(
      `\n  JavaScript loaded at boot (${kb(bootBytes)}) exceeds the hard budget (${kb(BOOT_JS_MAX_BYTES)})\n\n`,
    );
    process.exit(1);
  }
  if (isProductionBuild && totalRawBytes > PUBLIC_TOTAL_MAX_BYTES) {
    await rm(PUBLIC, { recursive: true, force: true });
    STAGED_PUBLIC = null;
    process.stderr.write(
      `\n  public/ raw footprint (${(totalRawBytes / (1024 * 1024)).toFixed(2)} MB) exceeds hard ${(PUBLIC_TOTAL_MAX_BYTES / (1024 * 1024)).toFixed(2)} MB limit\n\n`,
    );
    process.exit(1);
  }

  // Publish atomically, then point PUBLIC back at the live root for the
  // verification reads below (all inside the freshly swapped shell).
  if (STAGED_PUBLIC !== null) {
    await publishStaged(STAGED_PUBLIC, LIVE_PUBLIC);
    STAGED_PUBLIC = null;
    PUBLIC = LIVE_PUBLIC;
  }

  // A built shell must actually contain a mount point, or every page is blank.
  const html = await readFile(join(PUBLIC, 'index.html'), 'utf8');
  if (!html.includes('id="root"')) throw new Error('index.html has no #root mount node');
  if (!html.includes('/manifest.webmanifest')) throw new Error('index.html does not link the PWA manifest');
  assertShellVersioning(html, precache);

  const workerSource = await readFile(join(PUBLIC, 'sw.js'), 'utf8');
  if (workerSource.includes('__DIRIJEN_BUILD_VERSION__')) {
    throw new Error('public/sw.js still contains the build-version placeholder');
  }

  const lines = [
    '',
    `  built in ${Date.now() - started} ms`,
    `  public/app.js       ${kb(bundle)}`,
    `  boot JavaScript     ${kb(bootBytes)} (app.js and its static imports)`,
    `  public/globals.css  ${kb(css)}`,
    `  public/index.html   ${kb(html.length)}`,
    `  public/sw.js        ${kb(worker)}`,
    `  public/ total (raw) ${(totalRawBytes / (1024 * 1024)).toFixed(2)} MB`,
    `  precompressed       ${precompressedCount} assets (.br/.gz siblings)`,
  ];
  const entryOutput = metafileSummary?.outputs.find((output) => output.path.endsWith('app.js'));
  const topInput = entryOutput?.topInputs[0];
  if (topInput !== undefined) {
    lines.push(`  metafile top input  ${topInput.path} (${kb(topInput.bytesInOutput)} of app.js)`);
  }

  if (bundle > BUDGET.warn) {
    lines.push(`  warning: app.js is over the soft budget (${kb(BUDGET.warn)})`);
  }
  lines.push('');
  process.stdout.write(`${lines.join('\n')}\n`);
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(async (error) => {
    // A failed production build leaves the live shell untouched; just drop
    // the staging dir so reruns do not accumulate half-built siblings.
    if (STAGED_PUBLIC !== null)
      await rm(STAGED_PUBLIC, { recursive: true, force: true }).catch(() => undefined);
    process.stderr.write(`\n  build failed: ${error instanceof Error ? error.message : String(error)}\n\n`);
    process.exit(1);
  });
}
