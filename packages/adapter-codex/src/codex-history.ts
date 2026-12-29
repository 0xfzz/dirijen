/**
 * Codex's own record of a thread via `codex app-server` `thread/read`,
 * paged newest-first for `readNativeHistory`.
 */
import { pageNewestFirst } from '@dirijen/harness-kit';
import type { AdapterCtx, NativeHistoryPage, NativeHistoryRequest } from '@dirijen/protocol/adapter';
import { connect } from './app-server-session.ts';
import { messagesFromCodexThread } from './codex-history-pure.ts';
import { codexDescriptor } from './descriptor.ts';

export { messagesFromCodexThread } from './codex-history-pure.ts';

/** Read a Codex thread's turns over `codex app-server` `thread/read` and page newest-first. */
export async function readCodexHistory(
  ctx: AdapterCtx,
  argv: string[],
  opts: NativeHistoryRequest & { requestTimeoutMs?: number },
): Promise<NativeHistoryPage> {
  if (!opts.nativeId.trim()) return { messages: [] };
  const requestTimeoutMs = opts.requestTimeoutMs ?? codexDescriptor.timeouts.nativeHistoryMs;
  const rpc = await connect(ctx, argv, opts.cwd, opts.env, { requestTimeoutMs });
  try {
    const result = await rpc.request<{ thread?: unknown }>(
      'thread/read',
      {
        threadId: opts.nativeId,
        includeTurns: true,
      },
      { timeoutMs: requestTimeoutMs },
    );
    return pageNewestFirst(messagesFromCodexThread(result.thread, opts.nativeId), opts.cursor, opts.limit);
  } finally {
    await rpc.close();
  }
}
