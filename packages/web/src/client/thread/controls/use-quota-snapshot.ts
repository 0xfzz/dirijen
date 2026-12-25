import type { QuotaWindow } from '@dirijen/web-sdk';
import type { AdapterApi } from '@dirijen/web-sdk/client';
import { describeError } from '@dirijen/web-sdk/client';
import { useAsyncResource } from '@dirijen/web-sdk/client/hooks';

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
  const enabled = open && client !== undefined && adapterId !== undefined && adapterId.trim() !== '';
  const queryClient = enabled ? client : undefined;
  const queryAdapterId = enabled ? adapterId : undefined;
  const resource = useAsyncResource<QuotaWindow[]>({
    enabled,
    deps: [adapterId, client],
    initialData: undefined,
    resetOnLoad: true,
    load: () => {
      if (queryClient === undefined || queryAdapterId === undefined) return Promise.resolve([]);
      return queryClient.adapterQuota(queryAdapterId);
    },
    formatError: (caught) => describeError(caught, 'Unable to load quota usage.'),
  });

  return { quota: resource.data, loading: resource.loading, error: resource.error, retry: resource.retry };
}
