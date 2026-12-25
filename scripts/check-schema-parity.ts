/**
 * Schema single-source / parity guard.
 *
 * Verifies that known schema domains do not drift between protocol contracts,
 * runtime persisted validators, web-sdk wire decoders, and web server request/
 * state schemas. It also detects duplicate schema names and divergent field
 * lists across production schemas.
 *
 * Parity drift and duplicate schema names/files/fields are ratcheted through
 * `scripts/schema-parity-baseline.json`: new drift, duplicate names, copies,
 * fields, or divergences fail; removals are tolerated.
 *
 * Usage:
 *   bun scripts/check-schema-parity.ts
 *   bun scripts/check-schema-parity.ts --self-test
 *   bun scripts/check-schema-parity.ts --write-baseline
 */

import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  baselineEntriesFromFindings,
  compareRatchetBaseline,
  loadRatchetBaselineData,
  type RatchetBaselineEntry,
} from './lib/ratchet.ts';
import { loadSourceMap, readDirectory, walkSourceFiles } from './lib/repo-files.ts';
import type { DomainParityRule } from './lib/schema-domains.ts';
import {
  compareDuplicateSchemas,
  type DuplicateSchemaBaseline,
  duplicateBaselineFromGroups,
  loadDuplicateSchemaBaselineData,
  scanSchemaParityFiles,
  serializeSchemaParityBaseline,
} from './lib/schema-parity.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BASELINE_PATH = join(ROOT, 'scripts', 'schema-parity-baseline.json');
const BASELINE_NOTE =
  'Ratchet baseline of schema parity drift and duplicate schema names/fields. New parity drift, duplicate names, copies, fields, or divergences fail; removals are tolerated.';

function assertSelfTest(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`schema-parity self-test failed: ${message}`);
}

async function collectFiles(): Promise<string[]> {
  const files: string[] = [];
  for (const top of ['packages', 'plugins']) {
    for (const entry of await readDirectory(join(ROOT, top))) {
      if (!entry.isDirectory()) continue;
      await walkSourceFiles(join(ROOT, top, entry.name, 'src'), files);
    }
  }
  return [...new Set(files)].sort();
}

async function loadRawBaseline(): Promise<unknown> {
  try {
    return JSON.parse(await readFile(BASELINE_PATH, 'utf8')) as unknown;
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return { allowed: [], duplicateSchemas: {} };
    }
    throw error;
  }
}

