/**
 * Duplicate-helper and duplicated-block guard.
 *
 * Scans production sources under `packages/<pkg>/src`, `plugins/<pkg>/src`,
 * root `scripts/`, and build entries for repeated helper declarations
 * (`isRecord`, `parseJson`, `escapeRegex`, ...), repeated function/arrow
 * bodies, and duplicated multi-line blocks. Existing duplicate clusters are
 * recorded in `scripts/duplicate-baseline.json`; new clusters, new files in an
 * existing cluster, or count growth fail `bun run check`.
 *
 * Usage:
 *   bun scripts/check-duplicates.ts
 *   bun scripts/check-duplicates.ts --self-test
 *   bun scripts/check-duplicates.ts --write-baseline
 */

import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  analyzeDuplicateFiles,
  clusterBaselineKey,
  clusterFileCounts,
  type DuplicateCluster,
} from './lib/duplicate-scan.ts';
import { readDirectory, walkSourceFiles } from './lib/repo-files.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BASELINE_PATH = join(ROOT, 'scripts', 'duplicate-baseline.json');

export interface DuplicateBaselineEntry {
  readonly label: string;
  readonly files: Readonly<Record<string, number>>;
}

export interface DuplicateBaseline {
  readonly allowed: Readonly<Record<string, DuplicateBaselineEntry>>;
}

export interface DuplicateFailure {
  readonly cluster: DuplicateCluster;
  readonly newFiles: readonly string[];
  readonly grownFiles: readonly string[];
}

export interface DuplicateComparison {
  readonly failures: readonly DuplicateFailure[];
  readonly baselineEntries: number;
  readonly reducedEntries: number;
}

function assertSelfTest(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`duplicates self-test failed: ${message}`);
}

export function baselineFromClusters(clusters: readonly DuplicateCluster[]): DuplicateBaseline {
  const allowed: Record<string, DuplicateBaselineEntry> = {};
  for (const cluster of clusters) {
    allowed[clusterBaselineKey(cluster)] = {
      label: cluster.label,
      files: clusterFileCounts(cluster),
    };
  }
  return { allowed };
}

function serializeBaseline(clusters: readonly DuplicateCluster[]): string {
  const baseline = baselineFromClusters(clusters);
  const allowed: Record<string, { label: string; files: Record<string, number> }> = {};
  for (const key of Object.keys(baseline.allowed).sort()) {
    const entry = baseline.allowed[key];
    if (entry === undefined) continue;
    const files: Record<string, number> = {};
    for (const file of Object.keys(entry.files).sort()) {
      files[file] = entry.files[file] ?? 0;
    }
    allowed[key] = { label: entry.label, files };
  }
  return `${JSON.stringify(
    {
      version: 1,
      note: 'Ratchet baseline of pre-existing duplicate helper/block clusters. New clusters, files, or counts fail; removals are tolerated.',
      allowed,
    },
    null,
    2,
  )}\n`;
}

function loadBaselineData(raw: unknown): DuplicateBaseline {
  if (typeof raw !== 'object' || raw === null) throw new Error('baseline must be a JSON object');
  const allowedRaw = (raw as { allowed?: unknown }).allowed;
  if (typeof allowedRaw !== 'object' || allowedRaw === null) {
    return { allowed: {} };
  }
  const allowed: Record<string, DuplicateBaselineEntry> = {};
  for (const [key, value] of Object.entries(
    allowedRaw as Record<string, { label?: unknown; files?: unknown }>,
  )) {
    if (typeof value !== 'object' || value === null) continue;
    const files: Record<string, number> = {};
    if (typeof value.files === 'object' && value.files !== null) {
      for (const [file, count] of Object.entries(value.files as Record<string, unknown>)) {
        if (typeof count === 'number' && Number.isFinite(count) && count > 0) files[file] = count;
      }
    }
    allowed[key] = {
      label: typeof value.label === 'string' ? value.label : key,
      files,
    };
  }
  return { allowed };
}

