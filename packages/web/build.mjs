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
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, watch } from 'node:fs';
import { copyFile, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createDefaultBundler } from '@dirijen/web-sdk/dev';

const ROOT = dirname(fileURLToPath(import.meta.url));
const SRC = join(ROOT, 'src', 'client');
const PWA = join(SRC, 'pwa');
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

/** Assets the previous (vanilla) UI owned. They must not survive into the shell. */
const STALE = ['ui', 'styles.css'];

/** PWA shell assets emitted next to the bundle. `sw.js` is generated, not copied. */
const PWA_STATIC = ['manifest.webmanifest'];
const PWA_ICONS = ['icon.svg', 'icon-180.png', 'icon-192.png', 'icon-512.png'];
/**
 * Harness glyphs shipped by the SHELL.
 *
 * Only the neutral fallback lives here: every real brand mark belongs to the
 * adapter package that owns that harness (`packages/adapter-{id}/assets/icon-*.svg`)
 * and is served by the harness manager at `/api/adapters/:id/assets/*`. Shipping
 * vendor marks from the shell is what made `@dirijen/web` hardcoded to five
 * harnesses.
 */
const HARNESS_ICONS = ['agent-dark.svg', 'agent-light.svg'];

/**
 * Icon assets live at unhashed URLs (`/icons/*`), so they cannot carry a `?v=`
 * cache key. Hashing their bytes into the shell version is what makes an
 * icon-only edit rotate `CACHE_NAME` and evict the previous worker cache.
 */
export const ICON_ASSETS = [
  ...PWA_ICONS.map((name) => `icons/${name}`),
  ...HARNESS_ICONS.map((name) => `icons/harness/${name}`),
];

/**
 * The emitted web root — the single source of truth. Cleaning, cache-key
 * hashing, HTML versioning and both precache lists all derive from this list,
 * so adding a shell file is one edit here.
 *
 * `versioned` files are referenced from `index.html` as `/<name>?v=<hash>`.
 * `hashed` files make up the build cache key; generated/static files are not
 * hashed because they are emitted only after that key is computed.
 */
export const SHELL_ASSETS = [
  { name: 'app.js', versioned: true, hashed: true },
  { name: 'app.js.map', versioned: false, hashed: false },
  { name: 'globals.css', versioned: true, hashed: true },
  { name: 'index.html', versioned: false, hashed: true },
  { name: 'theme-init.js', versioned: true, hashed: true },
  { name: 'sw.js', versioned: false, hashed: false },
  ...PWA_STATIC.map((name) => ({ name, versioned: false, hashed: false })),
];

const VERSIONED_ASSETS = SHELL_ASSETS.filter((asset) => asset.versioned);
const HASHED_ASSETS = SHELL_ASSETS.filter((asset) => asset.hashed);
const VERSIONED_NAMES = new Set(VERSIONED_ASSETS.map((asset) => asset.name));

/**
 * `@/foo` → `src/client/foo`.
 *
 * The vendored primitives import `@/lib/utils` and `@/components/ui/button`
 * exactly as shadcn writes them, and `tsconfig.json` maps the same alias. A
 * resolver plugin keeps the two in step without a bundler-specific config file.
 */
const aliasAt = {
  name: 'alias-at',
  setup(builder) {
    builder.onResolve({ filter: /^@\// }, (args) => {
      const base = join(SRC, args.path.slice(2));
      // Bundlers keep `@/lib/utils` extensionless; probe candidates explicitly.
      const candidates = [
        base,
        `${base}.tsx`,
        `${base}.ts`,
        `${base}.jsx`,
        `${base}.js`,
        join(base, 'index.tsx'),
        join(base, 'index.ts'),
      ];
      const found = candidates.find((candidate) => existsSync(candidate));
      return { path: found ?? base };
    });
  },
};

/** Fail the build rather than ship a bundle nobody noticed was enormous. */
const BUDGET = { warn: 700 * 1024, fail: 1400 * 1024 };

async function sizeOf(path) {
  try {
    return (await stat(path)).size;
  } catch {
    return 0;
  }
}

const kb = (bytes) => `${(bytes / 1024).toFixed(1)} KB`;

