import { errorMessage } from '@dirijen/web-sdk';
import { useCallback, useState } from 'react';
import type { AnnotationApplyInput } from './editor-helpers.ts';
import { buildAnnotationSnapshot, exportAnnotationPng } from './editor-logic.ts';
import type { LoadedAnnotationImage, PngEncoderPort } from './ports.ts';
import type { AnnotationMark, AnnotationSize } from './types.ts';

export interface UsePngExportOptions<TTarget, TSurface extends string> {
  readonly png: PngEncoderPort;
  readonly loadedImage: LoadedAnnotationImage | null;
  readonly canvasRef: { readonly current: HTMLCanvasElement | null };
  readonly imageSize: AnnotationSize;
  readonly surface: TSurface;
  readonly target: TTarget;
  readonly busy: boolean;
  readonly generalNote: string;
  readonly getMarks: () => readonly AnnotationMark[];
  readonly onApply: (input: AnnotationApplyInput<TTarget, TSurface>) => void | Promise<void>;
}

export interface PngExportHook {
  readonly exporting: boolean;
  readonly error: string | null;
  readonly clearError: () => void;
  readonly apply: () => Promise<void>;
}

/** Encode the annotated canvas to PNG and hand the snapshot to the plugin. */
export function usePngExport<TTarget, TSurface extends string>({
  png,
  loadedImage,
  canvasRef,
  imageSize,
  surface,
  target,
  busy,
  generalNote,
  getMarks,
  onApply,
}: UsePngExportOptions<TTarget, TSurface>): PngExportHook {
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const clearError = useCallback((): void => setError(null), []);

  const apply = useCallback(async (): Promise<void> => {
    if (canvasRef.current === null || loadedImage === null || busy || exporting) return;
    setExporting(true);
    setError(null);
    try {
      const blob = await exportAnnotationPng(png, loadedImage, getMarks(), imageSize);
      const snapshot = buildAnnotationSnapshot({
        surface,
        target,
        image: imageSize,
        marks: getMarks(),
        generalNote,
      });
      await onApply({ blob, snapshot });
    } catch (applyError) {
      setError(errorMessage(applyError));
    } finally {
      setExporting(false);
    }
  }, [
    busy,
    canvasRef,
    exporting,
    generalNote,
    getMarks,
    imageSize,
    loadedImage,
    onApply,
    png,
    surface,
    target,
  ]);

  return { exporting, error, clearError, apply };
}
