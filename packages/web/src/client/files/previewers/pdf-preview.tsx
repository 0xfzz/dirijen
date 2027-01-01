import { LoadingState } from '@dirijen/web-sdk/ui';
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
    <Suspense fallback={<LoadingState label="Loading PDF viewer…" data-ui="pdf-preview-loading" />}>
      <PdfPreviewLazy {...props} />
    </Suspense>
  );
}
