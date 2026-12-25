/**
 * Command Code's model display names from its cached model catalog.
 *
 * `command-code --list-models` prints `<id>  <description>` — a description, not
 * the model's name. The CLI refreshes its model catalog while printing that
 * list (`~/.commandcode/cache/model-catalog/v1`), where each entry carries the
 * real display label (e.g. "DeepSeek V4.1 Flash (latest)"). Read it
 * opportunistically: a missing or unreadable cache leaves the listed ids.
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

export function parseCommandCodeCatalogNames(raw: unknown): Map<string, string> {
  const names = new Map<string, string>();
  const file = obj(raw);
  if (!file) return names;
  const body = obj(file['body']) ?? file;
  const data = body['data'];
  if (!Array.isArray(data)) return names;

  for (const item of data) {
    const row = obj(item);
    if (!row) continue;
    const id = str(row['id']);
    const display = obj(row['display']);
    const name = str(display?.['label']) ?? str(display?.['name']) ?? str(row['name']);
    if (id === undefined || name === undefined) continue;
    names.set(id.toLowerCase(), name);
    const aliases = row['aliases'];
    if (!Array.isArray(aliases)) continue;
    for (const alias of aliases) {
      const aliasId = str(alias);
      if (aliasId !== undefined && aliasId !== '') names.set(aliasId.toLowerCase(), name);
    }
  }
  return names;
}

export async function readCommandCodeCatalogNames(
  env?: Record<string, string>,
  ctx?: AdapterCtx,
): Promise<Map<string, string>> {
  const runtime = ctx ?? createCtx({ quiet: true });
  const root = commandCodeModelCatalogRoot(env, runtime.homeDir());
  const entries = await runtime.fs.readdir(root, { withFileTypes: true }).catch(() => []);
  const files = entries
    .filter((entry) => entry.isFile() && entry.name.startsWith('catalog-') && entry.name.endsWith('.json'))
    .map((entry) => entry.name);
  if (files.length === 0) return new Map();

  const catalogs: Array<{ fetchedAt: number; names: Map<string, string> }> = [];
  for (const file of files) {
    try {
      const parsed = parseJson(await runtime.fs.readFile(join(root, file), 'utf8'));
      const names = parseCommandCodeCatalogNames(parsed);
      if (names.size === 0) continue;
      catalogs.push({ fetchedAt: num(obj(parsed)?.['fetchedAt']) ?? 0, names });
    } catch {}
  }
  catalogs.sort((a, b) => b.fetchedAt - a.fetchedAt);

  const merged = new Map<string, string>();
  for (const catalog of catalogs) {
    for (const [key, value] of catalog.names) if (!merged.has(key)) merged.set(key, value);
  }
  return merged;
}

export function applyCommandCodeCatalogNames(models: Model[], names: ReadonlyMap<string, string>): Model[] {
  if (models.length === 0 || names.size === 0) return models;
  return models.map((model) => {
    const name = names.get(model.id.toLowerCase());
    return name === undefined ? model : { ...model, name };
  });
}

export function withCommandCodeCatalogNames(adapter: AgentAdapter, ctx?: AdapterCtx): AgentAdapter {
  const listed = adapter.models;
  if (!listed) return adapter;
  return {
    ...adapter,
    models: async (env) => {
      const models = await listed(env);
      if (models.length === 0) return models;
      return applyCommandCodeCatalogNames(models, await readCommandCodeCatalogNames(env, ctx));
    },
  };
}
