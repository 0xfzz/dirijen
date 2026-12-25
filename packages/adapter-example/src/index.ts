/**
 * A third-party adapter — written OUTSIDE `core`, as a separate package.
 *
 * This file is the proof that the adapter contract is a real boundary: every
 * external import comes from `@dirijen/protocol/adapter` (a published package
 * name), not from a relative path into core's source. If core ever needed a
 * special internal hook for one wrapper, this file would fail to compile.
 *
 * It also demonstrates the "bring your own protocol" case: this harness speaks
 * NDJSON over stdio, so the adapter implements `run()` directly rather than
 * describing itself in TOML.
 */
import {
  type AdapterLaunchOptions,
  type AgentEvent,
  CONTRACT_VERSION,
  defineAdapter,
  type RunOptions,
  withLaunchEnv,
} from '@dirijen/protocol/adapter';
import { EXAMPLE_DESCRIPTOR } from './descriptor.ts';

export { EXAMPLE_DESCRIPTOR } from './descriptor.ts';

export interface ExampleOptions {
  /** Defaults to `example-agent`. */
  binary?: string;
  /** Extra argv after the binary. */
  argv?: string[];
}

/**
 * A complete T2 adapter, with no access to core's internals — only the port.
 * Its manifest (`dirijen.adapter.json`) mirrors `EXAMPLE_DESCRIPTOR`.
 */
export function createExampleAdapter(options: ExampleOptions = {}) {
  const binary = options.binary ?? EXAMPLE_DESCRIPTOR.binary;
  const extra = options.argv ?? [];

  return defineAdapter({
    id: EXAMPLE_DESCRIPTOR.id,
    name: EXAMPLE_DESCRIPTOR.adapterName,
    description: EXAMPLE_DESCRIPTOR.description,
    homepage: EXAMPLE_DESCRIPTOR.homepage,
    tier: EXAMPLE_DESCRIPTOR.tier,
    auth: {
      allowed: [...EXAMPLE_DESCRIPTOR.auth.allowed],
      orchestratorConsumerOAuth: EXAMPLE_DESCRIPTOR.auth.orchestratorConsumerOAuth,
      requiresUnmodifiedBinary: EXAMPLE_DESCRIPTOR.auth.requiresUnmodifiedBinary,
    },
    capabilities: { streaming: true, resume: true },

    async probe() {
      return {
        installed: true,
        binary,
        version: EXAMPLE_DESCRIPTOR.version,
        auth: { state: 'unknown' },
      };
    },

    async *run(opts: RunOptions): AsyncIterable<AgentEvent> {
      // An adapter author never touches a transport: they spawn, or they don't.
      // Here we do NOT spawn, so the example is deterministic and dependency-free;
      // a real adapter would spawn a child process through the context and parse lines.
      const prompt = opts.prompt;
      yield {
        type: 'session.started',
        sessionId: opts.resume ?? EXAMPLE_DESCRIPTOR.defaultSessionId,
        cwd: opts.cwd,
      };
      yield { type: 'text.delta', text: `[${binary}${extra.length ? ` ${extra.join(' ')}` : ''}] ${prompt}` };
      yield { type: 'usage', ...EXAMPLE_DESCRIPTOR.usage };
      yield { type: 'turn.completed', stopReason: 'end_turn' };
    },
  });
}

/** What a host would register. */
export const exampleAdapter = createExampleAdapter();

/**
 * The BYOH entry point every adapter package implements.
 *
 * `binary`/`extraArgs` are the neutral launch settings a host exposes; a real
 * wrapper declares anything harness-specific in its `dirijen.adapter.json`
 * `settingsSchema` and accepts those keys in the same options object.
 */
export function createAdapter(options: AdapterLaunchOptions = {}): ReturnType<typeof defineAdapter> {
  const adapter = createExampleAdapter({
    ...(options.binary === undefined ? {} : { binary: options.binary }),
    ...(options.extraArgs === undefined ? {} : { argv: options.extraArgs }),
  });
  return withLaunchEnv(adapter, options.env);
}

/** Exposed so a test can assert the contract version this adapter was built for. */
export { CONTRACT_VERSION };

/** The wrapper convention: the default export is what `--adapter` loads. */
export default exampleAdapter;
