/**
 * Claude model window sizes from the account's cached model catalogue
 * (`<config>/cache/model-catalog/*-cc.json`), which the CLI keeps current. The
 * window a turn reports still overrides it.
 */
import { joinPath, num, obj, resolveConfigDir, str } from '@dirijen/harness-kit';
import { type AdapterCtx, parseJson } from '@dirijen/protocol/adapter';
import { claudeDescriptor } from './descriptor.ts';

export function parseClaudeCatalogWindows(raw: unknown): Map<string, number> {
  const windows = new Map<string, number>();
  const models = obj(obj(obj(raw)?.['catalog'])?.['config'])?.['models'];
  for (const item of Array.isArray(models) ? models : []) {
    const id = str(obj(item)?.['id']);
    const size = num(obj(obj(item)?.['runtime'])?.['max_input_tokens']);
    if (id !== undefined && size !== undefined && size > 0) windows.set(id, size);
  }
  return windows;
}

export async function readClaudeModelWindows(
  ctx: AdapterCtx,
  env?: Record<string, string>,
): Promise<Map<string, number>> {
  const merged = { ...ctx.env(), ...(env ?? {}) };
  const configDir = resolveConfigDir({
    envVar: claudeDescriptor.configDir.envVar,
    defaultSubpath: claudeDescriptor.configDir.defaultSubpath,
    env: merged,
    homeDir: ctx.homeDir(),
  });
  const root = joinPath(configDir, 'cache', 'model-catalog');
  const entries = await ctx.fs.readdir(root, { withFileTypes: true }).catch(() => []);
  const catalogs: Array<{ fetchedAt: number; windows: Map<string, number> }> = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('-cc.json')) continue;
    const parsed = parseJson(await ctx.fs.readFile(joinPath(root, entry.name), 'utf8').catch(() => ''));
    catalogs.push({
      fetchedAt: num(obj(parsed)?.['fetchedAt']) ?? 0,
      windows: parseClaudeCatalogWindows(parsed),
    });
  }
  // Newest last, so it overwrites an older account's figure.
  catalogs.sort((a, b) => a.fetchedAt - b.fetchedAt);
  return new Map(catalogs.flatMap((catalog) => [...catalog.windows]));
}
