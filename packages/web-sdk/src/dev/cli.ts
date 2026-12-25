import { basename, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type BuildPluginOptions, type BuildPluginResult, buildPlugin } from './bundler.ts';
import { createConsoleLogger } from './logger.ts';
import { pluginBuildOutcome } from './plugin-build-policy.ts';
import type { DevLogger } from './ports.ts';

export interface RunPluginBuildOptions {
  readonly root?: string | undefined;
  readonly label?: string | undefined;
  readonly outDir?: string | undefined;
  /** Override log output (defaults to console). */
  readonly logger?: DevLogger | undefined;
  /** Override failure exit (defaults to `process.exit(1)`). */
  readonly exit?: ((code: number) => void) | undefined;
  /** Override the build call (primarily for unit tests). */
  readonly build?: ((options: BuildPluginOptions) => Promise<BuildPluginResult>) | undefined;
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
  const logger = options.logger ?? createConsoleLogger();
  const exit =
    options.exit ??
    ((code: number): void => {
      process.exit(code);
    });
  const build = options.build ?? buildPlugin;
  const result = await build({
    root,
    ...(options.outDir !== undefined ? { outDir: options.outDir } : {}),
  });
  const outcome = pluginBuildOutcome(result, label);
  if (!outcome.ok) {
    logger.error(outcome.error);
    exit(1);
    return;
  }
  logger.info(outcome.message);
}
