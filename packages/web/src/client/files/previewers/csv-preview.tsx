import { SpinnerGap } from '@phosphor-icons/react';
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
        <div
          className="flex min-h-0 flex-1 items-center justify-center gap-2 overflow-auto overscroll-x-contain p-6 text-ui-sm text-muted-foreground"
          data-no-swipe="true"
          data-ui="csv-preview-loading"
        >
          <SpinnerGap size={16} className="animate-spin" aria-hidden="true" />
          <span>Loading CSV viewer…</span>
        </div>
      }
    >
      <CsvPreviewLazy {...props} />
    </Suspense>
  );
}
