/**
 * Computes the parallel CI shard matrix for affected formal models.
 *
 * Usage:
 *   bun scripts/plan-formal-shards.ts [--since=<ref>]
 *
 * Uses `DIRIJEN_FORMAL_MODELS_PER_SHARD` (default 20) and
 * `DIRIJEN_FORMAL_MAX_SHARDS` (default 4). When `GITHUB_OUTPUT` is set, writes
 * `count`, `total`, and `shards` (JSON array of 1-based shard indices).
 */
import { appendFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { affectedModels, changesSince } from './lib/formal-affected.ts';
import {
  DEFAULT_FORMAL_MAX_SHARDS,
  DEFAULT_FORMAL_MODELS_PER_SHARD,
  listFormalModels,
  planFormalShards,
} from './lib/formal-model-selection.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const positiveIntEnv = (name: string, fallback: number): number => {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1) {
    console.error(`formal-plan: ${name} must be a positive integer (got ${JSON.stringify(raw)})`);
    process.exit(1);
  }
  return parsed;
};

const sinceArg = process.argv.slice(2).find((arg) => arg.startsWith('--since='));
const since = sinceArg?.slice('--since='.length);
const perShard = positiveIntEnv('DIRIJEN_FORMAL_MODELS_PER_SHARD', DEFAULT_FORMAL_MODELS_PER_SHARD);
const maxShards = positiveIntEnv('DIRIJEN_FORMAL_MAX_SHARDS', DEFAULT_FORMAL_MAX_SHARDS);

const all = await listFormalModels(ROOT);
const names = all.map((file) => relative(ROOT, file).replaceAll('\\', '/'));
const changes = changesSince(ROOT, since);
const count =
  changes === undefined || changes.checkerChanged
    ? names.length
    : affectedModels(ROOT, names, changes.files).length;

const plan = planFormalShards(count, { perShard, maxShards });
const reason =
  changes === undefined
    ? 'no base to compare with'
    : changes.checkerChanged
      ? 'the checker changed'
      : `${changes.files.length} changed file(s) since ${changes.base.slice(0, 9)}`;
console.log(
  `formal-plan: ${plan.count} of ${names.length} model(s) affected (${reason}) -> ${plan.total} shard(s) (perShard=${perShard}, maxShards=${maxShards})`,
);

const outputFile = process.env['GITHUB_OUTPUT'];
if (outputFile !== undefined && outputFile !== '') {
  await appendFile(
    outputFile,
    `count=${plan.count}\ntotal=${plan.total}\nshards=${JSON.stringify(plan.shards)}\n`,
  );
}