/** Tailwind v4 compiles from CSS alone; resolve its CLI from this package, not npm hoisting. */
function tailwindCli() {
  const require = createRequire(import.meta.url);
  try {
    const manifest = require.resolve('@tailwindcss/cli/package.json');
    const bin = JSON.parse(readFileSync(manifest, 'utf8')).bin;
    return join(dirname(manifest), typeof bin === 'string' ? bin : bin.tailwindcss);
  } catch {
    return join(ROOT, '..', '..', 'node_modules', '.bin', 'tailwindcss');
  }
}

/** Tailwind v4 compiles from CSS alone; the CLI is the whole pipeline. */
function buildCss() {
  execFileSync(
    tailwindCli(),
    ['-i', join(SRC, 'styles', 'globals.css'), '-o', join(PUBLIC, 'globals.css'), '--minify'],
    { stdio: 'inherit', cwd: ROOT },
  );
}

/**
 * Swap a finished staging directory into the live web root. The live shell
 * is renamed aside first (rollback if the swap itself fails), the staging
 * dir renamed into place, and the old shell deleted — at every instant the
 * web root holds one COMPLETE shell, old or new, never a half-cleaned one.
 */
async function publishStaged(staged, live) {
  const backup = `${live}.old-${process.pid}`;
  await rm(backup, { recursive: true, force: true });
  let movedAside = false;
  try {
    if (existsSync(live)) {
      await rename(live, backup);
      movedAside = true;
    }
    await rename(staged, live);
  } catch (error) {
    if (movedAside && !existsSync(live)) await rename(backup, live).catch(() => undefined);
    throw error;
  }
  if (movedAside) await rm(backup, { recursive: true, force: true });
}

async function clean() {
  await mkdir(PUBLIC, { recursive: true });
  for (const name of STALE) {
    await rm(join(PUBLIC, name), { recursive: true, force: true });
  }
  for (const asset of SHELL_ASSETS) {
    await rm(join(PUBLIC, asset.name), { force: true });
  }
  await rm(join(PUBLIC, 'icons'), { recursive: true, force: true });
  await rm(join(PUBLIC, 'chunks'), { recursive: true, force: true });
  await rm(join(PUBLIC, 'assets'), { recursive: true, force: true });
}

/** Stage self-hosted @file-viewer worker/WASM/font runtime assets into `public/file-viewer/`. */
async function stageFileViewerAssets() {
  if (process.argv.includes('--entry')) return;
  const require = createRequire(import.meta.url);
  let copyVersion = '';
  try {
    const manifest = JSON.parse(readFileSync(require.resolve('file-viewer-copy-assets/package.json'), 'utf8'));
    copyVersion = typeof manifest.version === 'string' ? manifest.version : '';
  } catch {
    return;
  }
  const targetDir = join(PUBLIC, 'file-viewer');
  const receiptPath = join(targetDir, 'file-viewer-copy-assets.receipt.json');
  if (copyVersion && existsSync(receiptPath)) {
    try {
      const receipt = JSON.parse(readFileSync(receiptPath, 'utf8'));
      if (receipt?.packageVersion === copyVersion && existsSync(join(targetDir, 'flyfish-viewer-assets.json'))) {
        return;
      }
    } catch {
      // Re-copy if receipt cannot be parsed.
    }
  }
  const { copyFileViewerAssets } = await import('file-viewer-copy-assets');
  await copyFileViewerAssets({ targetDir });
}

/**
 * Copy the installable shell's manifest and icons into `public/`.
 *
 * Icons land here before `shellVersion()` hashes them, so staging is a separate
 * step from writing the service worker.
 */
async function stagePwaIcons() {
  await mkdir(join(PUBLIC, 'icons'), { recursive: true });

  for (const name of PWA_STATIC) {
    await copyFile(join(PWA, name), join(PUBLIC, name));
  }
  for (const name of PWA_ICONS) {
    await copyFile(join(PWA, 'icons', name), join(PUBLIC, 'icons', name));
  }
  await mkdir(join(PUBLIC, 'icons', 'harness'), { recursive: true });
  for (const name of HARNESS_ICONS) {
    await copyFile(join(SRC, 'assets', 'harness', name), join(PUBLIC, 'icons', 'harness', name));
  }
}

/**
 * Write the service worker whose cache name is the content hash of the built
 * shell (icons included).
 *
 * Hashing the emitted shell is what makes "next build invalidates the PWA
 * cache" true: changed bytes => changed `CACHE_NAME` => the worker's activation
 * deletes every previous `dirijen-shell-*` cache instead of serving it forever.
 */
