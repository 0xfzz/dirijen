/**
 * Self-contained synthetic adapter fixture for `@dirijen/runtime` boundary tests.
 *
 * It imports only the published adapter port, proving a third-party harness can
 * live outside core without this built-in package depending on a concrete
 * adapter package in the workspace.
 */
import {
  type AdapterLaunchOptions,
  type AgentEvent,
  CONTRACT_VERSION,
  defineAdapter,
  type RunOptions,
  withLaunchEnv,
} from '@dirijen/protocol/adapter';

export interface SyntheticAdapterOptions {
  binary?: string;
  argv?: string[];
}

export function createSyntheticAdapter(options: SyntheticAdapterOptions = {}) {
  const binary = options.binary ?? 'synthetic-agent';
  const extra = options.argv ?? [];

  return defineAdapter({
    id: 'synthetic-example',
    name: 'Synthetic Example Harness',
    homepage: 'https://example.com',
    tier: 'T2',
    auth: {
      allowed: ['none'],
      orchestratorConsumerOAuth: 'allowed',
      requiresUnmodifiedBinary: false,
    },
    capabilities: { streaming: true, resume: true },

    async probe() {
      return { installed: true, binary, version: '0.0.1', auth: { state: 'unknown' } };
    },

    async *run(opts: RunOptions): AsyncIterable<AgentEvent> {
      const prompt = opts.prompt;
      yield { type: 'session.started', sessionId: opts.resume ?? 'synthetic-session', cwd: opts.cwd };
      yield {
        type: 'text.delta',
        text: `[${binary}${extra.length ? ` ${extra.join(' ')}` : ''}] ${prompt}`,
      };
      yield { type: 'usage', inputTokens: 3, outputTokens: 2 };
      yield { type: 'turn.completed', stopReason: 'end_turn' };
    },
  });
}

export const syntheticAdapter = createSyntheticAdapter();

export function createAdapter(options: AdapterLaunchOptions = {}): ReturnType<typeof defineAdapter> {
  return withLaunchEnv(
    createSyntheticAdapter({
      ...(options.binary === undefined ? {} : { binary: options.binary }),
      ...(options.extraArgs === undefined ? {} : { argv: options.extraArgs }),
    }),
    options.env,
  );
}

export { CONTRACT_VERSION };

export default syntheticAdapter;
