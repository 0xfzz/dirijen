/**
 * Build output footprint measurement and precompression.
 */
import { readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { brotliCompress, gzip, constants as zlibConstants } from 'node:zlib';

/**
 * Minify the bundler's output a second time. Bun's minifier leaves about 26 KB
 * (Brotli) in the first-open JavaScript that oxc removes.
 */
export async function minifyScripts(publicDir) {
  // Imported here so a watch build needs no minifier.
  const { minify } = await import('oxc-minify');
  const chunks = await readdir(join(publicDir, 'chunks')).catch(() => []);
  const files = ['app.js', ...chunks.filter((name) => name.endsWith('.js')).map((name) => `chunks/${name}`)];
  await Promise.all(
    files.map(async (name) => {
      const path = join(publicDir, name);
      const result = await minify(name, await readFile(path, 'utf8'), { module: true });
      if (result.errors.length > 0) {
        throw new Error(`cannot minify ${name}: ${result.errors[0]?.message}`);
      }
      await writeFile(path, result.code);
    }),
  );
}

const brotliCompressAsync = promisify(brotliCompress);
const gzipAsync = promisify(gzip);
const DEFAULT_PUBLIC = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'public');

/** Sum raw (non-.br/.gz) asset bytes under `dir` to enforce the public/ budget. */
export async function measurePublicRawBytes(dir = DEFAULT_PUBLIC) {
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
        // Maximum quality for text, which every first open downloads. WASM is
        // large and loads rarely, so it keeps a fast setting.
        const quality = /\.wasm$/i.test(name) ? 3 : 11;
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