export function compareWithBaseline(
  clusters: readonly DuplicateCluster[],
  baseline: DuplicateBaseline,
): DuplicateComparison {
  const failures: DuplicateFailure[] = [];
  const currentByKey = new Map<string, DuplicateCluster>();
  for (const cluster of clusters) currentByKey.set(clusterBaselineKey(cluster), cluster);

  for (const cluster of clusters) {
    const key = clusterBaselineKey(cluster);
    const allowedFiles = baseline.allowed[key]?.files ?? {};
    const currentFiles = clusterFileCounts(cluster);
    const newFiles: string[] = [];
    const grownFiles: string[] = [];
    for (const [file, count] of Object.entries(currentFiles)) {
      const allowed = allowedFiles[file] ?? 0;
      if (allowed === 0) newFiles.push(file);
      else if (count > allowed) grownFiles.push(file);
    }
    if (newFiles.length > 0 || grownFiles.length > 0) {
      failures.push({
        cluster,
        newFiles: newFiles.sort(),
        grownFiles: grownFiles.sort(),
      });
    }
  }
  failures.sort(
    (a, b) => a.cluster.kind.localeCompare(b.cluster.kind) || a.cluster.key.localeCompare(b.cluster.key),
  );

  const baselineEntries = Object.keys(baseline.allowed).length;
  let reducedEntries = 0;
  for (const [key, entry] of Object.entries(baseline.allowed)) {
    const current = currentByKey.get(key);
    if (current === undefined) {
      reducedEntries += 1;
      continue;
    }
    const currentFiles = clusterFileCounts(current);
    const reduced = Object.entries(entry.files).some(
      ([file, allowed]) => (currentFiles[file] ?? 0) < allowed,
    );
    if (reduced) reducedEntries += 1;
  }
  return { failures, baselineEntries, reducedEntries };
}

async function collectRepoFiles(): Promise<Record<string, string>> {
  const files: string[] = [];
  for (const top of ['packages', 'plugins']) {
    const entries = await readDirectory(join(ROOT, top));
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      await walkSourceFiles(join(ROOT, top, entry.name, 'src'), files);
      if (top === 'plugins') {
        const buildEntry = join(ROOT, top, entry.name, 'build.mjs');
        try {
          await readFile(buildEntry, 'utf8');
          files.push(buildEntry);
        } catch {
          // Plugin without a build entry.
        }
      }
    }
  }
  const webBuild = join(ROOT, 'packages', 'web', 'build.mjs');
  try {
    await readFile(webBuild, 'utf8');
    files.push(webBuild);
  } catch {
    // Web build entry absent.
  }
  await walkSourceFiles(join(ROOT, 'scripts'), files);

  const sources: Record<string, string> = {};
  for (const file of [...new Set(files)].sort()) {
    const rel = relative(ROOT, file).replace(/\\/g, '/');
    try {
      sources[rel] = await readFile(file, 'utf8');
    } catch {
      // Optional/generated file not readable.
    }
  }
  return sources;
}

