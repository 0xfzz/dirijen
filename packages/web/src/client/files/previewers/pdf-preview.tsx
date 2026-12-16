import { SpinnerGap } from '@phosphor-icons/react';
import { lazy, Suspense } from 'react';
import type { FileRef } from './types.tsx';

const PdfPreviewLazy = lazy(() => import('./pdf-preview-lazy.tsx'));

export interface PdfPreviewProps {
  readonly file: FileRef;
  readonly url: string;
  readonly downloadUrl: string;
  readonly mentionLabel: string;
}

/**
 * Lazy-boundary PDF previewer. Keeps `pdfjs-dist` out of the eager boot bundle.
 */
export function PdfPreview(props: PdfPreviewProps) {
  return (
    <Suspense
      fallback={
        <div
          className="flex min-h-0 flex-1 items-center justify-center gap-2 p-6 text-ui-sm text-muted-foreground"
          data-ui="pdf-preview-loading"
        >
          <SpinnerGap size={16} className="animate-spin" aria-hidden="true" />
          <span>Loading PDF viewer…</span>
        </div>
      }
    >
      <PdfPreviewLazy {...props} />
    </Suspense>
  );
}
