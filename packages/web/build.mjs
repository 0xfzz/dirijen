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
import { copyFile, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { brotliCompress, constants as zlibConstants, gzip } from 'node:zlib';
import { createDefaultBundler } from '@dirijen/web-sdk/dev';

const brotliCompressAsync = promisify(brotliCompress);
const gzipAsync = promisify(gzip);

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

/**
 * Only the bare production invocation may write repo-level build artifacts
 * (`.artifact/benchmarks/metafile-latest.json`): `--entry`/`--out` smoke
 * builds (as the tests spawn) and `--watch` must never clobber the artifact
 * the benchmark gate reads with a throwaway temp metafile.
 */
const isProductionBuild =
  !WATCH && !process.argv.includes('--entry') && !process.argv.includes('--out');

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
  // No production source maps in the served root: they are build artifacts for
  // local debugging only and previously shipped ~79 MB of `.map` files under
  // `public/` where every remote user could download them.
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

/**
 * Fail the build rather than ship a bundle nobody noticed was enormous.
 * These are regression guards around the current measured shell (app.js
 * ≈124 KB raw with React 19, which sets a hard floor); the bundle bench
 * enforces the same numbers as hard gates.
 */
const BUDGET = { warn: 130 * 1024, fail: 160 * 1024 };
const PUBLIC_TOTAL_MAX_BYTES = 5 * 1024 * 1024;

const PHOSPHOR_WEIGHTS = ['bold', 'duotone', 'fill', 'light', 'regular', 'thin'];

/**
 * Scan client + web-sdk sources for explicit non-regular Phosphor icon weights
 * so `phosphorWeightsPlugin` strips unused SVG paths from `@phosphor-icons/react/dist/defs/*.es.js`
 * (~215 KB raw / ~60 KB Brotli cold-boot savings).
 */
async function collectAllowedWeightsByIcon() {
  const perIcon = new Map();
  const wildcardWeights = new Set(['regular']);
  const scanDirs = [SRC, join(ROOT, '..', 'web-sdk', 'src')];

  async function walk(dir) {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else if (entry.isFile() && /\.(?:ts|tsx)$/.test(entry.name)) {
        const text = await readFile(full, 'utf8');
        if (!text.includes('weight=') && !text.includes('phosphor-icons')) continue;
        const fileWeights = new Set();
        for (const w of PHOSPHOR_WEIGHTS) {
          if (w !== 'regular' && new RegExp(`weight\\s*=[^\\n]*['"]${w}['"]`).test(text)) {
            fileWeights.add(w);
          }
        }
        if (fileWeights.size === 0) continue;
        if (/<Icon\b/.test(text) || full.includes('/attention/')) {
          for (const w of fileWeights) wildcardWeights.add(w);
        }
        const importMatch = text.matchAll(/import\s*\{([^}]+)\}\s*from\s*['"]@phosphor-icons\/react['"]/g);
        for (const m of importMatch) {
          for (const spec of m[1].split(',')) {
            const name = spec.trim().split(/\s+as\s+/)[0]?.trim();
            if (!name) continue;
            const set = perIcon.get(name) ?? new Set(['regular']);
            for (const w of fileWeights) set.add(w);
            perIcon.set(name, set);
          }
        }
      }
    }
  }

  await Promise.all(scanDirs.map((d) => walk(d)));
  return { perIcon, wildcardWeights };
}

function createPhosphorWeightsPlugin(allowed) {
  return {
    name: 'phosphor-weights',
    setup(builder) {
      builder.onLoad({ filter: /@phosphor-icons\/react\/dist\/defs\/[^/]+\.es\.js$/ }, async (args) => {
        const iconName = args.path.split('/').pop()?.replace(/\.es\.js$/, '') ?? '';
        const keep = new Set(allowed.wildcardWeights);
        const iconSpecific = allowed.perIcon.get(iconName);
        if (iconSpecific) {
          for (const w of iconSpecific) keep.add(w);
        }
        let code = await readFile(args.path, 'utf8');
        for (const w of PHOSPHOR_WEIGHTS) {
          if (keep.has(w)) continue;
          const entryRe = new RegExp(`\\n\\s*\\[\\s*"${w}",[\\s\\S]*?\\n\\s*\\],?`, 'g');
          code = code.replace(entryRe, '');
        }
        return { contents: code, loader: 'js' };
      });
      builder.onLoad({ filter: /@phosphor-icons\/react\/dist\/lib\/(?:IconBase|SSRBase)\.es\.js$/ }, async (args) => {
        let code = await readFile(args.path, 'utf8');
        code = code.replace(/(\w+\.get\([^)]+\))/g, '($1 ?? m.get("regular"))');
        return { contents: code, loader: 'js' };
      });
    },
  };
}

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
  await rm(join(PUBLIC, 'file-viewer'), { recursive: true, force: true });
  await removeSourceMaps(PUBLIC);
}

