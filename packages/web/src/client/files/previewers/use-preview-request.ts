/**
 * Shared abortable request lifecycle for file previewers that decode a fetched
 * resource (archive/email/binary) instead of duplicating loading/error effects.
 */

import { describeError } from '@dirijen/web-sdk/client';
import { useEffect, useState } from 'react';

export interface PreviewRequestResult<T> {
  readonly data: T | null;
  readonly error: string | null;
}

export function usePreviewRequest<T>({
  deps,
  errorFallback,
  load,
}: {
  readonly deps: readonly unknown[];
  readonly errorFallback: string;
  readonly load: (signal: AbortSignal) => Promise<T>;
}): PreviewRequestResult<T> {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    setData(null);
    setError(null);
    void Promise.resolve()
      .then(() => load(controller.signal))
      .then((value) => {
        if (!controller.signal.aborted) setData(value);
      })
      .catch((caught: unknown) => {
        if (controller.signal.aborted) return;
        setError(describeError(caught, errorFallback));
      });
    return () => controller.abort();
    // Caller owns the request invalidation inputs.
    // biome-ignore lint/correctness/useExhaustiveDependencies: deps is the explicit invalidation list
  }, deps);

  return { data, error };
}