function runSelfTest(): void {
  const isRecordFunction = [
    'export function isRecord(value: unknown): value is Record<string, unknown> {',
    "  return typeof value === 'object' && value !== null && !Array.isArray(value);",
    '}',
  ].join('\n');
  const isRecordArrow = [
    'const isRecord = (value: unknown): value is Record<string, unknown> =>',
    "  typeof value === 'object' && value !== null && !Array.isArray(value);",
  ].join('\n');
  const sharedHelperBody = [
    'export function %NAME%(value: string): string {',
    '  const pieces = value',
    '    .trim()',
    "    .split(',')",
    '    .map((part) => part.trim())',
    '    .filter((part) => part.length > 0);',
    "  return pieces.join(' | ');",
    '}',
  ].join('\n');
  const blockLines = Array.from(
    { length: 22 },
    (_, index) => `const value${index} = input.field${index} + offset${index};`,
  );
  const blockSource = `${blockLines.join('\n')}\n`;
  const blockSpaced = `${blockLines.map((line) => `  ${line}`).join('\n')}\n`;

  const fixture: Record<string, string> = {
    'packages/demo-a/src/records-a.ts': isRecordFunction,
    'packages/demo-b/src/records-b.ts': `${isRecordArrow}\nexport { isRecord };\n`,
    'packages/demo-c/src/alpha.ts': sharedHelperBody.replace('%NAME%', 'alphaHelper'),
    'packages/demo-d/src/beta.ts': sharedHelperBody.replace('%NAME%', 'betaHelper'),
    'packages/demo-e/src/block-a.ts': blockSource,
    'packages/demo-f/src/block-b.ts': blockSpaced.replace(
      `${blockLines[3]}`,
      `${blockLines[3]} // inline comment must not defeat detection`,
    ),
    'packages/demo-g/src/comments.ts': [
      '// function isRecord(value: unknown) { return hidden; }',
      'export const label = "function parseJson() {}";',
    ].join('\n'),
  };

  const clusters = analyzeDuplicateFiles(fixture);
  const named = clusters.find((cluster) => cluster.kind === 'named-helper' && cluster.key === 'isRecord');
  assertSelfTest(named !== undefined, 'named helper isRecord detected');
  assertSelfTest(
    named.occurrences.some((occ) => occ.file === 'packages/demo-a/src/records-a.ts') &&
      named.occurrences.some((occ) => occ.file === 'packages/demo-b/src/records-b.ts'),
    'named helper occurrences span both files',
  );
  const bodyCluster = clusters.find(
    (cluster) =>
      cluster.kind === 'helper-body' &&
      cluster.occurrences.some((occ) => occ.file === 'packages/demo-c/src/alpha.ts') &&
      cluster.occurrences.some((occ) => occ.file === 'packages/demo-d/src/beta.ts'),
  );
  assertSelfTest(bodyCluster !== undefined, 'repeated helper body with different names detected');
  const blockCluster = clusters.find(
    (cluster) =>
      cluster.kind === 'block' &&
      cluster.occurrences.some((occ) => occ.file === 'packages/demo-e/src/block-a.ts') &&
      cluster.occurrences.some((occ) => occ.file === 'packages/demo-f/src/block-b.ts'),
  );
  assertSelfTest(blockCluster !== undefined, 'duplicated multi-line block detected');
  assertSelfTest(
    !clusters.some((cluster) =>
      cluster.occurrences.some((occ) => occ.file === 'packages/demo-g/src/comments.ts'),
    ),
    'string/comment content does not trigger',
  );

  const loopBindingFixtures = {
    'packages/demo-k/src/for-loop.ts': [
      'for (const entry of entries) {',
      '  await read(entry);',
      '}',
      'const record = async () => { return await Promise.resolve({ id: 1, complete: true }); };',
    ].join('\n'),
    'packages/demo-l/src/for-await-loop.ts': [
      'for await (const entry of entries) {',
      '  await read(entry);',
      '}',
      'const record = async () => { return await Promise.resolve({ id: 1, complete: true }); };',
    ].join('\n'),
  };
  const loopClusters = analyzeDuplicateFiles(loopBindingFixtures);
  assertSelfTest(
    !loopClusters.some((cluster) => cluster.kind === 'helper-body'),
    'for and for-await const bindings are not helper declarations',
  );

  const baseline = baselineFromClusters(clusters);
  assertSelfTest(compareWithBaseline(clusters, baseline).failures.length === 0, 'at-baseline fixture passes');
  const roundTrip = loadBaselineData(JSON.parse(serializeBaseline(clusters)));
  assertSelfTest(
    compareWithBaseline(clusters, roundTrip).failures.length === 0,
    'serialized baseline round-trips',
  );

  const newFileFixture = {
    ...fixture,
    'packages/demo-h/src/records-c.ts': isRecordFunction,
  };
  const newFileComparison = compareWithBaseline(analyzeDuplicateFiles(newFileFixture), baseline);
  assertSelfTest(
    newFileComparison.failures.some(
      (failure) =>
        failure.cluster.kind === 'named-helper' &&
        failure.cluster.key === 'isRecord' &&
        failure.newFiles.includes('packages/demo-h/src/records-c.ts'),
    ),
    'new duplicate copy fails',
  );

  const newBlockFixture = {
    ...fixture,
    'packages/demo-i/src/block-c.ts': blockSource.replaceAll('value', 'other').replaceAll('field', 'cell'),
    'packages/demo-j/src/block-d.ts': blockSource.replaceAll('value', 'other').replaceAll('field', 'cell'),
  };
  assertSelfTest(
    compareWithBaseline(analyzeDuplicateFiles(newBlockFixture), baseline).failures.some(
      (failure) => failure.cluster.kind === 'block',
    ),
    'new duplicate block cluster fails',
  );

  const grownFixture = {
    ...fixture,
    'packages/demo-a/src/records-a.ts': `${isRecordFunction}\n${isRecordArrow}\nexport { isRecord };\n`,
  };
  const grownComparison = compareWithBaseline(analyzeDuplicateFiles(grownFixture), baseline);
  assertSelfTest(grownComparison.failures.length > 0, 'cluster count/new content growth fails');

  const removedFixture = { ...fixture };
  delete removedFixture['packages/demo-b/src/records-b.ts'];
  const removedComparison = compareWithBaseline(analyzeDuplicateFiles(removedFixture), baseline);
  assertSelfTest(removedComparison.failures.length === 0, 'removals are tolerated');
  assertSelfTest(removedComparison.reducedEntries >= 1, 'removals reported as reduced');

  console.log(
    'Duplicates self-test OK: named helpers, repeated helper bodies, duplicated blocks, and ratchet behavior detected.',
  );
}

