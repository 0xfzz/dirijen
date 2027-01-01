/**
 * Biome complexity and anti-slop ratchet guard.
 *
 * Runs Biome's structural rules on production code and repo scripts (excluding
 * `test/` and `formal/` where empty mocks and finite-bound model harnesses are
 * normal) and compares per-file counts against `scripts/complexity-baseline.json`
 * via the shared `scripts/lib/ratchet.ts` helper:
 *   - `lint/complexity/noExcessiveCognitiveComplexity` (max 20)
 *   - `lint/complexity/noExcessiveLinesPerFunction` (max 150)
 *   - `lint/complexity/useMaxParams` (max 5)
 *   - `lint/suspicious/noEmptyBlockStatements`
 *
 * New files or higher counts fail immediately; reductions are tolerated.
 *
 * Usage:
 *   bun scripts/check-complexity.ts
 *   bun scripts/check-complexity.ts --write-baseline
 *   bun scripts/check-complexity.ts --self-test
 */

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  baselineEntriesFromFindings,
  compareRatchetBaseline,
  loadRatchetBaselineFile,
  type RatchetFinding,
  serializeRatchetBaseline,
} from './lib/ratchet.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BASELINE_PATH = join(ROOT, 'scripts', 'complexity-baseline.json');
const BASELINE_NOTE =
  'Grandfathered Biome complexity/anti-slop counts in production + scripts. New violations or count increases fail; reductions are tolerated. Refresh with: bun scripts/check-complexity.ts --write-baseline';

const RATCHET_RULES = [
  'complexity/noExcessiveCognitiveComplexity',
  'complexity/noExcessiveLinesPerFunction',
  'complexity/useMaxParams',
  'suspicious/noEmptyBlockStatements',
] as const;

interface BiomeDiagnostic {
  readonly category?: string;
  readonly location?: {
    readonly path?: string | { readonly file?: string };
    readonly start?: { readonly line?: number };
    readonly span?: readonly [number, number];
  };
}

function isExcludedPath(relPath: string): boolean {
  const normalized = relPath.replace(/\\/g, '/');
  if (normalized.includes('/test/') || normalized.startsWith('test/')) return true;
  if (normalized.includes('/formal/') || normalized.startsWith('formal/')) return true;
  if (normalized.includes('/examples/') || normalized.startsWith('examples/')) return true;
  if (normalized.includes('/template/') || normalized.startsWith('template/')) return true;
  if (normalized.includes('/dist/') || normalized.includes('node_modules/')) return true;
  if (normalized.startsWith('packages/web/public/')) return true;
  if (normalized.startsWith('packages/cli/src/skills/')) return true;
  return false;
}

function normalizeDiagnosticPath(
  rawPath: string | { readonly file?: string } | undefined,
  root: string,
): string | null {
  const p = typeof rawPath === 'string' ? rawPath : rawPath?.file;
  if (!p) return null;
  const rel = p.startsWith(root) ? relative(root, p) : p;
  return rel.replace(/\\/g, '/').replace(/^\.\//, '');
}

export function extractComplexityFindings(
  diagnostics: readonly BiomeDiagnostic[],
  root: string,
): RatchetFinding[] {
  const findings: RatchetFinding[] = [];
  for (const diag of diagnostics) {
    const category = diag.category ?? '';
    if (!category.startsWith('lint/')) continue;
    const rule = category.slice('lint/'.length);
    if (!RATCHET_RULES.includes(rule as (typeof RATCHET_RULES)[number])) continue;
    const file = normalizeDiagnosticPath(diag.location?.path, root);
    if (file === null || isExcludedPath(file)) continue;
    findings.push({
      rule,
      file,
      detail: rule,
      line: diag.location?.start?.line ?? 0,
    });
  }
  return findings;
}

async function runBiomeComplexityJson(): Promise<BiomeDiagnostic[]> {
  const configDir = await mkdtemp(join(tmpdir(), 'dirijen-complexity-'));
  const configPath = join(configDir, 'biome.json');
  const tempConfig = {
    // Gitignored local state under packages/ is not our code. `root` is needed
    // because this config lives in the OS temp directory.
    vcs: { enabled: true, clientKind: 'git', useIgnoreFile: true, root: ROOT },
    linter: {
      enabled: true,
      rules: {
        recommended: false,
        complexity: {
          noExcessiveCognitiveComplexity: {
            level: 'info',
            options: { maxAllowedComplexity: 20 },
          },
          noExcessiveLinesPerFunction: {
            level: 'info',
            options: { maxLines: 150, skipBlankLines: true },
          },
          useMaxParams: {
            level: 'info',
            options: { max: 5 },
          },
        },
        suspicious: {
          noEmptyBlockStatements: 'info',
        },
      },
    },
  };
  await writeFile(configPath, JSON.stringify(tempConfig), 'utf8');
  try {
    const proc = Bun.spawn(
      [
        join(ROOT, 'node_modules', '.bin', 'biome'),
        'lint',
        `--config-path=${configPath}`,
        '--diagnostic-level=info',
        '--reporter=json',
        '--max-diagnostics=none',
        'packages',
        'plugins',
        'scripts',
        'packages/web/build.mjs',
      ],
      { cwd: ROOT, stdout: 'pipe', stderr: 'pipe' },
    );
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    if (stdout.trim() === '') {
      throw new Error(`biome complexity scan produced no JSON (exit ${exitCode}): ${stderr}`);
    }
    const parsed = JSON.parse(stdout) as { diagnostics?: BiomeDiagnostic[] };
    return parsed.diagnostics ?? [];
  } finally {
    await rm(configDir, { recursive: true, force: true });
  }
}

function assertSelfTest(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`complexity self-test failed: ${message}`);
}

