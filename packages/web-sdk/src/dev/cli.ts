import { basename, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildPlugin } from './bundler.ts';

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
  if (!result.ok) {
    console.error(result.error ?? `Failed to build ${label}`);
    process.exit(1);
  }
  console.log(`built ${label}:`, result.files.join(', '));
}
