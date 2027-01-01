import type { Model } from '@dirijen/web-sdk';
import type { AdapterApi } from '@dirijen/web-sdk/client';
import { useEffect, useState } from 'react';
import { modelLabel } from '../lib/live-values.ts';
import { useOptionalApp } from './app-context.tsx';

type CatalogueClient = Pick<AdapterApi, 'adapterModels'>;

const requests = new WeakMap<CatalogueClient, Map<string, Promise<readonly Model[]>>>();

function requestCatalogue(client: CatalogueClient, adapterId: string): Promise<readonly Model[]> {
  const byAdapter = requests.get(client) ?? new Map<string, Promise<readonly Model[]>>();
  requests.set(client, byAdapter);
  let request = byAdapter.get(adapterId);
  if (request === undefined) {
    request = client.adapterModels(adapterId);
    byAdapter.set(adapterId, request);
    // A failed listing is retried by the next caller rather than remembered.
    request.catch(() => byAdapter.delete(adapterId));
  }
  return request;
}

/**
 * A harness's model catalogue for the places that only name a model: one request per
 * adapter, shared by every row that asks. Pickers that can refresh use `useModelsList`.
 */
export function useModelCatalogue(adapterId: string | undefined): readonly Model[] | undefined {
  const client = useOptionalApp()?.client;
  const [loaded, setLoaded] = useState<{ adapterId: string; models: readonly Model[] }>();

  useEffect(() => {
    if (client === undefined || adapterId === undefined) return;
    let live = true;
    requestCatalogue(client, adapterId).then(
      (models) => {
        if (live) setLoaded({ adapterId, models });
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [adapterId, client]);

  return loaded !== undefined && loaded.adapterId === adapterId ? loaded.models : undefined;
}

/** One model id by the display name its harness sends; `null` when there is no id. */
export function useModelName(adapterId: string | undefined, id: string | undefined): string | null {
  const models = useModelCatalogue(id === undefined ? undefined : adapterId);
  return id === undefined ? null : modelLabel(models, id);
}
