import type { Model } from '@dirijen/web-sdk';
import type { AdapterApi } from '@dirijen/web-sdk/client';
import { useEffect, useState } from 'react';
import { type Refusal, refusalOf } from './refusal.tsx';

/** The harness model catalogue, shared by the model chip and the composer picker. */
export function useModelsList(
  client: Pick<AdapterApi, 'adapterModels'>,
  adapterId: string,
  listable: boolean,
) {
  const [models, setModels] = useState<Model[] | undefined>(undefined);
  const [listing, setListing] = useState(false);
  const [listRefusal, setListRefusal] = useState<Refusal | null>(null);
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    if (!listable) {
      setModels(undefined);
      return;
    }

    let live = true;
    setListing(true);
    void client
      .adapterModels(adapterId, { refresh: nonce > 0 })
      .then((list) => {
        if (!live) return;
        setModels(list);
        setListRefusal(null);
      })
      .catch((error: unknown) => {
        if (!live) return;
        setListRefusal(refusalOf(error));
      })
      .finally(() => {
        if (live) setListing(false);
      });

    return () => {
      live = false;
    };
  }, [adapterId, client, listable, nonce]);

  return {
    models,
    listing,
    listRefusal,
    refresh: () => setNonce((value) => value + 1),
  };
}
