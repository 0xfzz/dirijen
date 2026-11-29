/**
 * What a one-turn run and a long-lived session share: reading frames off stdout,
 * and turning a `session/prompt` reply into the end of the turn.
 */
import type { AgentEvent } from '@dirijen/core/adapter';
import { asRecord, type RpcMessage } from './protocol.ts';

/** Parse each stdout line as a frame and hand it on; a torn or foreign line is skipped. */
export async function pump(
  lines: AsyncIterable<string>,
  handle: (message: RpcMessage) => Promise<void>,
): Promise<void> {
  for await (const line of lines) {
    if (!line.trim()) continue;
    let message: RpcMessage;
    try {
      message = JSON.parse(line) as RpcMessage;
    } catch {
      continue;
    }
    await handle(message);
  }
}

const count = (value: unknown): number | undefined => (typeof value === 'number' ? value : undefined);

/**
 * The events that end a turn, from the reply to its `session/prompt`.
 *
 * A JSON-RPC error is a failed turn, never a clean stop: reading it as `end_turn`
 * would report a failure as success.
 */
export function turnEndEvents(reply: RpcMessage): AgentEvent[] {
  if (reply.error !== undefined) {
    const message = String(asRecord(reply.error)?.message ?? JSON.stringify(reply.error));
    return [
      { type: 'error', message: `the harness failed the turn: ${message}`, fatal: true },
      { type: 'turn.completed', stopReason: 'error' },
    ];
  }
  const body = asRecord(reply.result);
  const usage = asRecord(body?.usage);
  return [
    {
      type: 'turn.completed',
      stopReason: String(body?.stopReason ?? 'end_turn'),
      usage: usage
        ? {
            inputTokens: count(usage.inputTokens),
            outputTokens: count(usage.outputTokens),
            cachedInputTokens: count(usage.cachedReadTokens),
          }
        : undefined,
    },
  ];
}
