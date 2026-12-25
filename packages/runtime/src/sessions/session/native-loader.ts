/**
 * Loads chronological native transcripts for recall when a harness supplies them.
 */
import { join } from 'node:path';
import type { AdapterCtx, AgentAdapter, Message, Session } from '@dirijen/protocol';
import type { Registry } from '../../registry.ts';
import { loadNativeHistory } from './native-history.ts';

export interface NativeLoaderOptions {
  readonly ctx: AdapterCtx;
  readonly registry: Registry;
  readonly stateDir?: string;
  readonly env?: Record<string, string>;
  readonly nativeHistoryMaxPages?: number;
  readonly nativeHistoryPageLimit?: number;
}

export function createNativeLoader(
  opts: NativeLoaderOptions,
): (session: Session) => Promise<Message[] | undefined> {
  const { ctx, registry } = opts;
  return (session) =>
    loadNativeHistory(session, {
      log: ctx.log,
      getAdapter: (adapterId) => registry.get(adapterId) as AgentAdapter,
      ...(opts.stateDir !== undefined ? { artifactDir: join(opts.stateDir, 'recall-artifacts') } : {}),
      ...(opts.env !== undefined ? { env: opts.env } : {}),
      ...(opts.nativeHistoryMaxPages !== undefined ? { maxPages: opts.nativeHistoryMaxPages } : {}),
      ...(opts.nativeHistoryPageLimit !== undefined ? { pageLimit: opts.nativeHistoryPageLimit } : {}),
    });
}
