/**
 * Codex model window sizes from `$CODEX_HOME/models_cache.json`; `model/list`
 * does not carry them. The effective share matches what a turn reports.
 */
import { joinPath, num, obj, resolveConfigDir, str } from '@dirijen/harness-kit';
import { type AdapterCtx, parseJson } from '@dirijen/protocol/adapter';
import { codexDescriptor } from './descriptor.ts';

export function parseCodexModelWindows(raw: unknown): Map<string, number> {
  const windows = new Map<string, number>();
  const models = obj(raw)?.['models'];
  for (const item of Array.isArray(models) ? models : []) {
    const row = obj(item);
    const id = str(row?.['slug']);
    const size = num(row?.['context_window']);
    const percent = num(row?.['effective_context_window_percent']) ?? 100;
    if (id === undefined || size === undefined) continue;
    const effective = Math.floor((size * percent) / 100);
    if (effective > 0) windows.set(id, effective);
  }
  return windows;
}

export async function readCodexModelWindows(
  ctx: AdapterCtx,
  env?: Record<string, string>,
): Promise<Map<string, number>> {
  const home = resolveConfigDir({
    envVar: codexDescriptor.configDir.envVar,
    defaultSubpath: codexDescriptor.configDir.defaultSubpath,
    env: { ...ctx.env(), ...(env ?? {}) },
    homeDir: ctx.homeDir(),
  });
  return parseCodexModelWindows(
    parseJson(await ctx.fs.readFile(joinPath(home, 'models_cache.json'), 'utf8')),
  );
}
