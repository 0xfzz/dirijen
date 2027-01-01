/**
 * Leaf tagged errors for plugin boot lifecycle isolation.
 *
 * Plugin modules are third-party code: failures and hangs are expected boundary
 * conditions, so they are represented explicitly and quarantined per plugin.
 */

import * as Data from 'effect/Data';

export type PluginBootHook = 'load' | 'onLoad' | 'onStart';

export class PluginBootTimeoutError extends Data.TaggedError('PluginBootTimeoutError')<{
  readonly pluginId: string;
  readonly hook: PluginBootHook;
  readonly timeoutMs: number;
  readonly message: string;
}> {}

export class PluginBootHookError extends Data.TaggedError('PluginBootHookError')<{
  readonly pluginId: string;
  readonly hook: PluginBootHook;
  readonly cause: unknown;
  readonly message: string;
}> {}

export type PluginBootFailure = PluginBootTimeoutError | PluginBootHookError;