/** Delete every `*.map` under `dir` — production maps must never reach the web root. */
async function removeSourceMaps(dir) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) await removeSourceMaps(full);
    else if (entry.isFile() && entry.name.endsWith('.map')) await rm(full, { force: true });
  }
}

/** Sum raw (non-.br/.gz) asset bytes under `dir` to enforce the < 5 MB public/ budget. */
export async function measurePublicRawBytes(dir = PUBLIC) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  let total = 0;
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      total += await measurePublicRawBytes(full);
    } else if (entry.isFile() && !entry.name.endsWith('.br') && !entry.name.endsWith('.gz')) {
      total += (await stat(full)).size;
    }
  }
  return total;
}

const PRECOMPRESSIBLE = /\.(?:js|mjs|css|html|svg|json|wasm|webmanifest)$/i;
const PRECOMPRESS_SKIP = new Set(['sw.js']);
/**
 * Largest asset read whole into memory for compression. 32 MB covers the
 * biggest staged viewer WASM (the ~27 MB Typst compiler) while bounding the
 * `PRECOMPRESS_CONCURRENCY` in-flight buffers; anything larger still ships
 * identity from `static.ts` rather than being compressed at runtime.
 */
const PRECOMPRESS_MAX_BYTES = 32 * 1024 * 1024;
const PRECOMPRESS_CONCURRENCY = 8;

/** Collect precompressible files under `dir` (with sizes, for scheduling). */
async function collectPrecompressibleAssets(dir, relative, queue) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const rel = relative === '' ? entry.name : `${relative}/${entry.name}`;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      await collectPrecompressibleAssets(full, rel, queue);
    } else if (
      entry.isFile() &&
      PRECOMPRESSIBLE.test(entry.name) &&
      !PRECOMPRESS_SKIP.has(rel) &&
      !entry.name.endsWith('.br') &&
      !entry.name.endsWith('.gz')
    ) {
      const info = await stat(full).catch(() => null);
      if (info !== null && info.size >= 512 && info.size <= PRECOMPRESS_MAX_BYTES) {
        queue.push({ path: full, name: entry.name, size: info.size });
      }
    }
  }
}

/**
 * Precompress the hot shell/chunk assets at build time (`.br` + `.gz`
 * siblings) so the server streams ready-made bytes instead of burning CPU
 * and an 8 MB in-memory cache on runtime `zlib` per worker. The `file-viewer`
 * tree is included: its JS/JSON/SVG text assets and WASM modules
 * (`application/wasm` is compressible, and `static.ts` treats it as such)
 * are exactly the large payloads a remote link must not send identity.
 *
 * Scheduling is a flat worker queue, largest-first: the previous
 * per-directory batching processed sibling directories serially and let a
 * batch's slowest (multi-MB WASM) job idle the other slots, which cost
 * ~15 s on the viewer tree alone. Largest-first starts the long brotli
 * jobs immediately and keeps every worker busy down to the last small SVG.
 */
export async function precompressAssets(dir) {
  const queue = [];
  await collectPrecompressibleAssets(dir, '', queue);
  queue.sort((a, b) => b.size - a.size);
  let files = 0;
  let next = 0;
  const worker = async () => {
    while (next < queue.length) {
      const item = queue[next];
      next += 1;
      if (item === undefined) return;
      const { path, name } = item;
      try {
        const raw = await readFile(path);
        // Brotli quality by payload: CSS/HTML (small, boot-critical) stay 6.
        // JS/text use 4, and WASM uses 3 — brotli at 5 costs ~2.2 s on the
        // 27 MB Typst compiler WASM vs ~0.7 s at 3 (9.9 MB vs 8.8 MB out,
        // still ~63% below identity), and the viewer tree would otherwise
        // push the whole build past the bench wall-time gate.
        const quality = /\.wasm$/i.test(name) ? 3 : /\.(?:css|html)$/i.test(name) ? 6 : 4;
        const [br, gz] = await Promise.all([
          brotliCompressAsync(raw, {
            params: { [zlibConstants.BROTLI_PARAM_QUALITY]: quality },
          }),
          gzipAsync(raw, { level: 6 }),
        ]);
        await writeFile(`${path}.br`, br);
        await writeFile(`${path}.gz`, gz);
        files += 1;
      } catch {
        // Best-effort optimization layer over a freshly staged tree: a file
        // that vanished or failed to compress simply ships without a sibling
        // (`static.ts` falls back to bounded runtime/identity serving).
      }
    }
  };
  const workers = Math.min(PRECOMPRESS_CONCURRENCY, queue.length);
  await Promise.all(Array.from({ length: workers }, () => worker()));
  return files;
}

