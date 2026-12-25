/**
 * Default browser/DOM adapters for the annotation editor ports.
 *
 * This is the only module in the package that touches browser DOM globals
 * (`Image`, `document`, `window`, `ResizeObserver`, `getComputedStyle`) and
 * `Date.now`/`Math.random`; `timestamp.ts` owns deterministic timestamp
 * formatting. Non-browser surfaces and unit tests inject fakes through
 * `AnnotationEditorPorts` instead.
 */
import { COLOR_SPECS, renderCanvas } from './editor-helpers.ts';
import { ANNOTATION_IMAGE_LOAD_ERROR } from './editor-logic.ts';
import type {
  AnnotationEditorPorts,
  CanvasLike,
  CanvasMeasurementPort,
  CanvasRendererPort,
  ColorResolverPort,
  EditorKeyboardEvent,
  IdGeneratorPort,
  ImageLoaderPort,
  KeyboardPort,
  PngEncoderPort,
} from './ports.ts';
import type { AnnotationColor } from './types.ts';

function createDomIdGenerator(): IdGeneratorPort {
  return {
    nextId(prefix) {
      return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    },
  };
}

function createDomColorResolver(): ColorResolverPort {
  return {
    resolve(color: AnnotationColor, canvas?: CanvasLike): string {
      const spec = COLOR_SPECS.find((entry) => entry.id === color);
      if (canvas === undefined) return 'CanvasText';
      const element: unknown = canvas;
      const style = getComputedStyle(element as Element);
      const token = spec === undefined ? '' : style.getPropertyValue(spec.cssVar).trim();
      return token || style.color || 'CanvasText';
    },
  };
}

function createDomCanvasRenderer(colors: ColorResolverPort): CanvasRendererPort {
  return {
    render(canvas: CanvasLike, request) {
      renderCanvas(
        canvas as HTMLCanvasElement,
        request.image,
        request.marks,
        request.size,
        request.selectedId,
        colors,
      );
    },
  };
}

function createDomCanvasMeasurement(): CanvasMeasurementPort {
  return {
    measure(canvas) {
      const rect = canvas.getBoundingClientRect();
      return {
        width: Math.round(rect.width * 100) / 100,
        height: Math.round(rect.height * 100) / 100,
      };
    },
    observe(canvas, onChange) {
      if (typeof ResizeObserver === 'undefined') {
        if (typeof window === 'undefined') return () => {};
        window.addEventListener('resize', onChange);
        return () => window.removeEventListener('resize', onChange);
      }
      const observer = new ResizeObserver(() => onChange());
      const element: unknown = canvas;
      observer.observe(element as Element);
      return () => observer.disconnect();
    },
  };
}

function createDomImageLoader(): ImageLoaderPort {
  return {
    load(src, options) {
      return new Promise((resolve, reject) => {
        const image = new Image();
        let settled = false;
        const cleanup = (): void => {
          image.onload = null;
          image.onerror = null;
          options?.signal?.removeEventListener('abort', onAbort);
        };
        const onAbort = (): void => {
          if (settled) return;
          settled = true;
          cleanup();
          reject(new Error(ANNOTATION_IMAGE_LOAD_ERROR));
        };
        const onLoad = (): void => {
          if (settled) return;
          settled = true;
          cleanup();
          resolve(image);
        };
        const onError = (): void => {
          if (settled) return;
          settled = true;
          cleanup();
          reject(new Error(ANNOTATION_IMAGE_LOAD_ERROR));
        };
        options?.signal?.addEventListener('abort', onAbort, { once: true });
        image.onload = onLoad;
        image.onerror = onError;
        image.src = src;
      });
    },
  };
}

function createDomPngEncoder(renderer: CanvasRendererPort): PngEncoderPort {
  return {
    async encode(request) {
      const exportCanvas = document.createElement('canvas');
      renderer.render(exportCanvas, {
        image: request.image,
        marks: request.marks,
        size: request.size,
        selectedId: null,
      });
      return await new Promise<Blob>((resolve, reject) => {
        exportCanvas.toBlob((result) => {
          if (result === null) reject(new Error('Could not export the annotated PNG.'));
          else resolve(result);
        }, 'image/png');
      });
    },
  };
}

function createDomKeyboardPort(): KeyboardPort {
  return {
    subscribeKeyDown(listener) {
      const handler = (event: KeyboardEvent): void => {
        listener(event as EditorKeyboardEvent);
      };
      window.addEventListener('keydown', handler);
      return () => window.removeEventListener('keydown', handler);
    },
    isEditableTarget(target) {
      return (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement
      );
    },
  };
}

/** Build the default DOM-backed port bundle. */
export function createDomAnnotationEditorPorts(): AnnotationEditorPorts {
  const colors = createDomColorResolver();
  const renderer = createDomCanvasRenderer(colors);
  return {
    ids: createDomIdGenerator(),
    images: createDomImageLoader(),
    renderer,
    measurement: createDomCanvasMeasurement(),
    png: createDomPngEncoder(renderer),
    colors,
    keyboard: createDomKeyboardPort(),
  };
}

const defaultDomPorts: AnnotationEditorPorts = createDomAnnotationEditorPorts();

/**
 * Merge partial overrides over lazy DOM defaults (no DOM globals are touched
 * until a port is used). Unspecified ports reuse the stable defaults so an
 * inline partial override does not restart effects that only depend on other
 * ports.
 */
export function resolveAnnotationEditorPorts(
  overrides: Partial<AnnotationEditorPorts> = {},
): AnnotationEditorPorts {
  if (Object.keys(overrides).length === 0) return defaultDomPorts;
  const colors = overrides.colors ?? defaultDomPorts.colors;
  const renderer =
    overrides.renderer ??
    (overrides.colors === undefined ? defaultDomPorts.renderer : createDomCanvasRenderer(colors));
  return {
    ids: overrides.ids ?? defaultDomPorts.ids,
    images: overrides.images ?? defaultDomPorts.images,
    renderer,
    measurement: overrides.measurement ?? defaultDomPorts.measurement,
    png:
      overrides.png ??
      (overrides.renderer === undefined && overrides.colors === undefined
        ? defaultDomPorts.png
        : createDomPngEncoder(renderer)),
    colors,
    keyboard: overrides.keyboard ?? defaultDomPorts.keyboard,
  };
}
