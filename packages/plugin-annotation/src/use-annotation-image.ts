import { useCallback, useEffect, useState } from 'react';
import { ANNOTATION_IMAGE_LOAD_ERROR, loadAnnotationEditorImage } from './editor-logic.ts';
import type { ImageLoaderPort, LoadedAnnotationImage } from './ports.ts';

export interface UseAnnotationImageOptions {
  readonly open: boolean;
  readonly imageSrc: string;
  readonly loader: ImageLoaderPort;
}

export interface AnnotationImageHook {
  readonly loadedImage: LoadedAnnotationImage | null;
  readonly loadingImage: boolean;
  readonly error: string | null;
  readonly clearError: () => void;
}

/** Load the editor screenshot through the injected image loader port. */
export function useAnnotationImage({
  open,
  imageSrc,
  loader,
}: UseAnnotationImageOptions): AnnotationImageHook {
  const [loadedImage, setLoadedImage] = useState<LoadedAnnotationImage | null>(null);
  const [loadingImage, setLoadingImage] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const clearError = useCallback((): void => setError(null), []);

  useEffect(() => {
    if (!open) {
      setLoadedImage(null);
      return;
    }
    let cancelled = false;
    const controller = new AbortController();
    setLoadingImage(true);
    setLoadedImage(null);
    setError(null);
    void loadAnnotationEditorImage(loader, imageSrc, controller.signal).then(
      (image) => {
        if (cancelled) return;
        setLoadedImage(image);
        setLoadingImage(false);
      },
      () => {
        if (cancelled) return;
        setLoadingImage(false);
        setError(ANNOTATION_IMAGE_LOAD_ERROR);
      },
    );
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [loader, imageSrc, open]);

  return { loadedImage, loadingImage, error, clearError };
}
