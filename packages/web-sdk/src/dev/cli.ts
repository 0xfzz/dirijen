import { basename, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildPlugin } from './bundler.ts';
import { pluginBuildOutcome } from './plugin-build-policy.ts';

export interface RunPluginBuildOptions {
  readonly root?: string | undefined;
  readonly label?: string | undefined;
  readonly outDir?: string | undefined;
}

/**
 * Build a plugin from its `build.mjs` entrypoint with shared logging/exit
 * behavior. The plugin root defaults to the directory containing the entry.
 */
export async function runPluginBuild(
  entryUrl: string | URL = import.meta.url,
  options: RunPluginBuildOptions = {},
): Promise<void> {
  const root = options.root ?? resolve(dirname(fileURLToPath(entryUrl)));
  const label = options.label ?? basename(root);
  const result = await buildPlugin({
    root,
    ...(options.outDir !== undefined ? { outDir: options.outDir } : {}),
  });
  const outcome = pluginBuildOutcome(result, label);
  if (!outcome.ok) {
    console.error(outcome.error);
    process.exit(1);
  }
  console.log(outcome.message);
}