function runSelfTest(): void {
  const rules: DomainParityRule[] = [
    {
      domain: 'recall-fixture',
      left: {
        file: 'packages/protocol/src/contract/recall.ts',
        name: 'RecallConfig',
        kind: 'interface',
      },
      right: {
        file: 'packages/web-sdk/src/a.ts',
        name: 'recallConfigSchema',
        kind: 'schema',
      },
    },
  ];
  const fixture: Record<string, string> = {
    'packages/protocol/src/contract/recall.ts': [
      'export interface RecallConfig {',
      '  scope?: string;',
      '  maxTokens?: number;',
      '  include?: { adapterIds?: string[]; sessionIds?: string[] };',
      '}',
    ].join('\n'),
    'packages/web-sdk/src/a.ts': [
      'const recallConfigSchema = v.object({',
      '  scope: str,',
      '  maxTokens: num,',
      '  include: v.object({ adapterIds: strArray, sessionIds: strArray }),',
      '});',
    ].join('\n'),
    'packages/runtime/src/schema.ts': 'const sharedSchema = v.looseObject({ id: str, detail: str });\n',
    'packages/web-sdk/src/schema.ts': 'const sharedSchema = v.object({ id: str, detail: str });\n',
    'packages/runtime/src/table.ts': [
      'const commonFields = { id: str, name: str };',
      'const spreadSchema = v.object({ ...commonFields, extra: str });',
    ].join('\n'),
    'packages/web-sdk/src/table.ts': [
      'const commonFields = { id: str, name: str };',
      'const spreadSchema = v.object({ ...commonFields, extra: str });',
    ].join('\n'),
  };
  const result = scanSchemaParityFiles(fixture, rules);
  assertSelfTest(
    result.findings.length === 0,
    `matching fixture schemas pass parity: ${JSON.stringify(result.findings)}`,
  );
  const groups = new Map(result.duplicateGroups.map((group) => [group.name, group]));
  assertSelfTest(groups.has('sharedSchema'), 'duplicate schema name detected');
  assertSelfTest(groups.has('spreadSchema'), 'duplicate schema with spread fields detected');
  assertSelfTest(
    groups.get('spreadSchema')?.entries.every((entry) => entry.fields.join(',') === 'extra,id,name'),
    'local object-field spreads resolve',
  );
  assertSelfTest(!groups.has('recallConfigSchema'), 'single schema copy is not reported as duplicate');

  const parityBaseline = baselineEntriesFromFindings(result.findings);
  const duplicateBaseline = duplicateBaselineFromGroups(result.duplicateGroups);
  const atBaseline = compareDuplicateSchemas(result.duplicateGroups, duplicateBaseline);
  assertSelfTest(atBaseline.failures.length === 0, 'duplicate baseline passes');

  const serialized = serializeSchemaParityBaseline(parityBaseline, result.duplicateGroups, BASELINE_NOTE);
  const parsed = JSON.parse(serialized) as unknown;
  assertSelfTest(
    compareRatchetBaseline(result.findings, loadRatchetBaselineData(parsed)).failures.length === 0,
    'serialized parity baseline round-trips',
  );
  assertSelfTest(
    compareDuplicateSchemas(result.duplicateGroups, loadDuplicateSchemaBaselineData(parsed)).failures
      .length === 0,
    'serialized duplicate baseline round-trips',
  );

  const parityDrift = {
    ...fixture,
    'packages/web-sdk/src/a.ts': fixture['packages/web-sdk/src/a.ts'].replace(
      'maxTokens: num,',
      'maxTokens: num,\n  minScore: num,',
    ),
  };
  const parityDriftResult = scanSchemaParityFiles(parityDrift, rules);
  assertSelfTest(
    parityDriftResult.findings.some((finding) => finding.detail === 'recall-fixture:missing:minScore'),
    'new field in one layer fails parity',
  );
  assertSelfTest(
    compareRatchetBaseline(parityDriftResult.findings, parityBaseline).failures.some(
      (failure) => failure.detail === 'recall-fixture:missing:minScore',
    ),
    'parity ratchet fails on new drift',
  );

  const missingRight = { ...fixture };
  delete missingRight['packages/web-sdk/src/a.ts'];
  assertSelfTest(
    scanSchemaParityFiles(missingRight, rules).findings.some(
      (finding) => finding.detail === 'recall-fixture:missing-schema:recallConfigSchema',
    ),
    'missing canonical schema is detected',
  );

  const fieldDrift = {
    ...fixture,
    'packages/runtime/src/schema.ts':
      'const sharedSchema = v.looseObject({ id: str, detail: str, extra: str });\n',
  };
  const fieldDriftResult = scanSchemaParityFiles(fieldDrift, rules);
  const fieldFailures = compareDuplicateSchemas(fieldDriftResult.duplicateGroups, duplicateBaseline).failures;
  assertSelfTest(
    fieldFailures.some((failure) => failure.kind === 'new-field' && failure.detail.includes('extra')),
    'new field in duplicate copy fails',
  );
  assertSelfTest(
    fieldFailures.some((failure) => failure.kind === 'new-divergence'),
    'new field divergence fails',
  );

  const newCopy = {
    ...fixture,
    'packages/web/src/schema.ts': 'const sharedSchema = v.object({ id: str, detail: str });\n',
  };
  assertSelfTest(
    compareDuplicateSchemas(
      scanSchemaParityFiles(newCopy, rules).duplicateGroups,
      duplicateBaseline,
    ).failures.some((failure) => failure.kind === 'new-copy'),
    'new duplicate copy fails',
  );

  const newDuplicate = {
    ...fixture,
    'packages/runtime/src/other-a.ts': 'const otherSchema = v.object({ x: str });\n',
    'packages/web-sdk/src/other-b.ts': 'const otherSchema = v.object({ x: str });\n',
  };
  assertSelfTest(
    compareDuplicateSchemas(
      scanSchemaParityFiles(newDuplicate, rules).duplicateGroups,
      duplicateBaseline,
    ).failures.some((failure) => failure.kind === 'new-duplicate-name' && failure.name === 'otherSchema'),
    'new duplicate schema name fails',
  );

  const removedField = {
    ...fixture,
    'packages/runtime/src/schema.ts': 'const sharedSchema = v.looseObject({ id: str });\n',
    'packages/web-sdk/src/schema.ts': 'const sharedSchema = v.object({ id: str });\n',
  };
  const removedResult = compareDuplicateSchemas(
    scanSchemaParityFiles(removedField, rules).duplicateGroups,
    duplicateBaseline,
  );
  assertSelfTest(removedResult.failures.length === 0, 'field removals from both copies are tolerated');
  assertSelfTest(removedResult.reducedEntries >= 2, 'field removals reported as reduced');

  const removedCopy = { ...fixture };
  delete removedCopy['packages/web-sdk/src/schema.ts'];
  const removedCopyResult = compareDuplicateSchemas(
    scanSchemaParityFiles(removedCopy, rules).duplicateGroups,
    duplicateBaseline,
  );
  assertSelfTest(removedCopyResult.failures.length === 0, 'duplicate copy removal is tolerated');
  assertSelfTest(removedCopyResult.reducedEntries >= 1, 'copy removal reported as reduced');

  console.log(
    'Schema parity self-test OK: domain drift, duplicate names/copies/fields, divergence, spreads, and ratchet behavior.',
  );
}