async function loadBaseline(): Promise<DuplicateBaseline> {
  try {
    return loadBaselineData(JSON.parse(await readFile(BASELINE_PATH, 'utf8')) as unknown);
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return { allowed: {} };
    }
    throw error;
  }
}

async function main(): Promise<void> {
  const args = new Set(process.argv.slice(2));
  if (args.has('--self-test')) {
    runSelfTest();
    return;
  }

  const sources = await collectRepoFiles();
  const clusters = analyzeDuplicateFiles(sources);

  if (args.has('--write-baseline')) {
    await writeFile(BASELINE_PATH, serializeBaseline(clusters), 'utf8');
    const keys = new Set(clusters.map(clusterBaselineKey));
    console.log(
      `Wrote duplicate baseline: ${clusters.length} cluster(s) (${keys.size} unique keys) across ${Object.keys(sources).length} source files.`,
    );
    return;
  }

  const baseline = await loadBaseline();
  const result = compareWithBaseline(clusters, baseline);
  if (result.failures.length > 0) {
    console.error('Duplicate clusters above the ratchet baseline:\n');
    for (const failure of result.failures) {
      const reasons = [
        failure.newFiles.length > 0 ? `new files: ${failure.newFiles.join(', ')}` : '',
        failure.grownFiles.length > 0 ? `grown files: ${failure.grownFiles.join(', ')}` : '',
      ]
        .filter((part) => part !== '')
        .join('; ');
      console.error(
        `  - [${failure.cluster.kind}] ${failure.cluster.label} (${clusterBaselineKey(failure.cluster)}) — ${reasons}`,
      );
      for (const occurrence of failure.cluster.occurrences) {
        const marker = failure.newFiles.includes(occurrence.file)
          ? 'new'
          : failure.grownFiles.includes(occurrence.file)
            ? 'grown'
            : 'existing';
        const end = occurrence.endLine === undefined ? '' : `-${occurrence.endLine}`;
        console.error(`      ${occurrence.file}:${occurrence.line}${end} (${marker})`);
      }
    }
    process.exit(1);
  }
  console.log(
    `Duplicates OK: ${Object.keys(sources).length} source files checked; ${clusters.length} duplicate cluster(s) within baseline (${result.baselineEntries} entries, ${result.reducedEntries} reduced/stale tolerated).`,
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
