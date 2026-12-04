#!/usr/bin/env node
/**
 * The build — the one place in this repo where a build step exists.
 *
 * PLAN §4.2 fixes the toolchain deliberately: **esbuild + the Tailwind v4 CLI**,
 * driven entirely from CSS. No Vite, no PostCSS, no `tailwind.config.js`. The
 * reference UI this package must stay visually consistent with builds the same
 * way, so we add no dependency it does not already use.
 *
 * Inputs → outputs:
 *
 *   src/client/main.tsx                 → public/app.js      (esbuild, ESM, minified)
 *   src/client/styles/globals.css       → public/globals.css (Tailwind CLI)
 *   index.html                          → public/index.html  (copied)
 *
 * `public/` is the server's web root, so what is emitted here is exactly what a
 * browser can fetch — nothing else is reachable (§8).
 *
 *   node build.mjs            # production build
 *   node build.mjs --watch    # rebuild on change (dev)
 */
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, readFile, rm, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const ROOT = dirname(fileURLToPath(import.meta.url));
const SRC = join(ROOT, 'src', 'client');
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
const PUBLIC = arg('out', join(ROOT, 'public'));

/** Assets the previous (vanilla) UI owned. They must not survive into the shell. */
const STALE = ['ui', 'styles.css'];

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
      // shadcn writes `@/lib/utils` with no extension; esbuild's onResolve takes a
      // returned path literally, so probe the candidates ourselves.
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

/** Tailwind v4 compiles from CSS alone; the CLI is the whole pipeline. */
function buildCss() {
  const cli = join(ROOT, '..', '..', 'node_modules', '.bin', 'tailwindcss');
  execFileSync(
    cli,
    ['-i', join(SRC, 'styles', 'globals.css'), '-o', join(PUBLIC, 'globals.css'), '--minify'],
    { stdio: 'inherit', cwd: ROOT },
  );
}

async function clean() {
  await mkdir(PUBLIC, { recursive: true });
  for (const name of STALE) {
    await rm(join(PUBLIC, name), { recursive: true, force: true });
  }
  for (const name of ['app.js', 'app.js.map', 'globals.css', 'index.html', 'theme-init.js']) {
    await rm(join(PUBLIC, name), { force: true });
  }
}

async function main() {
  await clean();

  /** @type {import('esbuild').BuildOptions} */
  const js = {
    entryPoints: { app: ENTRY },
    outdir: PUBLIC,
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: ['es2022'],
    // React 19's automatic runtime: no `import React` in every file.
    jsx: 'automatic',
    minify: !WATCH,
    sourcemap: WATCH ? 'inline' : true,
    splitting: false,
    plugins: [aliasAt],
    logLevel: 'info',
    define: { 'process.env.NODE_ENV': JSON.stringify(WATCH ? 'development' : 'production') },
  };

  if (WATCH) {
    const context = await esbuild.context(js);
    await context.watch();
    buildCss();
    process.stdout.write('\n  watching src/client — Ctrl-C to stop\n\n');
    return;
  }

  const started = Date.now();
  await esbuild.build(js);
  buildCss();

  // The HTML entry and pre-paint theme helper are served statically (strict CSP: no inline scripts).
  await copyFile(join(SRC, 'theme', 'prepaint.js'), join(PUBLIC, 'theme-init.js'));
  await copyFile(join(ROOT, 'index.html'), join(PUBLIC, 'index.html'));

  const bundle = await sizeOf(join(PUBLIC, 'app.js'));
  const css = await sizeOf(join(PUBLIC, 'globals.css'));

  // A built shell must actually contain a mount point, or every page is blank.
  const html = await readFile(join(PUBLIC, 'index.html'), 'utf8');
  if (!html.includes('id="root"')) throw new Error('index.html has no #root mount node');
  if (!html.includes('/app.js')) throw new Error('index.html does not load /app.js');

  const lines = [
    '',
    `  built in ${Date.now() - started} ms`,
    `  public/app.js       ${kb(bundle)}`,
    `  public/globals.css  ${kb(css)}`,
    `  public/index.html   ${kb(html.length)}`,
  ];

  if (bundle > BUDGET.fail) {
    process.stderr.write(`${lines.join('\n')}\n\n  app.js exceeds the hard budget (${kb(BUDGET.fail)})\n\n`);
    process.exit(1);
  }
  if (bundle > BUDGET.warn) {
    lines.push(`  warning: app.js is over the soft budget (${kb(BUDGET.warn)})`);
  }
  lines.push('');
  process.stdout.write(`${lines.join('\n')}\n`);
}

main().catch((error) => {
  process.stderr.write(`\n  build failed: ${error instanceof Error ? error.message : String(error)}\n\n`);
  process.exit(1);
});