/**
 * Computes the parallel CI shard matrix and base SHA for affected formal models.
 *
 * Usage:
 *   bun scripts/plan-formal-shards.ts [--since=<ref>]
 *
 * On GitHub push events, resolves the base commit to the newest completed push
 * run whose formal jobs all passed so canceled or failed runs are automatically
 * re-checked on the next push. Uses `DIRIJEN_FORMAL_MODELS_PER_SHARD` (default
 * 20) and `DIRIJEN_FORMAL_MAX_SHARDS` (default 4). When `GITHUB_OUTPUT` is set,
 * writes `base`, `count`, `total`, and `shards`.
 */
import { spawnSync } from 'node:child_process';
import { appendFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { affectedModels, changesSince } from './lib/formal-affected.ts';
import { defaultFetchJson, resolveFormalBase } from './lib/formal-base.ts';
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

const isAncestor = (sha: string): boolean => {
  const result = spawnSync('git', ['merge-base', '--is-ancestor', sha, 'HEAD'], {
    cwd: ROOT,
    stdio: 'ignore',
  });
  return result.status === 0;
};

const sinceArg = process.argv.slice(2).find((arg) => arg.startsWith('--since='));
const fallbackSince = sinceArg?.slice('--since='.length) || undefined;
const perShard = positiveIntEnv('DIRIJEN_FORMAL_MODELS_PER_SHARD', DEFAULT_FORMAL_MODELS_PER_SHARD);
const maxShards = positiveIntEnv('DIRIJEN_FORMAL_MAX_SHARDS', DEFAULT_FORMAL_MAX_SHARDS);

const rawRunId = process.env['GITHUB_RUN_ID'];
const currentRunId = rawRunId !== undefined && /^\d+$/.test(rawRunId) ? Number(rawRunId) : undefined;
const resolvedBase = await resolveFormalBase(
  {
    eventName: process.env['GITHUB_EVENT_NAME'] ?? 'local',
    refName: process.env['GITHUB_REF_NAME'] ?? '',
    repository: process.env['GITHUB_REPOSITORY'] ?? '',
    currentRunId,
    token: process.env['GITHUB_TOKEN'],
    fallbackSince,
    ...(process.env['GITHUB_API_URL'] ? { apiBase: process.env['GITHUB_API_URL'] } : {}),
  },
  { fetchJson: defaultFetchJson, isAncestor },
);

const all = await listFormalModels(ROOT);
const names = all.map((file) => relative(ROOT, file).replaceAll('\\', '/'));
// When `resolvedBase.base` is undefined on a push event, check all models rather
// than comparing against origin/main (which on CI is HEAD itself).
const changes = resolvedBase.base === undefined ? undefined : changesSince(ROOT, resolvedBase.base);
const count =
  changes === undefined || changes.checkerChanged
    ? names.length
    : affectedModels(ROOT, names, changes.files).length;

const plan = planFormalShards(count, { perShard, maxShards });
const detail =
  changes === undefined
    ? resolvedBase.reason
    : changes.checkerChanged
      ? `the checker changed since ${changes.base.slice(0, 9)}`
      : `${changes.files.length} changed file(s) since ${resolvedBase.reason}`;
console.log(
  `formal-plan: ${plan.count} of ${names.length} model(s) affected (${detail}) -> ${plan.total} shard(s) (perShard=${perShard}, maxShards=${maxShards})`,
);

const outputFile = process.env['GITHUB_OUTPUT'];
if (outputFile !== undefined && outputFile !== '') {
  const baseOut = resolvedBase.base ?? '';
  await appendFile(
    outputFile,
    `base=${baseOut}\ncount=${plan.count}\ntotal=${plan.total}\nshards=${JSON.stringify(plan.shards)}\n`,
  );
}
