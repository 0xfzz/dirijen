import { useEffect } from 'react';
import { renderAnnotationCanvas } from './editor-logic.ts';
import type { CanvasRendererPort, LoadedAnnotationImage } from './ports.ts';
import type { AnnotationMark, AnnotationSize } from './types.ts';

export interface UseCanvasRendererOptions {
  readonly open: boolean;
  readonly canvasRef: { readonly current: HTMLCanvasElement | null };
  readonly loadedImage: LoadedAnnotationImage | null;
  readonly renderer: CanvasRendererPort;
  readonly marks: readonly AnnotationMark[];
  readonly imageSize: AnnotationSize;
  readonly selectedId: string | null;
}

/** Re-render the source-pixel canvas whenever marks/selection/image change. */
export function useCanvasRenderer({
  open,
  canvasRef,
  loadedImage,
  renderer,
  marks,
  imageSize,
  selectedId,
}: UseCanvasRendererOptions): void {
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!open || canvas === null || loadedImage === null) return;
    renderAnnotationCanvas(renderer, canvas, loadedImage, marks, imageSize, selectedId);
  }, [canvasRef, imageSize, loadedImage, marks, open, renderer, selectedId]);
}