async function main(): Promise<void> {
  const args = new Set(process.argv.slice(2));
  if (args.has('--self-test')) {
    runSelfTest();
    return;
  }
  const files = await collectFiles();
  const sources = await loadSourceMap(ROOT, files);
  const result = scanSchemaParityFiles(sources);
  const parityEntries: RatchetBaselineEntry[] = baselineEntriesFromFindings(result.findings);

  if (args.has('--write-baseline')) {
    await writeFile(
      BASELINE_PATH,
      serializeSchemaParityBaseline(parityEntries, result.duplicateGroups, BASELINE_NOTE),
      'utf8',
    );
    console.log(
      `Wrote schema-parity baseline: ${result.findings.length} parity drift finding(s) and ` +
        `${result.duplicateGroups.length} duplicate schema group(s) across ${result.schemas.length} schema/interface declarations.`,
    );
    return;
  }

  const rawBaseline = await loadRawBaseline();
  const parityBaseline = loadRatchetBaselineData(rawBaseline);
  const duplicateBaseline: DuplicateSchemaBaseline = loadDuplicateSchemaBaselineData(rawBaseline);
  const parityResult = compareRatchetBaseline(result.findings, parityBaseline);
  const duplicateResult = compareDuplicateSchemas(result.duplicateGroups, duplicateBaseline);
  if (parityResult.failures.length > 0 || duplicateResult.failures.length > 0) {
    console.error('Schema parity / duplicate-schema violations above the ratchet baseline:\n');
    for (const failure of parityResult.failures) {
      console.error(
        `  - [domain-parity] ${failure.file}: ${failure.detail} count=${failure.count} allowed=${failure.allowed}`,
      );
    }
    for (const failure of duplicateResult.failures) {
      console.error(`  - [${failure.kind}] ${failure.file}: ${failure.detail}`);
    }
    process.exit(1);
  }
  console.log(
    `Schema parity OK: ${result.schemas.length} schema/interface declarations across ` +
      `${Object.keys(sources).length} source files; ${result.findings.length} parity drift finding(s) within baseline ` +
      `(${parityResult.baselineEntries} entries, ${parityResult.reducedEntries} reduced/stale tolerated); ` +
      `${result.duplicateGroups.length} duplicate schema group(s) within baseline ` +
      `(${duplicateResult.baselineGroups} groups, ${duplicateResult.reducedEntries} reduced/stale tolerated).`,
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