/** Copy the minified `pdfjs-dist` worker once into `public/chunks/pdf.worker.mjs`. */
async function stagePdfWorker() {
  if (process.argv.includes('--entry')) return;
  const require = createRequire(import.meta.url);
  let workerPath;
  try {
    workerPath = require.resolve('pdfjs-dist/build/pdf.worker.min.mjs');
  } catch {
    return;
  }
  await mkdir(join(PUBLIC, 'chunks'), { recursive: true });
  await copyFile(workerPath, join(PUBLIC, 'chunks', 'pdf.worker.mjs'));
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

/**
 * Static JS chunks imported eagerly by `app.js` (relative `./chunks/...`
 * import statements emitted by Bun's splitter; dynamic `import(...)` lazy
 * chunks are excluded because they must NOT be preloaded at boot).
 */
async function eagerStaticChunkUrls() {
  let appSource;
  try {
    appSource = await readFile(join(PUBLIC, 'app.js'), 'utf8');
  } catch {
    return [];
  }
  const urls = new Set();
  for (const match of appSource.matchAll(/(?:from|import)\s*["']\.\/(chunks\/[^"']+\.js)["']/g)) {
    if (match[1] !== undefined) urls.add(`/${match[1]}`);
  }
  // Chunks are content-hashed filenames (`main-<hash>.js`) so URLs are stable
  // and immutable; preloading lets the browser fetch them in parallel with
  // app.js instead of discovering each chunk only after app.js parses.
  return [...urls].sort();
}

/** Rewrite the HTML template so every bundle URL carries its build version. */
async function emitIndex(versions) {
  const { html, seen } = versionShellUrls(await readFile(join(ROOT, 'index.html'), 'utf8'), versions);
  const missing = VERSIONED_ASSETS.filter((asset) => !seen.has(asset.name)).map((asset) => asset.name);
  if (missing.length > 0) throw new Error(`index.html does not reference shell assets: ${missing.join(', ')}`);
  const chunkUrls = await eagerStaticChunkUrls();
  const preloadTags = chunkUrls
    .map((url) => `  <link rel="modulepreload" href="${url}" />\n`)
    .join('');
  const withPreloads =
    preloadTags === '' ? html : html.replace('</head>', `${preloadTags}</head>`);
  await writeFile(join(PUBLIC, 'index.html'), withPreloads);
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
  const phosphorWeights = createPhosphorWeightsPlugin(await collectAllowedWeightsByIcon());
  if (WATCH) {
    const buildDevOnce = async () => {
      await bundler.build({
        entry: ENTRY,
        outfile: join(PUBLIC, 'app.js'),
        target: 'browser',
        minify: false,
        sourcemap: 'inline',
        splitting: true,
        plugins: [aliasAt, phosphorWeights],
        define: { 'process.env.NODE_ENV': JSON.stringify('development') },
      });
      buildCss();
      await stagePdfWorker();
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

  let metafileSummary = null;
  await bundler.build({
    entry: ENTRY,
    outfile: join(PUBLIC, 'app.js'),
    target: 'browser',
    minify: true,
    sourcemap: false,
    splitting: true,
    plugins: [aliasAt, phosphorWeights],
    define: { 'process.env.NODE_ENV': JSON.stringify('production') },
    metafile: true,
    onMetafile: (summary) => {
      metafileSummary = summary;
    },
  });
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
  buildCss();
  await stagePdfWorker();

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
  if (isProductionBuild && totalRawBytes > PUBLIC_TOTAL_MAX_BYTES) {
    await rm(PUBLIC, { recursive: true, force: true });
    STAGED_PUBLIC = null;
    process.stderr.write(
      `\n  public/ raw footprint (${(totalRawBytes / (1024 * 1024)).toFixed(2)} MB) exceeds hard 5.00 MB limit\n\n`,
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
    if (STAGED_PUBLIC !== null) await rm(STAGED_PUBLIC, { recursive: true, force: true }).catch(() => undefined);
    process.stderr.write(`\n  build failed: ${error instanceof Error ? error.message : String(error)}\n\n`);
    process.exit(1);
  });
}