function runSelfTest(): void {
  const sample: BiomeDiagnostic[] = [
    {
      category: 'lint/complexity/noExcessiveCognitiveComplexity',
      location: { path: '/workspace/packages/demo/src/a.ts', start: { line: 10 } },
    },
    {
      category: 'lint/suspicious/noEmptyBlockStatements',
      location: { path: '/workspace/packages/demo/test/a.test.ts', start: { line: 5 } },
    },
    {
      category: 'lint/complexity/useMaxParams',
      location: { path: '/workspace/packages/demo/formal/a.tla.ts', start: { line: 7 } },
    },
  ];
  const findings = extractComplexityFindings(sample, '/workspace');
  assertSelfTest(findings.length === 1, `expected 1 prod finding, got ${findings.length}`);
  assertSelfTest(findings[0]?.file === 'packages/demo/src/a.ts', 'expected normalized prod path');

  const baseline = baselineEntriesFromFindings(findings);
  const ok = compareRatchetBaseline(findings, baseline);
  assertSelfTest(ok.failures.length === 0, 'baseline should pass');

  const worse = compareRatchetBaseline(
    [
      ...findings,
      {
        rule: 'complexity/noExcessiveCognitiveComplexity',
        file: 'packages/demo/src/a.ts',
        detail: 'complexity/noExcessiveCognitiveComplexity',
        line: 42,
      },
    ],
    baseline,
  );
  assertSelfTest(worse.failures.length === 1, 'count growth should fail ratchet');
  console.log('Complexity self-test OK: exclusions, normalization, and ratchet regression are detected.');
}

async function main(): Promise<void> {
  const args = new Set(process.argv.slice(2));
  if (args.has('--self-test')) {
    runSelfTest();
    return;
  }

  const diagnostics = await runBiomeComplexityJson();
  const findings = extractComplexityFindings(diagnostics, ROOT);
  const entries = baselineEntriesFromFindings(findings);

  if (args.has('--write-baseline')) {
    await writeFile(BASELINE_PATH, serializeRatchetBaseline(entries, BASELINE_NOTE), 'utf8');
    console.log(
      `Wrote complexity baseline: ${findings.length} finding(s) across ${entries.length} rule/file entr(ies).`,
    );
    return;
  }

  const baseline = await loadRatchetBaselineFile(BASELINE_PATH);
  const result = compareRatchetBaseline(findings, baseline);
  if (result.failures.length > 0) {
    console.error('Complexity / anti-slop ratchet regressions:\n');
    for (const failure of result.failures) {
      console.error(`  - ${failure.file}: ${failure.rule} (${failure.count} > allowed ${failure.allowed})`);
    }
    console.error(
      '\nRefactor the flagged function(s) instead of raising the baseline. If you intentionally reduced counts, run: bun scripts/check-complexity.ts --write-baseline',
    );
    process.exit(1);
  }
  console.log(
    `Complexity OK: ${result.findingCount} finding(s) within baseline (${result.baselineEntries} entries, ${result.reducedEntries} reduced/stale tolerated).`,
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
