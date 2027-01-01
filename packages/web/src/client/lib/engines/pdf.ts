/**
 * PDF loading, page painting, and text-layer adapter backed by `pdfjs-dist`.
 *
 * Imported only by the lazy PDF previewer so the library stays out of the boot
 * bundle. Callers see the narrow `PdfDocument` port, never `pdfjs-dist` types.
 */

import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import * as pdfjsLib from 'pdfjs-dist';

pdfjsLib.GlobalWorkerOptions.workerSrc = '/chunks/pdf.worker.mjs';

export interface PdfTextSpan {
  readonly id: string;
  readonly str: string;
  readonly left: number;
  readonly top: number;
  readonly fontSize: number;
}

interface PdfPageSize {
  readonly width: number;
  readonly height: number;
}

export interface PdfRenderJob {
  readonly promise: Promise<void>;
  cancel(): void;
}

interface PdfPage {
  /** CSS pixel size of the page at `scale`. */
  size(scale: number): PdfPageSize;
  /** Paint at `scale`, backed by `pixelRatio` device pixels. `null` when the canvas has no 2D context. */
  render(canvas: HTMLCanvasElement, scale: number, pixelRatio: number): PdfRenderJob | null;
  /** Selectable text positioned in CSS pixels at `scale`. */
  textSpans(scale: number): Promise<readonly PdfTextSpan[]>;
}

export interface PdfDocument {
  readonly numPages: number;
  getPage(pageNumber: number): Promise<PdfPage>;
  cleanup(): Promise<unknown>;
}

export interface PdfLoadJob {
  readonly promise: Promise<PdfDocument>;
  destroy(): Promise<void>;
}

function adaptPage(page: PDFPageProxy, pageNumber: number): PdfPage {
  return {
    size(scale) {
      const { width, height } = page.getViewport({ scale });
      return { width, height };
    },
    render(canvas, scale, pixelRatio) {
      const viewport = page.getViewport({ scale: scale * pixelRatio });
      canvas.width = Math.max(1, Math.floor(viewport.width));
      canvas.height = Math.max(1, Math.floor(viewport.height));
      const canvasContext = canvas.getContext('2d');
      if (!canvasContext) return null;
      return page.render({ canvasContext, viewport, canvas });
    },
    async textSpans(scale) {
      const viewport = page.getViewport({ scale });
      const content = await page.getTextContent();
      const spans: PdfTextSpan[] = [];
      for (const item of content.items) {
        if (!('str' in item) || item.str === '') continue;
        const tx = pdfjsLib.Util.transform(viewport.transform, item.transform);
        const fontHeight = Math.hypot(tx[2] ?? 0, tx[3] ?? 0) || 12 * scale;
        spans.push({
          id: `${pageNumber}-${spans.length}-${Math.round(tx[4] ?? 0)}-${Math.round(tx[5] ?? 0)}`,
          str: item.str,
          left: tx[4] ?? 0,
          top: (tx[5] ?? 0) - fontHeight,
          fontSize: fontHeight,
        });
      }
      return spans;
    },
  };
}

function adaptDocument(doc: PDFDocumentProxy): PdfDocument {
  return {
    numPages: doc.numPages,
    getPage: async (pageNumber) => adaptPage(await doc.getPage(pageNumber), pageNumber),
    cleanup: () => doc.cleanup(),
  };
}

/** Start loading a same-origin PDF, sending the session cookie. */
export function openPdfDocument(url: string): PdfLoadJob {
  const task = pdfjsLib.getDocument({ url, withCredentials: true });
  return {
    promise: task.promise.then(adaptDocument),
    destroy: () => task.destroy(),
  };
}
