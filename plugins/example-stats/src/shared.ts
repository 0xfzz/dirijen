import { parseComposerSlotContext } from '@dirijen/web-sdk';

export const PLUGIN_ID = 'example-stats';

/** Example plugin declares no user-facing settings; parity-tested with the manifest. */
export const EXAMPLE_STATS_SETTINGS_SPEC = {} as const;

export interface ExampleStatsSlotContext {
  readonly showStats?: boolean;
}

/** Decode the host's `composer.actions.right` payload through the shared decoder. */
export function readExampleStatsSlotContext(raw: unknown): ExampleStatsSlotContext {
  const context = parseComposerSlotContext(raw);
  return context.showStats !== undefined ? { showStats: context.showStats } : {};
}
