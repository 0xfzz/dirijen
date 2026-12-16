import type { AdapterInfo } from '@dirijen/web-sdk';
import type { AdapterApi } from '@dirijen/web-sdk/client';
import { useCallback, useEffect, useState } from 'react';
import { type Refusal, refusalOf } from './refusal.tsx';

export type AdapterInfoClient = Pick<AdapterApi, 'adapter'>;

/** One-line probe/quota status for an adapter. */
export function adapterStatusText(adapter: Pick<AdapterInfo, 'probe' | 'quota'>): string {
  const quotaText = adapter.quota?.reportable ? 'quota reported live' : 'quota not reported';
  if (adapter.probe === null) return `probe unknown · ${quotaText}`;
  return adapter.probe.installed
    ? `installed · ${quotaText}`
    : `not installed${adapter.probe.reason !== '' ? ` — ${adapter.probe.reason}` : ''} · ${quotaText}`;
}

export interface AdapterInfoState {
  adapter: AdapterInfo | undefined;
  loading: boolean;
  refusal: Refusal | null;
  reload: () => void;
}

interface CacheEntry {
  value?: AdapterInfo;
  inflight?: Promise<AdapterInfo>;
}

const adapterCache = new WeakMap<AdapterInfoClient, Map<string, CacheEntry>>();

function cacheFor(client: AdapterInfoClient): Map<string, CacheEntry> {
  let map = adapterCache.get(client);
  if (map === undefined) {
    map = new Map();
    adapterCache.set(client, map);
  }
  return map;
}

function readAdapter(client: AdapterInfoClient, adapterId: string, force: boolean): Promise<AdapterInfo> {
  const map = cacheFor(client);
  const existing = map.get(adapterId);
  if (!force) {
    if (existing?.value !== undefined) return Promise.resolve(existing.value);
    if (existing?.inflight !== undefined) return existing.inflight;
  }

  const promise = client
    .adapter(adapterId)
    .then((info) => {
      map.set(adapterId, { value: info });
      return info;
    })
    .catch((error: unknown) => {
      if (map.get(adapterId)?.inflight === promise) map.delete(adapterId);
      throw error;
    });

  map.set(adapterId, { ...(existing?.value ? { value: existing.value } : {}), inflight: promise });
  return promise;
}

/**
 * What one harness declares, straight from `GET /api/adapters/:id` (shared and
 * deduplicated per `(client, adapterId)` across header, composer, and inspector).
 */
export function useAdapterInfo(client: AdapterInfoClient, adapterId: string | undefined): AdapterInfoState {
  const cached = adapterId === undefined ? undefined : cacheFor(client).get(adapterId)?.value;
  const [adapter, setAdapter] = useState<AdapterInfo | undefined>(cached);
  const [loading, setLoading] = useState(adapterId !== undefined && cached === undefined);
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    if (adapterId === undefined) {
      setAdapter(undefined);
      setLoading(false);
      setRefusal(null);
      return;
    }

    const force = nonce > 0;
    const hit = force ? undefined : cacheFor(client).get(adapterId)?.value;
    if (hit !== undefined) {
      setAdapter(hit);
      setLoading(false);
      setRefusal(null);
      return;
    }

    let live = true;
    setLoading(true);
    void readAdapter(client, adapterId, force)
      .then((info) => {
        if (!live) return;
        setAdapter(info);
        setRefusal(null);
      })
      .catch((error: unknown) => {
        if (!live) return;
        setRefusal(refusalOf(error));
      })
      .finally(() => {
        if (live) setLoading(false);
      });

    return () => {
      live = false;
    };
  }, [adapterId, client, nonce]);

  const reload = useCallback((): void => {
    setNonce((current) => current + 1);
  }, []);

  return { adapter, loading, refusal, reload };
}
