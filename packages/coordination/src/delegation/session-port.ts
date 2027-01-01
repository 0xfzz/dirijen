/**
 * The delegation session port over `@dirijen/runtime`.
 */

import { type Dirijen, errorMessage, type StreamItem } from '@dirijen/protocol';
import type { DelegationSessionPort } from './types.ts';

/** Events after which a delegated turn may have moved. Deltas are left out on purpose. */
const SIGNAL_TYPES: ReadonlySet<string> = new Set([
  'session.state',
  'session.closed',
  'session.deleted',
  'prompt.submitted',
  'attention.answered',
  'attention.expired',
  'turn.completed',
  'error',
]);

export interface RuntimeDelegationPortOptions {
  readonly dirijen: Dirijen | undefined;
  /** The host's own notion of an archived chat. */
  readonly isArchived?: (sessionId: string) => boolean | Promise<boolean>;
  readonly warn?: (message: string) => void;
}

/** Which session a stream item may have moved; `undefined` when it cannot matter. */
function signalledSession(item: StreamItem): string | null | undefined {
  if (item.stream === 'runtime' && item.event.type === 'stream.lagged') return null;
  if (!SIGNAL_TYPES.has(item.event.type)) return undefined;
  return item.sessionId ?? undefined;
}

export function createRuntimeDelegationPort(opts: RuntimeDelegationPortOptions): DelegationSessionPort {
  const { dirijen } = opts;
  const warn = opts.warn ?? ((message: string) => console.warn(message));
  const runtime = (): Dirijen => {
    if (dirijen === undefined) throw new Error('delegation needs a runtime');
    return dirijen;
  };

  return {
    async snapshot(sessionId) {
      if (dirijen === undefined) return null;
      const session = await dirijen.sessions.get(sessionId).catch(() => null);
      if (session === null) return null;
      return {
        running: session.state === 'starting' || session.state === 'working' || session.state === 'blocked',
        blocked: session.state === 'blocked',
        asking: session.pendingAttention.length > 0,
        archived: (await opts.isArchived?.(sessionId)) === true,
        title: session.title ?? null,
      };
    },
    lastSeq: (sessionId) => runtime().events.lastSeq(sessionId),
    history: (sessionId, since) => runtime().events.history({ sessionId, since }),
    async prompt(sessionId, text, promptOpts) {
      const turn = await runtime().sessions.prompt(sessionId, text, {
        await: false,
        clientRequestId: promptOpts.requestId,
        ...(promptOpts.contextSessionId !== undefined
          ? { context: [{ sessionId: promptOpts.contextSessionId }] }
          : {}),
      });
      return { turnId: turn.id };
    },
    interrupt: (sessionId) => runtime().sessions.interrupt(sessionId),
    subscribe(onChange) {
      if (dirijen === undefined) return async () => undefined;
      const iterator = dirijen.events.subscribe()[Symbol.asyncIterator]();
      let stopped = false;
      const pump = async (): Promise<void> => {
        for (let next = await iterator.next(); !stopped && next.done !== true; next = await iterator.next()) {
          const sessionId = signalledSession(next.value);
          if (sessionId !== undefined) onChange(sessionId);
        }
      };
      pump().catch((error: unknown) => {
        if (!stopped) warn(`[coordination] delegation event stream failed: ${errorMessage(error)}`);
      });
      return async () => {
        stopped = true;
        // Not awaited: the runtime's iterator only finishes once its pending read does.
        void iterator.return?.().catch(() => undefined);
      };
    },
  };
}
