/**
 * Loads chronological native transcripts for recall when a harness supplies them.
 */
import { join } from 'node:path';
import type { AdapterCtx, AgentAdapter, Message, Session } from '@dirijen/protocol';
import type { Registry } from '../../registry.ts';

export interface NativeLoaderOptions {
  readonly ctx: AdapterCtx;
  readonly registry: Registry;
  readonly stateDir?: string;
  readonly env?: Record<string, string>;
}

export function createNativeLoader(
  opts: NativeLoaderOptions,
): (session: Session) => Promise<Message[] | undefined> {
  const { ctx, registry } = opts;
  return async (session) => {
    if (!session.nativeId) return undefined;
    let adapter: AgentAdapter;
    try {
      adapter = registry.get(session.adapterId);
    } catch {
      return undefined;
    }
    if (!adapter.readNativeHistory) return undefined;
    const artifactDir = opts.stateDir !== undefined ? join(opts.stateDir, 'recall-artifacts') : undefined;
    try {
      const all: Message[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < 20; page += 1) {
        const result = await adapter.readNativeHistory({
          nativeId: session.nativeId,
          cwd: session.cwd,
          ...(opts.env !== undefined ? { env: opts.env } : {}),
          ...(cursor !== undefined ? { cursor } : {}),
          limit: 200,
          ...(artifactDir !== undefined ? { artifactDir } : {}),
        });
        all.unshift(...result.messages);
        if (result.nextCursor === undefined || result.nextCursor === cursor) break;
        cursor = result.nextCursor;
      }
      return all.length > 0 ? all : undefined;
    } catch (error) {
      ctx.log.debug({
        msg: 'native transcript read for recall failed',
        sessionId: session.id,
        error: String(error),
      });
      return undefined;
    }
  };
}
