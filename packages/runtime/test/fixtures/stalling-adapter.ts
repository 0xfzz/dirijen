/** A harness whose turns run until they are aborted; it records what it was asked to run. */
import {
  type AgentAdapter,
  type AgentEvent,
  defineAdapter,
  type RunOptions,
} from '@dirijen/protocol/adapter';

export function stallingAdapter(ran: string[] = []): AgentAdapter {
  return defineAdapter({
    id: 'stalling',
    name: 'Stalling Harness',
    tier: 'T1',
    probe: async () => ({ installed: false, reason: 'test double' }),
    capabilities: { streaming: true },
    attention: {
      structured: false,
      kinds: [],
      outcomes: [],
      persistence: 'none',
      policyBinding: false,
      policyIntercept: false,
    },
    onNoAnswer: 'deny',
    auth: { allowed: ['none'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
    async *run(opts: RunOptions): AsyncIterable<AgentEvent> {
      ran.push(opts.prompt);
      await new Promise<void>((resolve) => {
        opts.signal?.addEventListener('abort', () => resolve(), { once: true });
      });
      yield { type: 'turn.completed', stopReason: 'cancelled' };
    },
  });
}
