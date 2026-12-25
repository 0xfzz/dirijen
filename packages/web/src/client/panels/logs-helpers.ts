/**
 * Log-panel utilities. The reusable capped-stream, WeakMap JSON cache, event
 * summary, and clock helpers live in `lib/stream-helpers.ts`; this module keeps
 * the log-specific option tables/level tones and re-exports the generic helpers
 * for existing log-panel imports.
 */
import type { LogLevel, LogSource } from '@dirijen/web-sdk';
import { DEFAULT_CAPPED_STREAM_ITEMS } from '../lib/stream-helpers.ts';

export {
  appendCapped,
  type CappedStream,
  type CappedStreamOptions,
  type CappedStreamSource,
  DEFAULT_CAPPED_STREAM_ITEMS,
  formatClock,
  formatEventSummary,
  stringifyCached,
  stringifyWeakCached,
  useCappedStream,
} from '../lib/stream-helpers.ts';

export const MAX_LOG_DISPLAY_ITEMS = DEFAULT_CAPPED_STREAM_ITEMS;

export const LOG_LEVEL_OPTIONS = ['all', 'debug', 'info', 'warn', 'error'] as const satisfies readonly (
  | 'all'
  | LogLevel
)[];
export const LOG_SOURCE_OPTIONS = ['all', 'core', 'web'] as const satisfies readonly ('all' | LogSource)[];

export function levelVariant(
  level: LogLevel,
): 'outline' | 'secondary' | 'warning-subtle' | 'destructive-subtle' {
  switch (level) {
    case 'error':
      return 'destructive-subtle';
    case 'warn':
      return 'warning-subtle';
    case 'info':
      return 'secondary';
    case 'debug':
      return 'outline';
  }
}