async function emitPwa(version, precache) {
  const template = await readFile(join(PWA, 'sw.js'), 'utf8');
  if (!template.includes('__DIRIJEN_BUILD_VERSION__')) {
    throw new Error('pwa/sw.js is missing the __DIRIJEN_BUILD_VERSION__ placeholder');
  }
  if (!template.includes('__DIRIJEN_PRECACHE__')) {
    throw new Error('pwa/sw.js is missing the __DIRIJEN_PRECACHE__ placeholder');
  }
  const worker = template
    .replaceAll('__DIRIJEN_BUILD_VERSION__', version)
    .replaceAll('__DIRIJEN_PRECACHE__', JSON.stringify(precache, null, 2));
  await writeFile(join(PUBLIC, 'sw.js'), worker);
}

async function sha256Hex(data) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
  let out = '';
  for (const byte of digest) out += byte.toString(16).padStart(2, '0');
  return out;
}

/** Content hash of an emitted asset, used as its `?v=` cache key. */
export async function assetVersion(name, publicDir = PUBLIC) {
  const data = await readFile(join(publicDir, name));
  return (await sha256Hex(data)).slice(0, 12);
}

/** Cache keys for every asset referenced by `index.html`. */
export async function shellVersions(publicDir = PUBLIC) {
  const versions = {};
  for (const asset of VERSIONED_ASSETS) versions[asset.name] = await assetVersion(asset.name, publicDir);
  return versions;
}

/** One build cache key over the hashed shell files and the emitted PWA/harness icons. */
export async function shellVersion(publicDir = PUBLIC) {
  const names = [...HASHED_ASSETS.map((asset) => asset.name), ...ICON_ASSETS];
  const chunks = await Promise.all(names.map((name) => readFile(join(publicDir, name))));
  const totalBytes = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return (await sha256Hex(combined)).slice(0, 16);
}

const HTML_ASSET_URL = /\b(src|href)\s*=\s*(["'])\/([^"'?#]+)([^"']*)\2/gi;

/**
 * Add `?v=<hash>` to each versioned asset URL regardless of attribute order or
 * quote style. `seen` lets the caller fail when an asset went unreferenced.
 */
export function versionShellUrls(html, versions) {
  const seen = new Set();
  const rewritten = html.replace(HTML_ASSET_URL, (match, attribute, quote, name, suffix) => {
    if (!VERSIONED_NAMES.has(name)) return match;
    const version = versions[name];
    if (version === undefined) throw new Error(`No build version for shell asset ${name}`);
    const fragment = /#.*$/.exec(suffix)?.[0] ?? '';
    seen.add(name);
    return `${attribute}=${quote}/${name}?v=${version}${fragment}${quote}`;
  });
  return { html: rewritten, seen };
}

