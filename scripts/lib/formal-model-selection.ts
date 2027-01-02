import { isAbsolute, join, relative, resolve } from 'node:path';
import { readDirectory } from './repo-files.ts';

/** Every `packages|plugins/<name>/formal/*.tla.ts` model, as sorted absolute paths. */
export async function listFormalModels(root: string): Promise<string[]> {
  const files: string[] = [];
  for (const top of ['packages', 'plugins']) {
    for (const entry of await readDirectory(join(root, top))) {
      if (!entry.isDirectory()) continue;
      const formal = join(root, top, entry.name, 'formal');
      for (const model of await readDirectory(formal)) {
        // Hidden scratch files are not models, matching a shell `*.tla.ts` glob.
        if (model.isFile() && model.name.endsWith('.tla.ts') && !model.name.startsWith('.')) {
          files.push(join(formal, model.name));
        }
      }
    }
  }
  return files.sort();
}

function withinRoot(candidate: string, model: string): boolean {
  const root = candidate.replaceAll('\\', '/');
  const normalizedModel = model.replaceAll('\\', '/');
  return normalizedModel === root || normalizedModel.startsWith(`${root}/`);
}

/** Select exact files/directories, rejecting every unknown or outside-root selector. */
export function selectFormalModels(
  models: readonly string[],
  requestedPaths: readonly string[],
  root: string,
): readonly string[] {
  if (requestedPaths.length === 0) return [...models];
  const candidates = requestedPaths.map((requested) => resolve(root, requested));
  for (const candidate of candidates) {
    const path = relative(root, candidate);
    if (path.startsWith('..') || isAbsolute(path)) {
      throw new Error(`formal selector is outside the repository: ${path}`);
    }
  }
  const selected = models.filter((model) => candidates.some((candidate) => withinRoot(candidate, model)));
  if (selected.length === 0) {
    throw new Error(`formal selectors matched no models: ${requestedPaths.join(', ')}`);
  }
  if (new Set(selected).size !== selected.length) {
    throw new Error('formal selector returned a model more than once');
  }
  return selected;
}

export interface FormalShard {
  /** 1-based shard index. */
  readonly index: number;
  readonly total: number;
}

/** Parse `<index>/<total>` (e.g. `1/4`) for parallel CI sharding. */
export function parseFormalShard(raw: string): FormalShard {
  const match = /^(\d+)\/(\d+)$/.exec(raw.trim());
  if (match === null) {
    throw new Error(`DIRIJEN_FORMAL_SHARD must be "<index>/<total>" (got ${JSON.stringify(raw)})`);
  }
  const index = Number(match[1]);
  const total = Number(match[2]);
  if (!Number.isInteger(index) || !Number.isInteger(total) || total < 1 || index < 1 || index > total) {
    throw new Error(`DIRIJEN_FORMAL_SHARD must have 1 <= index <= total (got ${JSON.stringify(raw)})`);
  }
  return { index, total };
}

/** Deterministic round-robin split so heavy sibling models spread evenly across shards. */
export function shardFormalModels(models: readonly string[], shard: FormalShard): readonly string[] {
  return models.filter((_, position) => position % shard.total === shard.index - 1);
}

export interface FormalShardPlan {
  readonly count: number;
  readonly total: number;
  readonly shards: readonly number[];
}

export const DEFAULT_FORMAL_MODELS_PER_SHARD = 20;
export const DEFAULT_FORMAL_MAX_SHARDS = 4;

/**
 * Choose how many parallel CI runners to allocate for `count` affected models:
 * 0 skips, up to `perShard` uses 1 runner, larger sets split up to `maxShards`.
 */
export function planFormalShards(
  count: number,
  options: { readonly perShard?: number; readonly maxShards?: number } = {},
): FormalShardPlan {
  const perShard = options.perShard ?? DEFAULT_FORMAL_MODELS_PER_SHARD;
  const maxShards = options.maxShards ?? DEFAULT_FORMAL_MAX_SHARDS;
  if (!Number.isInteger(count) || count < 0) {
    throw new Error(`formal model count must be a non-negative integer (got ${count})`);
  }
  if (!Number.isInteger(perShard) || perShard < 1) {
    throw new Error(`DIRIJEN_FORMAL_MODELS_PER_SHARD must be a positive integer (got ${perShard})`);
  }
  if (!Number.isInteger(maxShards) || maxShards < 1) {
    throw new Error(`DIRIJEN_FORMAL_MAX_SHARDS must be a positive integer (got ${maxShards})`);
  }
  const total = count === 0 ? 0 : Math.min(maxShards, Math.ceil(count / perShard));
  const shards = Array.from({ length: total }, (_, index) => index + 1);
  return { count, total, shards };
}
