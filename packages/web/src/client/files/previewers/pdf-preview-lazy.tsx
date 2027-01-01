import { MENTION_LABEL_ATTRIBUTE } from '@dirijen/web-sdk';
import { describeError } from '@dirijen/web-sdk/client';
import { Button, LoadingState, PanelHeaderBar } from '@dirijen/web-sdk/ui';
import { ArrowSquareOut, FilePdf } from '@phosphor-icons/react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { openPdfDocument, type PdfDocument, type PdfRenderJob, type PdfTextSpan } from '@/lib/engines/pdf.ts';
import type { FileRef } from './types.tsx';
import { QuickLookPedestal } from './unsupported-preview.tsx';
import { useZoomScale, ZoomToolbarControls } from './zoom.tsx';

interface PdfPageCanvasProps {
  readonly doc: PdfDocument;
  readonly pageNumber: number;
  readonly scale: number;
  readonly scrollRoot: HTMLDivElement | null;
}

function PdfPageCanvas({ doc, pageNumber, scale, scrollRoot }: PdfPageCanvasProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [visible, setVisible] = useState(pageNumber <= 2);
  const [dimensions, setDimensions] = useState<{ width: number; height: number }>({
    width: 612 * scale,
    height: 792 * scale,
  });
  const [textSpans, setTextSpans] = useState<readonly PdfTextSpan[]>([]);

  useEffect(() => {
    const el = hostRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true);
        }
      },
      { root: scrollRoot, rootMargin: '300px 0px' },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [scrollRoot]);

  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    let renderTask: PdfRenderJob | null = null;

    void doc
      .getPage(pageNumber)
      .then(async (page) => {
        if (cancelled) return;
        const dpr = typeof window !== 'undefined' ? Math.min(window.devicePixelRatio || 1, 2) : 1;
        setDimensions(page.size(scale));

        const canvas = canvasRef.current;
        if (!canvas) return;
        renderTask = page.render(canvas, scale, dpr);
        if (!renderTask) return;
        await renderTask.promise;
        if (cancelled) return;

        const spans = await page.textSpans(scale);
        if (cancelled) return;
        setTextSpans(spans);
      })
      .catch(() => {
        // Ignore cancelled render tasks during rapid zoom or unmount.
      });

    return () => {
      cancelled = true;
      renderTask?.cancel();
    };
  }, [doc, pageNumber, scale, visible]);

  return (
    <div
      ref={hostRef}
      data-ui="pdf-page"
      data-page={pageNumber}
      style={{ width: dimensions.width, height: dimensions.height }}
      className="relative mx-auto overflow-hidden rounded-md border border-border bg-card shadow-elev-1"
    >
      <canvas ref={canvasRef} className="block h-full w-full" />
      <div className="pointer-events-auto absolute inset-0 select-text overflow-hidden">
        {textSpans.map((span) => (
          <span
            key={span.id}
            style={{
              left: span.left,
              top: span.top,
              fontSize: span.fontSize,
              lineHeight: 1,
            }}
            className="absolute whitespace-pre text-transparent selection:bg-accent/30"
          >
            {span.str}
          </span>
        ))}
      </div>
    </div>
  );
}

export interface PdfPreviewLazyProps {
  readonly file: FileRef;
  readonly url: string;
  readonly downloadUrl: string;
  readonly mentionLabel: string;
}

/**
 * Lazy-loaded `pdfjs-dist` canvas + selectable text-layer PDF viewer.
 */
export default function PdfPreviewLazy({ file, url, downloadUrl, mentionLabel }: PdfPreviewLazyProps) {
  const [doc, setDoc] = useState<PdfDocument | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [scrollRoot, setScrollRoot] = useState<HTMLDivElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const zoom = useZoomScale({ containerRef, minScale: 0.5, maxScale: 3, step: 0.25 });
  const { attachContainer, setScale } = zoom;
  const attachScrollRoot = useCallback(
    (node: HTMLDivElement | null) => {
      attachContainer(node);
      setScrollRoot(node);
    },
    [attachContainer],
  );
  const fittedDocRef = useRef<PdfDocument | null>(null);

  // Fit the first page to the available width on narrow phones/panels so the
  // initial view never forces horizontal panning line by line.
  useEffect(() => {
    if (doc === null || scrollRoot === null || fittedDocRef.current === doc) return;
    let cancelled = false;
    void doc.getPage(1).then((page) => {
      if (cancelled) return;
      const pageWidth = page.size(1).width;
      const available = Math.max(160, scrollRoot.clientWidth - 24);
      fittedDocRef.current = doc;
      if (pageWidth > 0 && available < pageWidth) {
        setScale(available / pageWidth);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [doc, scrollRoot, setScale]);

  useEffect(() => {
    let active = true;
    setDoc(null);
    setError(null);

    const loadingTask = openPdfDocument(url);

    void loadingTask.promise
      .then((loadedDoc) => {
        if (!active) {
          void loadedDoc.cleanup();
          return;
        }
        setDoc(loadedDoc);
      })
      .catch((err: unknown) => {
        if (!active) return;
        setError(describeError(err, 'Failed to load PDF document.'));
      });

    return () => {
      active = false;
      void loadingTask.destroy();
    };
  }, [url]);

  if (error !== null) {
    return (
      <QuickLookPedestal file={file} downloadUrl={downloadUrl} mentionLabel={mentionLabel} note={error} />
    );
  }

  if (doc === null) {
    return <LoadingState label="Loading PDF…" data-ui="pdf-preview-loading" />;
  }

  const pageNumbers = Array.from({ length: doc.numPages }, (_, i) => i + 1);

  return (
    <div
      className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background"
      data-ui="pdf-preview"
      {...{ [MENTION_LABEL_ATTRIBUTE]: mentionLabel }}
    >
      <PanelHeaderBar wrap>
        <FilePdf size={15} className="shrink-0 text-muted-foreground" aria-hidden="true" />
        <span className="text-ui-xs font-medium text-muted-foreground">
          {doc.numPages} {doc.numPages === 1 ? 'page' : 'pages'}
        </span>
        <Button asChild variant="ghost" size="xs" className="gap-1">
          <a href={downloadUrl} download={file.name}>
            <ArrowSquareOut size={12} aria-hidden="true" />
            <span>Download</span>
          </a>
        </Button>
        <ZoomToolbarControls zoom={zoom} className="ml-auto" />
      </PanelHeaderBar>

      <div
        ref={attachScrollRoot}
        data-no-swipe="true"
        className="min-h-0 flex-1 overflow-auto overscroll-x-contain bg-muted/20 p-3 compact:p-4"
      >
        <div className="flex min-w-max flex-col gap-4">
          {pageNumbers.map((pageNumber) => (
            <PdfPageCanvas
              key={pageNumber}
              doc={doc}
              pageNumber={pageNumber}
              scale={zoom.scale}
              scrollRoot={scrollRoot}
            />
          ))}
        </div>
      </div>
    </div>
  );
}
