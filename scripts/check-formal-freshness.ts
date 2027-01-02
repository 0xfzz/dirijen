/**
 * Fails when a hand-written formal model may no longer match its code, or when
 * any model names a source file that is gone (`lib/formal-freshness.ts`).
 *
 * Usage:
 *   bun scripts/check-formal-freshness.ts
 *   bun scripts/check-formal-freshness.ts --accept <model.tla.ts>...   after comparing it with the code
 *   bun scripts/check-formal-freshness.ts --accept-all                 to record every copy afresh
 *   bun scripts/check-formal-freshness.ts --self-test
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { citedSources, importedFiles } from './lib/formal-affected.ts';
import {
  type FreshnessBaseline,
  fingerprint,
  freshnessFindings,
  type ModelSources,
  recordReviews,
} from './lib/formal-freshness.ts';
import { listFormalModels } from './lib/formal-model-selection.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BASELINE_PATH = join(ROOT, 'scripts', 'formal-freshness-baseline.json');
const ACCEPT = 'bun scripts/check-formal-freshness.ts --accept';

function selfTest(): void {
  const check = (condition: boolean, message: string): void => {
    if (!condition) throw new Error(`formal-freshness self-test failed: ${message}`);
  };
  const code = fingerprint('a.ts', 'export const a = (n: number): number => n + 1;\n');
  check(
    code === fingerprint('a.ts', '// note\nexport const a = (n) =>\n    n + 1;\n'),
    'comments, types, and spacing must not change the fingerprint',
  );
  check(code !== fingerprint('a.ts', 'export const a = (n) => n + 2;\n'), 'code must change the fingerprint');

  const copy = (cited: Record<string, string | null>): ModelSources => ({ model: 'm', direct: false, cited });
  const problems = (models: ModelSources[], baseline: FreshnessBaseline): string =>
    freshnessFindings(models, baseline)
      .map((finding) => finding.problem)
      .join('; ');
  check(problems([copy({ 'a.ts': 'h1' })], { m: { 'a.ts': 'h1' } }) === '', 'a reviewed copy passes');
  check(problems([copy({ 'a.ts': 'h2' })], { m: { 'a.ts': 'h1' } }).includes('changed'), 'stale copy');
  check(problems([copy({ 'a.ts': 'h1' })], {}).includes('new hand-written copy'), 'unrecorded copy');
  check(problems([copy({})], {}).includes('names no source'), 'copy without a source');
  check(problems([copy({ 'a.ts': null })], { m: {} }).includes('does not exist'), 'missing file');
  check(problems([], { m: {} }).includes('not a copy any more'), 'leftover record');
  const direct = { model: 'd', direct: true, cited: { 'a.ts': 'h2' } };
  check(problems([direct], {}) === '', 'a model that runs the code cannot be stale');

  const recorded = recordReviews([copy({ 'a.ts': 'h2' })], { m: { 'a.ts': 'h1' } }, new Set());
  check(recorded['m']?.['a.ts'] === 'h1', 'an unaccepted copy keeps its old record');
  console.log('Formal-freshness self-test OK: stale, new, unnamed, and missing sources are detected.');
}

async function readModels(): Promise<ModelSources[]> {
  const imports = new Map<string, string[]>();
  const hashes = new Map<string, string | null>();
  const hashOf = (path: string): string | null => {
    const file = join(ROOT, path);
    const hit = hashes.get(path);
    if (hit !== undefined) return hit;
    const hash = existsSync(file) ? fingerprint(path, readFileSync(file, 'utf8')) : null;
    hashes.set(path, hash);
    return hash;
  };
  return (await listFormalModels(ROOT)).map((file) => {
    const model = relative(ROOT, file).replaceAll('\\', '/');
    const direct = [...importedFiles(ROOT, model, imports)].some((path) => path.includes('/src/'));
    const cited = citedSources(model, readFileSync(file, 'utf8'));
    return { model, direct, cited: Object.fromEntries(cited.map((path) => [path, hashOf(path)])) };
  });
}

const readBaseline = (): FreshnessBaseline =>
  existsSync(BASELINE_PATH) ? (JSON.parse(readFileSync(BASELINE_PATH, 'utf8')) as FreshnessBaseline) : {};

async function main(args: readonly string[]): Promise<void> {
  const models = await readModels();
  const baseline = readBaseline();
  if (args[0] === '--accept' || args[0] === '--accept-all') {
    const copies = models.filter((entry) => !entry.direct).map((entry) => entry.model);
    const accepted = args[0] === '--accept-all' ? copies : args.slice(1);
    const unknown = accepted.filter((model) => !copies.includes(model));
    if (accepted.length === 0 || unknown.length > 0) {
      console.error(`formal-freshness: name hand-written models to accept (not: ${unknown.join(', ')})`);
      process.exit(1);
    }
    const next = recordReviews(models, baseline, new Set(accepted));
    writeFileSync(BASELINE_PATH, `${JSON.stringify(next, null, 2)}\n`);
    console.log(`formal-freshness: recorded ${accepted.length} reviewed model(s)`);
    return;
  }
  const findings = freshnessFindings(models, baseline);
  if (findings.length === 0) {
    const copies = models.filter((entry) => !entry.direct).length;
    console.log(`Formal freshness OK: ${copies} hand-written model(s) match their recorded sources.`);
    return;
  }
  for (const { model, problem } of findings) console.error(`${model}: ${problem}`);
  console.error(
    `\n${findings.length} finding(s). Compare each model with the code, update the model, then run:\n  ${ACCEPT} <model>\nDo not accept a model you have not compared.`,
  );
  process.exit(1);
}

if (process.argv.includes('--self-test')) selfTest();
else await main(process.argv.slice(2));