/** Fail the build unless the emitted HTML pins every asset the worker precaches. */
export function assertShellVersioning(html, precache) {
  const urls = [...html.matchAll(/\b(?:src|href)\s*=\s*(["'])\/([^"']+)\1/gi)].map(
    (match) => `/${match[2]}`,
  );
  for (const name of VERSIONED_NAMES) {
    const referenced = urls.filter((url) => url === `/${name}` || url.startsWith(`/${name}?`));
    if (referenced.length === 0) throw new Error(`index.html does not reference ${name}`);
    for (const url of referenced) {
      if (!/\?v=[0-9a-f]{12}/.test(url)) throw new Error(`${url} is not build-versioned`);
      if (!precache.includes(url)) throw new Error(`${url} is not in the service-worker precache`);
    }
  }
}

/** Rewrite the HTML template so every bundle URL carries its build version. */
async function emitIndex(versions) {
  const { html, seen } = versionShellUrls(await readFile(join(ROOT, 'index.html'), 'utf8'), versions);
  const missing = VERSIONED_ASSETS.filter((asset) => !seen.has(asset.name)).map((asset) => asset.name);
  if (missing.length > 0) throw new Error(`index.html does not reference shell assets: ${missing.join(', ')}`);
  await writeFile(join(PUBLIC, 'index.html'), html);
}

function precacheUrls(versionOf) {
  return [
    '/',
    '/index.html',
    ...VERSIONED_ASSETS.map((asset) => versionOf(asset.name)),
    ...PWA_STATIC.map((name) => `/${name}`),
    ...PWA_ICONS.map((name) => `/icons/${name}`),
    ...HARNESS_ICONS.map((name) => `/icons/harness/${name}`),
  ];
}

/** URLs the service worker precaches: the shell plus the versioned bundles. */
export function shellPrecache(versions) {
  return precacheUrls((name) => {
    const version = versions[name];
    if (version === undefined) throw new Error(`No build version for shell asset ${name}`);
    return `/${name}?v=${version}`;
  });
}

/** The watch shell has no stable build version, so it precaches bare URLs. */
export function devPrecache() {
  return precacheUrls((name) => `/${name}`);
}

async function main() {
  const LIVE_PUBLIC = PUBLIC;
  if (!WATCH) {
    STAGED_PUBLIC = `${LIVE_PUBLIC}.staging-${process.pid}`;
    await rm(STAGED_PUBLIC, { recursive: true, force: true });
    PUBLIC = STAGED_PUBLIC;
  }
  await clean();

  const started = Date.now();
  const bundler = await createDefaultBundler();
  if (WATCH) {
    const buildDevOnce = async () => {
      await bundler.build({
        entry: ENTRY,
        outfile: join(PUBLIC, 'app.js'),
        target: 'browser',
        minify: false,
        sourcemap: 'inline',
        splitting: true,
        plugins: [aliasAt],
        define: { 'process.env.NODE_ENV': JSON.stringify('development') },
      });
      buildCss();
      await stageFileViewerAssets();
      await copyFile(join(SRC, 'theme', 'prepaint.js'), join(PUBLIC, 'theme-init.js'));
      await copyFile(join(ROOT, 'index.html'), join(PUBLIC, 'index.html'));
      // Registration is disabled in development, but keeping `public/` complete
      // means a production build and `--watch` serve the same shape of shell.
      await stagePwaIcons();
      await emitPwa('dev', devPrecache());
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
          process.stdout.write('  rebuilt src/client\n');
        } catch (error) {
          process.stderr.write(`  rebuild failed: ${error instanceof Error ? error.message : String(error)}\n`);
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
      watch(join(ROOT, 'index.html'), scheduleRebuild),
    ];
    process.on('SIGINT', () => {
      for (const w of watchers) w.close();
      process.exit(0);
    });
    process.stdout.write('\n  watching src/client — Ctrl-C to stop\n\n');
    return;
  }

  await bundler.build({
    entry: ENTRY,
    outfile: join(PUBLIC, 'app.js'),
    target: 'browser',
    minify: true,
    sourcemap: true,
    splitting: true,
    plugins: [aliasAt],
    define: { 'process.env.NODE_ENV': JSON.stringify('production') },
  });
  buildCss();
  await stageFileViewerAssets();

  // The HTML entry and pre-paint theme helper are served statically (strict CSP: no inline scripts).
  await copyFile(join(SRC, 'theme', 'prepaint.js'), join(PUBLIC, 'theme-init.js'));

  // Stage manifest + icons before hashing: `shellVersion()` folds the icon bytes
  // in so an icon-only edit still rotates the service-worker cache name.
  await stagePwaIcons();

  // Version every bundle URL. A new build therefore points the browser (and the
  // service worker precache) at new URLs instead of a cached older bundle.
  const versions = await shellVersions();
  await emitIndex(versions);
  const precache = shellPrecache(versions);
  await emitPwa(await shellVersion(), precache);

  const bundle = await sizeOf(join(PUBLIC, 'app.js'));
  const css = await sizeOf(join(PUBLIC, 'globals.css'));
  const worker = await sizeOf(join(PUBLIC, 'sw.js'));

  // Over the hard budget the build FAILS without publishing: the live shell
  // keeps serving the previous complete build instead of being half-swapped.
  if (bundle > BUDGET.fail) {
    await rm(PUBLIC, { recursive: true, force: true });
    STAGED_PUBLIC = null;
    process.stderr.write(`\n  app.js exceeds the hard budget (${kb(BUDGET.fail)})\n\n`);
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
    `  public/globals.css  ${kb(css)}`,
    `  public/index.html   ${kb(html.length)}`,
    `  public/sw.js        ${kb(worker)}`,
  ];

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
    if (STAGED_PUBLIC !== null) await rm(STAGED_PUBLIC, { recursive: true, force: true }).catch(() => undefined);
    process.stderr.write(`\n  build failed: ${error instanceof Error ? error.message : String(error)}\n\n`);
    process.exit(1);
  });
}
