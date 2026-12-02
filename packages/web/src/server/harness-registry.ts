/**
 * Pluggable harness provider registry for `@dirijen/web`.
 *
 * Keeps harness wiring open to extension (`StartOptions.providers`) without
 * editing `server.ts` whenever new agent adapters or specs are added.
 */

import { createAgyAdapter } from '@dirijen/adapter-agy';
import { claudeSpec } from '@dirijen/adapter-claude';
import { createCodexAppServer } from '@dirijen/adapter-codex';
import { createOpencodeAdapter } from '@dirijen/adapter-opencode';
import { createPiAdapter } from '@dirijen/adapter-pi';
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

export function createDefaultHarnessProviders(): readonly HarnessProvider[] {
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
