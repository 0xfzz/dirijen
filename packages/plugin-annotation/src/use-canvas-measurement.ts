import { useEffect, useState } from 'react';
import type { AnnotationDisplaySize } from './canvas-overlay.tsx';
import { measureAnnotationCanvas } from './editor-logic.ts';
import type { CanvasMeasurementPort, LoadedAnnotationImage } from './ports.ts';
import type { AnnotationSize } from './types.ts';

/** Scale `media` proportionally so it fits completely inside `container` without clipping. */
export function fitContainSize(
  container: AnnotationSize,
  media: AnnotationSize,
): AnnotationDisplaySize | null {
  if (container.width <= 0 || container.height <= 0 || media.width <= 0 || media.height <= 0) {
    return null;
  }
  const scale = Math.min(container.width / media.width, container.height / media.height);
  return {
    width: Math.max(1, Math.floor(media.width * scale)),
    height: Math.max(1, Math.floor(media.height * scale)),
  };
}

/** Observe a stage container and compute the exact contained box for an interactive canvas. */
export function useFittedBox(
  open: boolean,
  stageRef: { readonly current: HTMLElement | null },
  mediaSize: AnnotationSize,
): AnnotationDisplaySize | null {
  const [box, setBox] = useState<AnnotationDisplaySize | null>(null);

  useEffect(() => {
    const el = stageRef.current;
    if (!open || el === null) {
      setBox(null);
      return;
    }
    const update = (): void => {
      const rect = el.getBoundingClientRect();
      const next = fitContainSize(
        { width: rect.width, height: rect.height },
        { width: mediaSize.width, height: mediaSize.height },
      );
      setBox((current) =>
        current !== null && next !== null && current.width === next.width && current.height === next.height
          ? current
          : next,
      );
    };
    update();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, [mediaSize.height, mediaSize.width, open, stageRef]);

  return box;
}

export interface UseCanvasMeasurementOptions {
  readonly open: boolean;
  readonly loadedImage: LoadedAnnotationImage | null;
  readonly canvasRef: { readonly current: HTMLCanvasElement | null };
  readonly measurement: CanvasMeasurementPort;
}

/** Track the rendered canvas display size through the measurement port. */
export function useCanvasMeasurement({
  open,
  loadedImage,
  canvasRef,
  measurement,
}: UseCanvasMeasurementOptions): AnnotationDisplaySize {
  const [canvasDisplay, setCanvasDisplay] = useState<AnnotationDisplaySize>({ width: 0, height: 0 });

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!open || canvas === null || loadedImage === null) {
      setCanvasDisplay({ width: 0, height: 0 });
      return;
    }
    const measure = (): void => {
      const next = measureAnnotationCanvas(measurement, canvas);
      setCanvasDisplay((current) =>
        current.width === next.width && current.height === next.height ? current : next,
      );
    };
    measure();
    return measurement.observe(canvas, measure);
  }, [canvasRef, measurement, loadedImage, open]);

  return canvasDisplay;
}
