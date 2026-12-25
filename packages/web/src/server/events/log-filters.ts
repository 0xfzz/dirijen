/**
 * Query filter parsing/schema validation for `/api/logs` and `/api/logs/stream`.
 */

import type { LogLevel, LogSource } from '@dirijen/web-sdk';
import { HttpError } from '../http.ts';
import { parseOptionalIntQuery } from '../router.ts';

const VALID_LOG_LEVELS = new Set<LogLevel>(['debug', 'info', 'warn', 'error']);
const PLUGIN_LOG_SOURCE_RE = /^plugin:[a-z0-9][a-z0-9-]*$/;

function isValidLogSource(value: string): value is LogSource {
  return value === 'web' || value === 'core' || PLUGIN_LOG_SOURCE_RE.test(value);
}

export function parseLogFilters(query: Record<string, string | undefined>): {
  afterId?: number;
  level?: LogLevel;
  source?: LogSource;
  limit?: number;
} {
  const afterId = parseOptionalIntQuery(query['afterId'], 'afterId');
  const limit = parseOptionalIntQuery(query['limit'], 'limit');

  let level: LogLevel | undefined;
  if (query['level'] !== undefined && query['level'] !== '') {
    if (!VALID_LOG_LEVELS.has(query['level'] as LogLevel)) {
      throw new HttpError(400, 'INVALID_QUERY', `invalid log level '${query['level']}'`);
    }
    level = query['level'] as LogLevel;
  }

  let source: LogSource | undefined;
  if (query['source'] !== undefined && query['source'] !== '') {
    if (!isValidLogSource(query['source'])) {
      throw new HttpError(400, 'INVALID_QUERY', `invalid log source '${query['source']}'`);
    }
    source = query['source'] as LogSource;
  }

  return {
    ...(afterId !== undefined ? { afterId } : {}),
    ...(level !== undefined ? { level } : {}),
    ...(source !== undefined ? { source } : {}),
    ...(limit !== undefined ? { limit } : {}),
  };
}
