import type { LogEntry, LogLevel, LogSource, LogsResponse } from '../../contracts/index.ts';
import { type EventStream, type HttpTransport, query } from '../runtime/http-transport.ts';
import { logEntryDecoder, logsResponseDecoder } from '../runtime/wire-core-schemas.ts';
import { apiCall } from './call.ts';

export interface LogStreamOptions {
  afterId?: number;
  level?: LogLevel;
  source?: LogSource;
  limit?: number;
  onEntry?(entry: LogEntry): void;
  onError?(error: unknown, attempt: number): void;
  onOpen?(): void;
}

export interface LogsApi {
  logs(opts?: {
    afterId?: number;
    level?: LogLevel;
    source?: LogSource;
    limit?: number;
  }): Promise<LogsResponse>;
  logStream(opts?: LogStreamOptions): EventStream;
}

export function createLogsApi(transport: HttpTransport): LogsApi {
  return {
    logs: (opts = {}) =>
      apiCall(transport, {
        method: 'GET',
        path: '/api/logs',
        query: {
          afterId: opts.afterId,
          level: opts.level,
          source: opts.source,
          limit: opts.limit,
        },
        decode: logsResponseDecoder,
      }),
    logStream: (opts = {}) => {
      let firstAttempt = true;
      return transport.openSseStream<LogEntry>({
        decode: logEntryDecoder,
        buildUrl: (cursor) => {
          const isInitial = firstAttempt;
          firstAttempt = false;
          return `/api/logs/stream${query({
            afterId: cursor > 0 ? cursor : opts.afterId,
            level: opts.level,
            source: opts.source,
            limit: isInitial ? opts.limit : undefined,
          })}`;
        },
        cursorOf: (entry) => entry.id,
        onItem: opts.onEntry,
        onError: opts.onError,
        onOpen: opts.onOpen,
      });
    },
  };
}
