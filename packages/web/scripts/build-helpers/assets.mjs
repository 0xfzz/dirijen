/**
 * Staging, atomic publish, and static shell asset emission.
 */
import { existsSync } from 'node:fs';
import { copyFile, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import {
  HARNESS_ICONS,
  PWA_ICONS,
  PWA_STATIC,
  renderBrandTemplate,
  SHELL_ASSETS,
  STALE,
  VERSIONED_ASSETS,
} from './manifest.mjs';
import { versionShellUrls } from './versioning.mjs';

/**
 * Swap a finished staging directory into the live web root. The live shell
 * is renamed aside first (rollback if the swap itself fails), the staging
 * dir renamed into place, and the old shell deleted — at every instant the
 * web root holds one COMPLETE shell, old or new, never a half-cleaned one.
 */
const FONT_FILES = [
  'inter-latin-400-normal.woff2',
  'inter-latin-500-normal.woff2',
  'inter-latin-600-normal.woff2',
  'inter-latin-700-normal.woff2',
];

export async function publishStaged(staged, live) {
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

export async function clean(publicDir) {
  await mkdir(publicDir, { recursive: true });
  for (const name of STALE) {
    await rm(join(publicDir, name), { recursive: true, force: true });
  }
  for (const asset of SHELL_ASSETS) {
    await rm(join(publicDir, asset.name), { force: true });
  }
  await rm(join(publicDir, 'icons'), { recursive: true, force: true });
  await rm(join(publicDir, 'chunks'), { recursive: true, force: true });
  await rm(join(publicDir, 'assets'), { recursive: true, force: true });
  await rm(join(publicDir, 'file-viewer'), { recursive: true, force: true });
  await removeSourceMaps(publicDir);
}

/** Delete every `*.map` under `dir` — production maps must never reach the web root. */
export async function removeSourceMaps(dir) {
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

/** Copy the minified `pdfjs-dist` worker once into `public/chunks/pdf.worker.mjs`. */
export async function stagePdfWorker(publicDir, includeWorker = true) {
  if (!includeWorker) return;
  const require = createRequire(import.meta.url);
  let workerPath;
  try {
    workerPath = require.resolve('pdfjs-dist/build/pdf.worker.min.mjs');
  } catch {
    return;
  }
  await mkdir(join(publicDir, 'chunks'), { recursive: true });
  await copyFile(workerPath, join(publicDir, 'chunks', 'pdf.worker.mjs'));
}

/**
 * Copy the installable shell's manifest and icons into `public/`.
 *
 * Icons land here before `shellVersion()` hashes them, so staging is a separate
 * step from writing the service worker.
 */
export async function stagePwaIcons({ srcDir, pwaDir, publicDir }) {
  await mkdir(join(publicDir, 'icons'), { recursive: true });

  for (const name of PWA_STATIC) {
    const template = await readFile(join(pwaDir, name), 'utf8');
    await writeFile(join(publicDir, name), renderBrandTemplate(template));
  }
  for (const name of PWA_ICONS) {
    await copyFile(join(pwaDir, 'icons', name), join(publicDir, 'icons', name));
  }
  await mkdir(join(publicDir, 'icons', 'harness'), { recursive: true });
  for (const name of HARNESS_ICONS) {
    await copyFile(join(srcDir, 'assets', 'harness', name), join(publicDir, 'icons', 'harness', name));
  }
  // Self-hosted Inter (SIL OFL, see assets/fonts/INTER-OFL-LICENSE.txt) served at /fonts/*.
  await mkdir(join(publicDir, 'fonts'), { recursive: true });
  for (const name of FONT_FILES) {
    await copyFile(join(srcDir, 'assets', 'fonts', name), join(publicDir, 'fonts', name));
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
export async function emitPwa({ pwaDir, publicDir, version, precache }) {
  const template = await readFile(join(pwaDir, 'sw.js'), 'utf8');
  if (!template.includes('__DIRIJEN_BUILD_VERSION__')) {
    throw new Error('pwa/sw.js is missing the __DIRIJEN_BUILD_VERSION__ placeholder');
  }
  if (!template.includes('__DIRIJEN_PRECACHE__')) {
    throw new Error('pwa/sw.js is missing the __DIRIJEN_PRECACHE__ placeholder');
  }
  const worker = template
    .replaceAll('__DIRIJEN_BUILD_VERSION__', version)
    .replaceAll('__DIRIJEN_PRECACHE__', JSON.stringify(precache, null, 2));
  await writeFile(join(publicDir, 'sw.js'), worker);
}

/**
 * Static JS chunks imported eagerly by `app.js` (relative `./chunks/...`
 * import statements emitted by Bun's splitter; dynamic `import(...)` lazy
 * chunks are excluded because they must NOT be preloaded at boot).
 */
async function eagerStaticChunkUrls(publicDir) {
  let appSource;
  try {
    appSource = await readFile(join(publicDir, 'app.js'), 'utf8');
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
export async function emitIndex({ rootDir, publicDir, versions }) {
  const template = renderBrandTemplate(await readFile(join(rootDir, 'index.html'), 'utf8'));
  const { html, seen } = versionShellUrls(template, versions);
  const missing = VERSIONED_ASSETS.filter((asset) => !seen.has(asset.name)).map((asset) => asset.name);
  if (missing.length > 0)
    throw new Error(`index.html does not reference shell assets: ${missing.join(', ')}`);
  const chunkUrls = await eagerStaticChunkUrls(publicDir);
  const preloadTags = chunkUrls.map((url) => `  <link rel="modulepreload" href="${url}" />\n`).join('');
  const withPreloads = preloadTags === '' ? html : html.replace('</head>', `${preloadTags}</head>`);
  await writeFile(join(publicDir, 'index.html'), withPreloads);
}
