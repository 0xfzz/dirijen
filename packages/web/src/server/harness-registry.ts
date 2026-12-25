/**
 * Pluggable harness provider registry for `@dirijen/web`.
 *
 * Keeps harness wiring open to extension (`StartOptions.providers`) without
 * editing `server.ts` whenever new agent adapters or specs are added. Providers
 * are explicit host inputs; concrete wrapper packages are discovered rather than
 * imported here.
 */

import type { AdapterSpec } from '@dirijen/exec';
import type { AgentAdapter } from '@dirijen/protocol';
import type { PluginHarnessAdapterSpec, PluginHarnessProvider } from '@dirijen/web-sdk/server';

export interface HarnessBundle {
  readonly adapters: AgentAdapter[];
  readonly adapterSpecs: AdapterSpec[];
}

/** Host providers share one structural contract with plugin providers. */
export type HarnessProvider = PluginHarnessProvider;

/**
 * NOTE: there is deliberately no `createDefaultHarnessProviders()` here any more.
 *
 * It used to statically import concrete wrapper packages and construct them
 * with no options, which made "bring your own harness" impossible to boot
 * without them and forced a restart to change one. Installed/workspace wrappers
 * are now DISCOVERED by `harnesses/discovery.ts` like any other package, so this
 * module keeps only the provider types an embedding host passes explicitly
 * (`StartOptions.providers`).
 */

function hasExecShape(spec: PluginHarnessAdapterSpec): spec is PluginHarnessAdapterSpec & AdapterSpec {
  return (
    typeof spec.id === 'string' &&
    typeof spec.launch === 'object' &&
    spec.launch !== null &&
    Array.isArray(spec.rules)
  );
}

export async function resolveHarnessProviders(providers: readonly HarnessProvider[]): Promise<HarnessBundle> {
  const adapters: AgentAdapter[] = [];
  const adapterSpecs: AdapterSpec[] = [];

  for (const provider of providers) {
    if (provider.createAdapters) {
      adapters.push(...(await provider.createAdapters()));
    }
    if (provider.createAdapterSpecs) {
      for (const spec of await provider.createAdapterSpecs()) {
        if (!hasExecShape(spec)) {
          throw new Error(`harness provider '${provider.id}' returned an invalid adapter spec`);
        }
        adapterSpecs.push(spec);
      }
    }
  }

  return { adapters, adapterSpecs };
}
