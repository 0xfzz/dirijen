import { useEffect, useState } from 'react';
import type { AnnotationDisplaySize } from './canvas-overlay.tsx';
import { measureAnnotationCanvas } from './editor-logic.ts';
import type { CanvasMeasurementPort, LoadedAnnotationImage } from './ports.ts';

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
