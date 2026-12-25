/**
 * Platform/import-boundary guard.
 *
 * Enforces the host/tooling/browser boundaries:
 *   - all `node:*` / Node builtin / Bun builtin imports stay in explicit
 *     platform (`packages/platform`) or dev-tooling (`packages/web-sdk/src/dev`)
 *     boundaries;
 *   - direct `Bun.*` API use stays in platform/dev and the documented Bun HTTP
 *     boundary (`packages/web/src/server/http-server.ts`);
 *   - direct `globalThis` stays in platform/dev/client/UI/HTTP boundaries;
 *   - browser DOM globals stay in UI/client paths (`web/src/client`,
 *     `web-sdk/src/client|ui`, `plugin-annotation`, plugin UI files);
 *   - raw `fetch(...)` stays in dev/client/UI boundaries;
 *   - ambient `Date.now` / `Math.random` / `new Date` stay out of domain
 *     layers (runtime, coordination, acp, exec, harness-kit, protocol,
 *     adapters, web server, web-sdk shared/contracts/plugins/server).
 *
 * Legacy violations are recorded in `scripts/platform-boundary-baseline.json`
 * as rule → file → detail → max count. The check fails on any new file, rule,
 * detail, or count above the baseline, while removals/reductions are tolerated
 * so concurrent cleanup can ratchet the tree down without editing the guard.
 *
 * Usage:
 *   bun scripts/check-platform-boundary.ts
 *   bun scripts/check-platform-boundary.ts --self-test
 *   bun scripts/check-platform-boundary.ts --write-baseline
 */

import { writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  type BoundaryBaseline,
  collectSourceFiles,
  compareWithBaseline,
  loadBaseline,
  loadSources,
  scanPlatformBoundaryFiles,
  serializeBaseline,
} from './lib/platform-boundary.ts';

export type {
  BoundaryBaseline,
  BoundaryComparison,
  BoundaryCounts,
  BoundaryFailure,
  BoundaryFileBaseline,
  BoundaryFinding,
  BoundaryRule,
  BoundaryRuleBaseline,
} from './lib/platform-boundary.ts';
export {
  baselineFromFindings,
  compareWithBaseline,
  scanPlatformBoundaryFiles,
} from './lib/platform-boundary.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BASELINE_PATH = join(ROOT, 'scripts', 'platform-boundary-baseline.json');

function assertSelfTest(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`platform-boundary self-test failed: ${message}`);
}

