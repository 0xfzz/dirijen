/** Narrow browser/capability ports for the annotation editor. */
import type { AnnotationColor, AnnotationMark, AnnotationSize } from './types.ts';

/** Opaque loaded image handle; the default DOM adapter uses an `HTMLImageElement`. */
export type LoadedAnnotationImage = unknown;

export interface IdGeneratorPort {
  nextId(prefix: string): string;
}

export interface ImageLoadOptions {
  readonly signal?: AbortSignal | undefined;
}

export interface ImageLoaderPort {
  load(src: string, options?: ImageLoadOptions): Promise<LoadedAnnotationImage>;
}

export interface CanvasLike {
  readonly width: number;
  readonly height: number;
}

export interface MeasurableCanvas {
  getBoundingClientRect(): {
    readonly left: number;
    readonly top: number;
    readonly width: number;
    readonly height: number;
  };
}

export interface CanvasRenderRequest {
  readonly image: LoadedAnnotationImage;
  readonly marks: readonly AnnotationMark[];
  readonly size: AnnotationSize;
  readonly selectedId: string | null;
}

export interface CanvasRendererPort {
  render(canvas: CanvasLike, request: CanvasRenderRequest): void;
}

export interface CanvasMeasurementPort {
  measure(canvas: MeasurableCanvas): AnnotationSize;
  observe(canvas: MeasurableCanvas, onChange: () => void): () => void;
}

export interface PngEncodeRequest {
  readonly image: LoadedAnnotationImage;
  readonly marks: readonly AnnotationMark[];
  readonly size: AnnotationSize;
}

export interface PngEncoderPort {
  encode(request: PngEncodeRequest): Promise<Blob>;
}

export interface ColorResolverPort {
  resolve(color: AnnotationColor, canvas?: CanvasLike): string;
}

/** Minimal keyboard event contract so shortcut logic is testable without DOM globals. */
export interface EditorKeyboardEvent {
  readonly key: string;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
  readonly target: unknown;
  preventDefault(): void;
}

export interface KeyboardPort {
  subscribeKeyDown(listener: (event: EditorKeyboardEvent) => void): () => void;
  isEditableTarget(target: unknown): boolean;
}

export interface TimestampFormatterPort {
  toIsoString(timestamp: number): string;
  toFileStamp(timestamp: number): string;
}

/** Injectable capability bundle consumed by `AnnotationEditor`. */
export interface AnnotationEditorPorts {
  readonly ids: IdGeneratorPort;
  readonly images: ImageLoaderPort;
  readonly renderer: CanvasRendererPort;
  readonly measurement: CanvasMeasurementPort;
  readonly png: PngEncoderPort;
  readonly colors: ColorResolverPort;
  readonly keyboard: KeyboardPort;
}
