/**
 * Shared `/api/info` payload builder so `/api/bootstrap` and `/api/info`
 * cannot drift in their server facts.
 */

import { CONTRACT_VERSION } from '@dirijen/platform/config';
import { decorateAdapterInfo } from '../client-state.ts';
import type { WireServices } from '../router.ts';

type AdapterInfo = Awaited<ReturnType<WireServices['dirijen']['adapters']['list']>>[number];

export interface ServerInfoServices {
  readonly version: WireServices['version'];
  readonly startedAt: WireServices['startedAt'];
  readonly cwd: WireServices['cwd'];
  readonly defaultAttentionTimeoutMs: WireServices['defaultAttentionTimeoutMs'];
  readonly harnesses?: WireServices['harnesses'];
}

export function buildServerInfo(adapterInfos: readonly AdapterInfo[], services: ServerInfoServices) {
  const { version, startedAt, cwd, defaultAttentionTimeoutMs, harnesses } = services;
  const adapters = adapterInfos.map((info) => {
    const decorated = decorateAdapterInfo(info);
    return harnesses === undefined ? decorated : harnesses.decorate(decorated);
  });
  return {
    name: '@dirijen/web',
    version,
    contractVersion: CONTRACT_VERSION,
    startedAt,
    cwd,
    attentionTimeoutMs: defaultAttentionTimeoutMs,
    /** Deprecated name of `attentionTimeoutMs`, kept for older clients. */
    turnTimeoutMs: defaultAttentionTimeoutMs,
    adapters,
  };
}
