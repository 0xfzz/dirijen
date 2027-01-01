import { LoadingState } from '@dirijen/web-sdk/ui';
import { lazy, Suspense } from 'react';

const CsvPreviewLazy = lazy(() => import('./csv-preview-lazy.tsx'));

export interface CsvPreviewProps {
  readonly text: string;
  readonly filename: string;
  readonly mentionLabel: string;
}

/**
 * Lazy-boundary CSV previewer. Keeps `papaparse` out of the eager boot bundle.
 */
export function CsvPreview(props: CsvPreviewProps) {
  return (
    <Suspense
      fallback={
        <LoadingState
          label="Loading CSV viewer…"
          className="overflow-auto overscroll-x-contain"
          data-no-swipe="true"
          data-ui="csv-preview-loading"
        />
      }
    >
      <CsvPreviewLazy {...props} />
    </Suspense>
  );
}
