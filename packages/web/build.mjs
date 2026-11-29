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
import { copyFile, mkdir, readFile, rm, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const ROOT = dirname(fileURLToPath(import.meta.url));
const SRC = join(ROOT, 'src', 'client');
const PUBLIC = join(ROOT, 'public');
const WATCH = process.argv.includes('--watch');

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
    builder.onResolve({ filter: /^@\// }, (args) => ({
      path: join(SRC, args.path.slice(2)),
      // Let esbuild try the usual extensions for an extensionless import.
      namespace: 'file',
    }));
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
  for (const name of ['app.js', 'app.js.map', 'globals.css', 'index.html']) {
    await rm(join(PUBLIC, name), { force: true });
  }
}

async function main() {
  await clean();

  /** @type {import('esbuild').BuildOptions} */
  const js = {
    entryPoints: { app: join(SRC, 'main.tsx') },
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

  // The HTML entry is a source file; the server only ever sees the copy.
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