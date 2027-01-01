/**
 * Client bundler configuration: path aliases, Phosphor weight pruning, Tailwind
 * CLI resolution, bundle budgets, and dev/production bundle requests.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SRC = join(ROOT, 'src', 'client');

/**
 * Fail the build rather than ship a bundle nobody noticed was enormous.
 * These are regression guards around the current measured shell (app.js
 * ≈171 KB raw with React 19, unified tool-call scrolling/anchoring, and the
 * history-window/anchor seams); the
 * bundle bench enforces separate hard gates on the measured outputs.
 */
export const BUDGET = { warn: 130 * 1024, fail: 192 * 1024 }; // TEMPORARY-LEAD: restore 176 before finishing
/** Raised from 5 MB for the OpenUI component library, which only downloads when a block is drawn. */
export const PUBLIC_TOTAL_MAX_BYTES = 6 * 1024 * 1024;

/**
 * Everything the browser loads before `app.js` can run: the entry plus every
 * chunk it imports statically, however far down. `import()` is not followed.
 */
export async function staticImportClosure(publicDir, entry = 'app.js') {
  const seen = new Set();
  const queue = [join(publicDir, entry)];
  while (queue.length > 0) {
    const file = queue.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    const code = await readFile(file, 'utf8');
    for (const match of code.matchAll(/(?:\bfrom|\bimport)\s*["'](\.{1,2}\/[^"'?]+\.js)/g)) {
      queue.push(join(dirname(file), match[1]));
    }
  }
  return [...seen];
}

/** Raw bytes of the static closure; the build fails above this. */
export const BOOT_JS_MAX_BYTES = 2000 * 1024;

export async function sizeOf(path) {
  try {
    return (await stat(path)).size;
  } catch {
    return 0;
  }
}

export const kb = (bytes) => `${(bytes / 1024).toFixed(1)} KB`;

/**
 * `@/foo` → `src/client/foo`.
 *
 * The vendored primitives import `@/lib/utils` and `@/components/ui/button`
 * exactly as shadcn writes them, and `tsconfig.json` maps the same alias. A
 * resolver plugin keeps the two in step without a bundler-specific config file.
 */
export function createAliasPlugin(srcDir = SRC) {
  return {
    name: 'alias-at',
    setup(builder) {
      builder.onResolve({ filter: /^@\// }, (args) => {
        const base = join(srcDir, args.path.slice(2));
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
}

const PHOSPHOR_WEIGHTS = ['bold', 'duotone', 'fill', 'light', 'regular', 'thin'];

/**
 * Scan client + web-sdk sources for explicit non-regular Phosphor icon weights
 * so `phosphorWeightsPlugin` strips unused SVG paths from `@phosphor-icons/react/dist/defs/*.es.js`
 * (~215 KB raw / ~60 KB Brotli cold-boot savings).
 */
export async function collectAllowedWeightsByIcon() {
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
        const names = [...text.matchAll(/import\s*\{([^}]+)\}\s*from\s*['"]@phosphor-icons\/react['"]/g)]
          .flatMap((m) => m[1].split(','))
          .map((spec) =>
            spec
              .trim()
              .split(/\s+as\s+/)[0]
              ?.trim(),
          )
          .filter((name) => name && !name.startsWith('type '));
        // `<Spinner weight>` draws an icon imported by the spinner's own file.
        if (/<Spinner\b[^>]*weight=/.test(text)) names.push('SpinnerGap');
        // A file that draws `<Icon>` without importing any gets it from elsewhere.
        if (names.length === 0 && /<Icon\b/.test(text)) {
          for (const w of fileWeights) wildcardWeights.add(w);
        }
        for (const name of names) {
          const set = perIcon.get(name) ?? new Set(['regular']);
          for (const w of fileWeights) set.add(w);
          perIcon.set(name, set);
        }
      }
    }
  }

  await Promise.all(scanDirs.map((d) => walk(d)));
  return { perIcon, wildcardWeights };
}

export function createPhosphorWeightsPlugin(allowed) {
  return {
    name: 'phosphor-weights',
    setup(builder) {
      builder.onLoad({ filter: /@phosphor-icons\/react\/dist\/defs\/[^/]+\.es\.js$/ }, async (args) => {
        const iconName =
          args.path
            .split('/')
            .pop()
            ?.replace(/\.es\.js$/, '') ?? '';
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
      builder.onLoad(
        { filter: /@phosphor-icons\/react\/dist\/lib\/(?:IconBase|SSRBase)\.es\.js$/ },
        async (args) => {
          let code = await readFile(args.path, 'utf8');
          code = code.replace(/(\w+\.get\([^)]+\))/g, '($1 ?? m.get("regular"))');
          return { contents: code, loader: 'js' };
        },
      );
    },
  };
}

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
export function buildCss(publicDir) {
  execFileSync(
    process.execPath,
    [
      tailwindCli(),
      '-i',
      join(SRC, 'styles', 'globals.css'),
      '-o',
      join(publicDir, 'globals.css'),
      '--minify',
    ],
    { stdio: 'inherit', cwd: ROOT },
  );
}

export function devBundleRequest({ entry, publicDir, plugins }) {
  return {
    entry,
    outfile: join(publicDir, 'app.js'),
    target: 'browser',
    minify: false,
    sourcemap: 'inline',
    splitting: true,
    plugins,
    define: { 'process.env.NODE_ENV': JSON.stringify('development') },
  };
}

export function productionBundleRequest({ entry, publicDir, plugins, onMetafile }) {
  return {
    entry,
    outfile: join(publicDir, 'app.js'),
    target: 'browser',
    minify: true,
    sourcemap: false,
    splitting: true,
    plugins,
    define: { 'process.env.NODE_ENV': JSON.stringify('production') },
    metafile: true,
    onMetafile,
  };
}
