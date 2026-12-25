/**
 * Codex's own record of a thread via `codex app-server` `thread/read`,
 * paged newest-first for `readNativeHistory`.
 */
import { pageNewestFirst } from '@dirijen/harness-kit';
import type { AdapterCtx, NativeHistoryPage, NativeHistoryRequest } from '@dirijen/protocol/adapter';
import { connect } from './app-server-session.ts';
import { messagesFromCodexThread } from './codex-history-pure.ts';

export { messagesFromCodexThread } from './codex-history-pure.ts';

/** Read a Codex thread's turns over `codex app-server` `thread/read` and page newest-first. */
export async function readCodexHistory(
  ctx: AdapterCtx,
  argv: string[],
  opts: NativeHistoryRequest,
): Promise<NativeHistoryPage> {
  if (!opts.nativeId.trim()) return { messages: [] };
  const rpc = await connect(ctx, argv, opts.cwd, opts.env);
  try {
    const result = await rpc.request<{ thread?: unknown }>('thread/read', {
      threadId: opts.nativeId,
      includeTurns: true,
    });
    return pageNewestFirst(messagesFromCodexThread(result.thread, opts.nativeId), opts.cursor, opts.limit);
  } finally {
    await rpc.close();
  }
}