function runSelfTest(): void {
  const escapeSource = [
    "import { join } from 'node:path';",
    "// Bun.file('x') window fetch( Math.random()",
    "const label = 'window fetch( Date.now() Bun.file';",
    'export async function bad() {',
    '  window.addEventListener("resize", () => {});',
    "  const res = await fetch('http://example.com');",
    '  const stamp = Date.now();',
    "  return { res, stamp, el: document.body, img: new Image(), bun: Bun.file('x'), join, label };",
    '}',
  ].join('\n');
  const fixture: Record<string, string> = {
    'packages/runtime/src/escape.ts': escapeSource,
    'packages/runtime/src/dynamic.ts': "export const mod = await import('node:crypto');\n",
    'packages/runtime/src/local-window.ts':
      'export function readWindow(window: { windowSeconds: number }) { return window.windowSeconds; }\n',
    'packages/platform/src/index.ts':
      "import { join } from 'node:path';\nexport const x = [Bun.file('x'), globalThis, join];\n",
    'packages/web-sdk/src/dev/example.ts':
      "import { rm } from 'node:fs/promises';\nexport async function f() { await fetch('http://example.com'); return [Bun.build, globalThis, rm]; }\n",
    'packages/web/src/client/view.tsx':
      "export function view() { return [window, document, navigator, new Image(), fetch('/api'), globalThis]; }\n",
    'packages/plugin-annotation/src/dom-ports.ts':
      'export const x = [window, document, new Image(), getComputedStyle, Date.now(), Math.random()];\n',
    'packages/web/src/server/http-server.ts': 'export const x = [Bun.serve, globalThis];\n',
    'packages/web/src/server/wire.ts': 'export interface Wire { fetch(req: Request): Promise<Response>; }\n',
    'packages/web/src/server/other.ts': 'export const x = [Bun.serve, globalThis];\n',
  };
  const findings = scanPlatformBoundaryFiles(fixture);
  const keys = new Set(findings.map((finding) => `${finding.rule}|${finding.file}|${finding.detail}`));
  assertSelfTest(keys.has('node-import|packages/runtime/src/escape.ts|node:path'), 'node import');
  assertSelfTest(keys.has('node-import|packages/runtime/src/dynamic.ts|node:crypto'), 'dynamic node import');
  assertSelfTest(keys.has('bun-api|packages/runtime/src/escape.ts|Bun.file'), 'Bun API');
  assertSelfTest(keys.has('dom-global|packages/runtime/src/escape.ts|document'), 'DOM global');
  assertSelfTest(keys.has('dom-global|packages/runtime/src/escape.ts|window'), 'window global');
  assertSelfTest(keys.has('dom-global|packages/runtime/src/escape.ts|new Image'), 'new Image');
  assertSelfTest(
    !findings.some((finding) => finding.file === 'packages/runtime/src/local-window.ts'),
    'local variable named window must not trigger DOM rule',
  );
  assertSelfTest(keys.has('raw-fetch|packages/runtime/src/escape.ts|fetch'), 'raw fetch');
  assertSelfTest(keys.has('ambient-time|packages/runtime/src/escape.ts|Date.now'), 'Date.now');
  assertSelfTest(
    !keys.has('ambient-time|packages/runtime/src/escape.ts|Math.random'),
    'string/comment content must not trigger',
  );
  for (const allowedFile of [
    'packages/platform/src/index.ts',
    'packages/web-sdk/src/dev/example.ts',
    'packages/web/src/client/view.tsx',
    'packages/plugin-annotation/src/dom-ports.ts',
    'packages/web/src/server/http-server.ts',
    'packages/web/src/server/wire.ts',
  ]) {
    assertSelfTest(
      !findings.some((finding) => finding.file === allowedFile),
      `boundary file should be allowed: ${allowedFile}`,
    );
  }
  assertSelfTest(keys.has('bun-api|packages/web/src/server/other.ts|Bun.serve'), 'Bun legacy finding');
  assertSelfTest(keys.has('global-access|packages/web/src/server/other.ts|globalThis'), 'globalThis finding');

  const baseline: BoundaryBaseline = {
    'node-import': {
      'packages/runtime/src/escape.ts': { 'node:path': 1 },
      'packages/runtime/src/dynamic.ts': { 'node:crypto': 1 },
    },
    'bun-api': {
      'packages/runtime/src/escape.ts': { 'Bun.file': 1 },
      'packages/web/src/server/other.ts': { 'Bun.serve': 1 },
    },
    'global-access': {
      'packages/web/src/server/other.ts': { globalThis: 1 },
      'packages/removed/src/gone.ts': { globalThis: 4 },
    },
    'dom-global': {
      'packages/runtime/src/escape.ts': { document: 1, window: 1, 'new Image': 1 },
    },
    'raw-fetch': { 'packages/runtime/src/escape.ts': { fetch: 1 } },
    'ambient-time': { 'packages/runtime/src/escape.ts': { 'Date.now': 1 } },
  };
  const atBaseline = compareWithBaseline(findings, baseline);
  assertSelfTest(atBaseline.failures.length === 0, 'at-baseline fixture passes');
  assertSelfTest(atBaseline.reducedEntries === 1, 'stale baseline entries are tolerated');

  const newFile = {
    ...fixture,
    'packages/runtime/src/new.ts': "export const x = await fetch('http://example.com');\n",
  };
  assertSelfTest(
    compareWithBaseline(scanPlatformBoundaryFiles(newFile), baseline).failures.some(
      (failure) => failure.rule === 'raw-fetch' && failure.file === 'packages/runtime/src/new.ts',
    ),
    'new file violation fails',
  );

  const grown = {
    ...fixture,
    'packages/runtime/src/escape.ts': `${escapeSource}\nexport const another = Date.now();\n`,
  };
  assertSelfTest(
    compareWithBaseline(scanPlatformBoundaryFiles(grown), baseline).failures.some(
      (failure) =>
        failure.rule === 'ambient-time' &&
        failure.file === 'packages/runtime/src/escape.ts' &&
        failure.count === 2 &&
        failure.allowed === 1,
    ),
    'count growth fails',
  );

  const swapped = {
    ...fixture,
    'packages/runtime/src/escape.ts': escapeSource.replace("from 'node:path'", "from 'node:os'"),
  };
  assertSelfTest(
    compareWithBaseline(scanPlatformBoundaryFiles(swapped), baseline).failures.some(
      (failure) => failure.rule === 'node-import' && failure.detail === 'node:os',
    ),
    'new detail pattern in same file fails',
  );

  assertSelfTest(compareWithBaseline([], baseline).failures.length === 0, 'removals are tolerated');
  console.log(
    'Platform boundary self-test OK: fixture detects node/Bun/global/DOM/fetch/time escapes and ratchet rules.',
  );
}
async function main(): Promise<void> {
  const args = new Set(process.argv.slice(2));
  if (args.has('--self-test')) {
    runSelfTest();
    return;
  }

  const files = await collectSourceFiles(ROOT);
  const sources = await loadSources(ROOT, files);
  const findings = scanPlatformBoundaryFiles(sources);

  if (args.has('--write-baseline')) {
    await writeFile(BASELINE_PATH, serializeBaseline(findings), 'utf8');
    console.log(
      `Wrote platform-boundary baseline: ${findings.length} legacy finding(s) across ${Object.keys(sources).length} source files.`,
    );
    return;
  }

  const baseline = await loadBaseline(BASELINE_PATH);
  const result = compareWithBaseline(findings, baseline);
  if (result.failures.length > 0) {
    console.error('Platform boundary violations (new escapes above the ratchet baseline):\n');
    for (const failure of result.failures) {
      const lines = failure.lines.length > 0 ? ` (lines ${failure.lines.join(', ')})` : '';
      console.error(
        `  - [${failure.rule}] ${failure.file}: ${failure.detail} count=${failure.count} allowed=${failure.allowed}${lines}`,
      );
    }
    process.exit(1);
  }
  console.log(
    `Platform boundary OK: ${Object.keys(sources).length} production source files checked; ` +
      `${result.legacyCount} legacy finding(s) within baseline (${result.baselineEntries} entries, ` +
      `${result.reducedEntries} reduced/stale tolerated).`,
  );
}

if (import.meta.main) {
  try {
    await main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
