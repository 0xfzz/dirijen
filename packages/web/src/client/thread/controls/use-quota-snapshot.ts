import type { QuotaWindow } from '@dirijen/web-sdk';
import type { AdapterApi } from '@dirijen/web-sdk/client';
import { useCallback, useEffect, useState } from 'react';

export interface QuotaSnapshot {
  readonly quota: QuotaWindow[] | undefined;
  readonly loading: boolean;
  readonly error: string | null;
  readonly retry: () => void;
}

/**
 * Shared live quota fetch for session details. The harness is asked only while
 * a hosting popover is open; each open (or retry) starts from a clean snapshot
 * so stale readings never masquerade as current.
 */
export function useQuotaSnapshot(
  client: Pick<AdapterApi, 'adapterQuota'> | undefined,
  adapterId: string | undefined,
  open: boolean,
): QuotaSnapshot {
  const [quota, setQuota] = useState<QuotaWindow[] | undefined>(undefined);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);

  useEffect(() => {
    void retryNonce;
    if (!open || client === undefined || adapterId === undefined || adapterId.trim() === '') {
      setLoading(false);
      return;
    }
    let live = true;
    setQuota(undefined);
    setError(null);
    setLoading(true);
    void client
      .adapterQuota(adapterId)
      .then((windows) => {
        if (live) {
          setQuota(windows);
          setError(null);
        }
      })
      .catch((caught: unknown) => {
        if (live) {
          setQuota(undefined);
          setError(caught instanceof Error ? caught.message : 'Unable to load quota usage.');
        }
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [adapterId, client, open, retryNonce]);

  const retry = useCallback(() => setRetryNonce((value) => value + 1), []);

  return { quota, loading, error, retry };
}
