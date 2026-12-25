/**
 * Per-turn/shell event channel router for a Pi RPC session.
 *
 * Each active turn or shell gets an isolated queue so a late frame from one
 * consumer cannot leak into another. Cancelling a channel detaches it
 * immediately, resolves its cancellation promise, and discards buffered events;
 * finishing normally hands late-arriving frames back to the next consumer via
 * the idle queue.
 */
import { createEventQueue, type EventQueue } from '@dirijen/harness-kit';
import type { AgentEvent, RunOptions } from '@dirijen/protocol/adapter';

export type PiChannelKind = 'turn' | 'shell';

export interface PiEventChannel {
  readonly kind: PiChannelKind;
  readonly queue: EventQueue<AgentEvent>;
  readonly attention: RunOptions['attention'] | undefined;
  /** Resolves when this channel is cancelled, racing readiness waits. */
  readonly cancellation: Promise<void>;
  isCancelled(): boolean;
}

export interface PiEventRouter {
  active(): PiEventChannel | null;
  open(kind: PiChannelKind, attention?: RunOptions['attention']): PiEventChannel;
  publish(event: AgentEvent): void;
  cancel(channel: PiEventChannel): void;
  finish(channel: PiEventChannel): void;
  /** Fail the active channel queue, or the idle queue when no channel is open. */
  fail(error: unknown): void;
}

export function createPiEventRouter(): PiEventRouter {
  const idleQueue = createEventQueue<AgentEvent>();
  const cancelHandlers = new WeakMap<PiEventChannel, () => void>();
  let activeChannel: PiEventChannel | null = null;

  const publish = (event: AgentEvent): void => {
    if (activeChannel !== null) activeChannel.queue.push(event);
    else idleQueue.push(event);
  };

  return {
    active: () => activeChannel,

    open(kind, attention) {
      if (activeChannel !== null) cancelHandlers.get(activeChannel)?.();
      let resolveCancellation: () => void = () => {};
      const cancellation = new Promise<void>((resolve) => {
        resolveCancellation = resolve;
      });
      let cancelled = false;
      const channel: PiEventChannel = {
        kind,
        queue: createEventQueue<AgentEvent>(),
        attention,
        cancellation,
        isCancelled: () => cancelled,
      };
      cancelHandlers.set(channel, () => {
        if (cancelled) return;
        cancelled = true;
        if (activeChannel === channel) activeChannel = null;
        resolveCancellation();
        channel.queue.close();
        while (channel.queue.shift() !== undefined) {
          // Discard events buffered for the abandoned turn.
        }
      });
      for (let ev = idleQueue.shift(); ev !== undefined; ev = idleQueue.shift()) {
        channel.queue.push(ev);
      }
      activeChannel = channel;
      return channel;
    },

    publish,

    cancel(channel) {
      cancelHandlers.get(channel)?.();
    },

    finish(channel) {
      if (channel.isCancelled()) return;
      if (activeChannel === channel) activeChannel = null;
      // Keep frames that landed just after turn.completed for the next
      // consumer, matching the old shared-queue behavior without letting old
      // turns leak into new ones.
      for (let ev = channel.queue.shift(); ev !== undefined; ev = channel.queue.shift()) {
        if (activeChannel !== null) activeChannel.queue.push(ev);
        else idleQueue.push(ev);
      }
      channel.queue.close();
    },

    fail(error) {
      if (activeChannel !== null) activeChannel.queue.fail(error);
      else idleQueue.fail(error);
    },
  };
}
