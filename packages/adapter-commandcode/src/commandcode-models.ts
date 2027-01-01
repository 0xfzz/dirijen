/**
 * Command Code's model display names and window sizes from its cached catalog.
 *
 * `command-code --list-models` prints `<id>  <description>` — a description, not
 * the model's name. The CLI refreshes its model catalog while printing that
 * list (`~/.commandcode/cache/model-catalog/v1`), where each entry carries the
 * real display label (e.g. "DeepSeek V4.1 Flash (latest)") and
 * `context_length`. Read it opportunistically: a missing or unreadable cache
 * leaves the listed ids.
 */
import { join } from 'node:path';
import { num, obj, resolveHomeDir, str } from '@dirijen/harness-kit';
import { createCtx } from '@dirijen/platform';
import { type AdapterCtx, type AgentAdapter, type Model, parseJson } from '@dirijen/protocol/adapter';
import { COMMAND_CODE_DESCRIPTOR } from './descriptor.ts';

export function commandCodeModelCatalogRoot(env?: Record<string, string>, homeDir?: string): string {
  return join(
    resolveHomeDir(env, homeDir),
    COMMAND_CODE_DESCRIPTOR.paths.homeDir,
    ...COMMAND_CODE_DESCRIPTOR.paths.cacheSegments,
  );
}

export interface CommandCodeCatalogEntry {
  readonly name?: string | undefined;
  readonly contextWindow?: number | undefined;
}

/** One row and the ids it answers to; `undefined` when it says nothing usable. */
function catalogRow(item: unknown): { keys: string[]; entry: CommandCodeCatalogEntry } | undefined {
  const row = obj(item);
  const id = str(row?.['id']);
  if (row === undefined || id === undefined) return undefined;
  const display = obj(row['display']);
  const name = str(display?.['label']) ?? str(display?.['name']) ?? str(row['name']);
  const size = num(row['context_length']);
  const contextWindow = size !== undefined && size > 0 ? size : undefined;
  if (name === undefined && contextWindow === undefined) return undefined;
  const aliases = Array.isArray(row['aliases']) ? row['aliases'] : [];
  const keys = [id, ...aliases.map((alias) => str(alias))].filter(
    (key): key is string => key !== undefined && key !== '',
  );
  return { keys, entry: { name, contextWindow } };
}

/** Catalogue rows by lower-cased id and alias. */
export function parseCommandCodeCatalog(raw: unknown): Map<string, CommandCodeCatalogEntry> {
  const entries = new Map<string, CommandCodeCatalogEntry>();
  const file = obj(raw);
  if (!file) return entries;
  const data = (obj(file['body']) ?? file)['data'];
  if (!Array.isArray(data)) return entries;
  for (const item of data) {
    const parsed = catalogRow(item);
    for (const key of parsed?.keys ?? []) {
      if (parsed) entries.set(key.toLowerCase(), parsed.entry);
    }
  }
  return entries;
}

export function parseCommandCodeCatalogNames(raw: unknown): Map<string, string> {
  return namesOf(parseCommandCodeCatalog(raw));
}

/** Every cached catalogue merged, the newest winning. */
export async function readCommandCodeCatalog(
  env?: Record<string, string>,
  ctx?: AdapterCtx,
): Promise<Map<string, CommandCodeCatalogEntry>> {
  const runtime = ctx ?? createCtx({ quiet: true });
  const root = commandCodeModelCatalogRoot(env, runtime.homeDir());
  const entries = await runtime.fs.readdir(root, { withFileTypes: true }).catch(() => []);
  const files = entries
    .filter((entry) => entry.isFile() && entry.name.startsWith('catalog-') && entry.name.endsWith('.json'))
    .map((entry) => entry.name);

  const catalogs: Array<{ fetchedAt: number; rows: Map<string, CommandCodeCatalogEntry> }> = [];
  for (const file of files) {
    try {
      const parsed = parseJson(await runtime.fs.readFile(join(root, file), 'utf8'));
      const rows = parseCommandCodeCatalog(parsed);
      catalogs.push({ fetchedAt: num(obj(parsed)?.['fetchedAt']) ?? 0, rows });
    } catch {}
  }
  catalogs.sort((a, b) => a.fetchedAt - b.fetchedAt);
  const merged = new Map<string, CommandCodeCatalogEntry>();
  for (const { rows } of catalogs) {
    for (const [key, row] of rows) {
      const older = merged.get(key);
      merged.set(key, {
        name: row.name ?? older?.name,
        contextWindow: row.contextWindow ?? older?.contextWindow,
      });
    }
  }
  return merged;
}

const namesOf = (catalog: ReadonlyMap<string, CommandCodeCatalogEntry>): Map<string, string> =>
  new Map(
    [...catalog].flatMap(([id, entry]) => (entry.name === undefined ? [] : [[id, entry.name] as const])),
  );

export async function readCommandCodeCatalogNames(
  env?: Record<string, string>,
  ctx?: AdapterCtx,
): Promise<Map<string, string>> {
  return namesOf(await readCommandCodeCatalog(env, ctx));
}

/** Add the catalogue's display name and window to the listed ids. */
export function applyCommandCodeCatalog(
  models: Model[],
  catalog: ReadonlyMap<string, CommandCodeCatalogEntry>,
): Model[] {
  return models.map((model) => {
    const entry = catalog.get(model.id.toLowerCase());
    if (entry === undefined) return model;
    return {
      ...model,
      ...(entry.name === undefined ? {} : { name: entry.name }),
      ...(entry.contextWindow === undefined ? {} : { contextWindow: entry.contextWindow }),
    };
  });
}

export function applyCommandCodeCatalogNames(models: Model[], names: ReadonlyMap<string, string>): Model[] {
  return applyCommandCodeCatalog(models, new Map([...names].map(([id, name]) => [id, { name }])));
}

export function withCommandCodeCatalogNames(adapter: AgentAdapter, ctx?: AdapterCtx): AgentAdapter {
  const listed = adapter.models;
  if (!listed) return adapter;
  return {
    ...adapter,
    models: async (env) => {
      const models = await listed(env);
      if (models.length === 0) return models;
      return applyCommandCodeCatalog(models, await readCommandCodeCatalog(env, ctx));
    },
  };
}
