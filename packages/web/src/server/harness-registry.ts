/**
 * Pluggable harness provider registry for `@dirijen/web`.
 *
 * Keeps harness wiring open to extension (`StartOptions.providers`) without
 * editing `server.ts` whenever new agent adapters or specs are added. The
 * built-in providers are loaded on demand, so a caller that supplies its own
 * providers never pulls the concrete wrapper packages into the module graph.
 */

import type { AdapterSpec } from '@dirijen/exec';
import type { AgentAdapter } from '@dirijen/protocol';

export interface HarnessBundle {
  readonly adapters: AgentAdapter[];
  readonly adapterSpecs: AdapterSpec[];
}

export interface HarnessProvider {
  readonly id: string;
  createAdapters?(): Promise<readonly AgentAdapter[]> | readonly AgentAdapter[];
  createAdapterSpecs?(): Promise<readonly AdapterSpec[]> | readonly AdapterSpec[];
}

/**
 * NOTE: there is deliberately no `createDefaultHarnessProviders()` here any more.
 *
 * It statically imported the five wrapper packages and constructed them with no
 * options, which made "bring your own harness" impossible to boot without them
 * and forced a restart to change one. The shipped wrappers are now DISCOVERED by
 * `harnesses/discovery.ts` like any other package, so this module keeps only the
 * provider types an embedding host passes explicitly (`StartOptions.providers`).
 */

export async function resolveHarnessProviders(providers: readonly HarnessProvider[]): Promise<HarnessBundle> {
  const adapters: AgentAdapter[] = [];
  const adapterSpecs: AdapterSpec[] = [];

  for (const provider of providers) {
    if (provider.createAdapters) {
      adapters.push(...(await provider.createAdapters()));
    }
    if (provider.createAdapterSpecs) {
      adapterSpecs.push(...(await provider.createAdapterSpecs()));
    }
  }

  return { adapters, adapterSpecs };
}
