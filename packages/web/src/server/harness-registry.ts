/**
 * Pluggable harness provider registry for `@dirijen/web`.
 *
 * Keeps harness wiring open to extension (`StartOptions.providers`) without
 * editing `server.ts` whenever new agent adapters or specs are added. The
 * built-in providers are loaded on demand, so a caller that supplies its own
 * providers never pulls the concrete wrapper packages into the module graph.
 */

import type { AgentAdapter } from '@dirijen/core';
import type { AdapterSpec } from '@dirijen/exec';

export interface HarnessBundle {
  readonly adapters: AgentAdapter[];
  readonly adapterSpecs: AdapterSpec[];
}

export interface HarnessProvider {
  readonly id: string;
  createAdapters?(): Promise<readonly AgentAdapter[]> | readonly AgentAdapter[];
  createAdapterSpecs?(): Promise<readonly AdapterSpec[]> | readonly AdapterSpec[];
}

export async function createDefaultHarnessProviders(): Promise<readonly HarnessProvider[]> {
  const [
    { createAgyAdapter },
    { claudeSpec },
    { createCodexAppServer },
    { createOpencodeAdapter },
    { createPiAdapter },
  ] = await Promise.all([
    import('@dirijen/adapter-agy'),
    import('@dirijen/adapter-claude'),
    import('@dirijen/adapter-codex'),
    import('@dirijen/adapter-opencode'),
    import('@dirijen/adapter-pi'),
  ]);

  return [
    { id: 'agy', createAdapters: () => [createAgyAdapter()] },
    { id: 'codex', createAdapters: () => [createCodexAppServer()] },
    { id: 'opencode', createAdapters: () => [createOpencodeAdapter()] },
    { id: 'pi', createAdapters: () => [createPiAdapter()] },
    { id: 'claude', createAdapterSpecs: () => [claudeSpec] },
  ];
}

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
