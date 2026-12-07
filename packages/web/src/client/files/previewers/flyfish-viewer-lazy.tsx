import {
  DEFAULT_SUPPORTED_EXTENSIONS,
  type FileRenderHandler,
  type FileViewerRendererPlugin,
  type FileViewerStyleIsolation,
  type FileViewerThemeMode,
} from '@file-viewer/core';
import { allRenderers, mergeFullAssetOptions } from '@file-viewer/preset-all';
import FileViewer, { type FileViewerHandle, type ViewerOptions, type ViewerState } from '@file-viewer/react';
import { binaryRenderer, binaryRendererDefinition } from '@file-viewer/renderer-binary';
import { imageRenderer, imageRendererDefinition, renderFileViewerImage } from '@file-viewer/renderer-image';
import { type CSSProperties, forwardRef, type ReactNode, useEffect, useMemo } from 'react';
import { applyFlyfishThemeToHost } from './flyfish-theme.ts';
import type { UniversalViewerEngine, UniversalViewerRenderProps } from './universal-viewer-port.ts';

const KNOWN_EXTENSIONS = new Set<string>([
  ...DEFAULT_SUPPORTED_EXTENSIONS.map((ext) => ext.toLowerCase()),
  ...binaryRendererDefinition.extensions.map((ext) => ext.toLowerCase()),
]);

export function extensionForViewer(name: string): string {
  const dot = name.lastIndexOf('.');
  if (dot <= 0 || dot === name.length - 1) return '';
  return name.slice(dot + 1).toLowerCase();
}

export function isSupportedByUniversalViewer(name: string): boolean {
  const ext = extensionForViewer(name);
  return ext !== '' && KNOWN_EXTENSIONS.has(ext);
}

export interface LazyFlyfishViewerProps {
  readonly url: string;
  readonly filename: string;
  readonly type?: string | undefined;
  readonly size?: number | undefined;
  readonly theme: FileViewerThemeMode;
  readonly compact: boolean;
  readonly styleIsolation?: FileViewerStyleIsolation | undefined;
  readonly className?: string | undefined;
  readonly style?: CSSProperties | undefined;
  readonly onStateChange?: ((state: ViewerState) => void) | undefined;
}

/**
 * Lazy-loaded bundle boundary for `@file-viewer/react` + `@file-viewer/preset-all`
 * + `@file-viewer/renderer-binary`. Kept isolated so `app.js` stays small until
 * a user actually opens a rich document, image, PDF, CAD, 3D, archive, or binary file.
 */
function hasNativeDomZoomControl(root: Element | null): boolean {
  if (root === null) return false;
  const checkRoot = (node: Element | ShadowRoot): boolean => {
    if (
      node.querySelector(
        '[data-viewer-toolbar-key="zoom-in"], [data-viewer-zoom-provider], .pdf-toolbar-group--zoom',
      ) !== null
    ) {
      return true;
    }
    for (const child of node.querySelectorAll('*')) {
      if (child.shadowRoot !== null && checkRoot(child.shadowRoot)) {
        return true;
      }
    }
    return false;
  };
  return checkRoot(root);
}

type ImageHandlerContext = Parameters<typeof renderFileViewerImage>[3];

function installInlineImageZoomSurface(target: HTMLElement, context: ImageHandlerContext): () => void {
  const shadowRoot = (context as { surface?: { shadowRoot?: ShadowRoot | null } } | undefined)?.surface
    ?.shadowRoot;
  for (const host of [shadowRoot, target]) {
    if (!host) continue;
    for (const lightbox of host.querySelectorAll('.image-lightbox')) {
      lightbox.remove();
    }
  }

  const stage = target.querySelector('.image-stage');
  const img = stage?.querySelector('img');
  if (img) {
    img.removeAttribute('role');
    img.removeAttribute('aria-haspopup');
    img.tabIndex = -1;
  }

  if (!stage) return () => {};

  const blockClickLightbox = (event: Event): void => {
    if (event.target instanceof HTMLImageElement) {
      event.stopImmediatePropagation();
      event.preventDefault();
    }
  };
  const blockKeyboardLightbox = (event: Event): void => {
    if (
      event instanceof KeyboardEvent &&
      event.target instanceof HTMLImageElement &&
      (event.key === 'Enter' || event.key === ' ')
    ) {
      event.stopImmediatePropagation();
      event.preventDefault();
    }
  };

  stage.addEventListener('click', blockClickLightbox, true);
  stage.addEventListener('keydown', blockKeyboardLightbox, true);
  return () => {
    stage.removeEventListener('click', blockClickLightbox, true);
    stage.removeEventListener('keydown', blockKeyboardLightbox, true);
  };
}

function disposeRenderedResult(rendered: unknown): void | Promise<void> {
  if (rendered === null || rendered === undefined || typeof rendered !== 'object') return;
  const disposable = rendered as {
    unmount?: () => void | Promise<void>;
    $destroy?: () => void | Promise<void>;
    destroy?: () => void | Promise<void>;
  };
  if (typeof disposable.unmount === 'function') return disposable.unmount();
  if (typeof disposable.$destroy === 'function') return disposable.$destroy();
  if (typeof disposable.destroy === 'function') return disposable.destroy();
}

const dirijenImageRenderer: FileViewerRendererPlugin<FileRenderHandler<unknown, HTMLElement>> = {
  id: 'dirijen-image-renderer',
  label: imageRenderer.label,
  definitions: imageRenderer.definitions,
  handlers: [
    {
      rendererId: imageRendererDefinition.id,
      handler: async (buffer, target, type, context) => {
        const result = await renderFileViewerImage(
          buffer,
          target as HTMLDivElement,
          type,
          context as ImageHandlerContext,
        );
        const disposeStage = installInlineImageZoomSurface(target, context as ImageHandlerContext);
        const cleanup = () => {
          disposeStage();
          return disposeRenderedResult(result);
        };
        return {
          ...(result as object),
          unmount: cleanup,
          $destroy: cleanup,
        } as unknown as Awaited<ReturnType<FileRenderHandler<unknown, HTMLElement>>>;
      },
    },
  ],
};

const dirijenAllRenderers = {
  ...allRenderers,
  renderers: (allRenderers.renderers ?? []).map((renderer) =>
    renderer.id === imageRenderer.id ? dirijenImageRenderer : renderer,
  ),
};

/**
 * Lazy-loaded wrapper around `@file-viewer/react` + `@file-viewer/preset-all`
 * + `@file-viewer/renderer-binary` with Dirijen's design-system Shadow DOM theme
 * overrides and lightbox-free inline pan/zoom image viewing.
 */
export const LazyFlyfishViewer = forwardRef<FileViewerHandle, LazyFlyfishViewerProps>(
  function LazyFlyfishViewer(
    { url, filename, type, size, theme, compact, styleIsolation = 'shadow', className, style, onStateChange },
    ref,
  ) {
    const viewerOptions = useMemo<ViewerOptions>(
      () =>
        mergeFullAssetOptions(
          {
            preset: dirijenAllRenderers,
            renderers: [
              binaryRenderer as unknown as FileViewerRendererPlugin<FileRenderHandler<unknown, HTMLElement>>,
            ],
            theme,
            locale: 'en-US',
            styleIsolation,
            zoomGestures: { wheel: true, pinch: true },
            image: { handTool: true },
            toolbar: {
              position: 'top',
              download: false,
              print: true,
              exportHtml: false,
              search: true,
              zoom: true,
              theme: false,
            },
            ui: {
              density: compact ? 'compact' : 'comfortable',
              surfaceBackground: 'transparent',
            },
            drawing: {
              renderMode: 'inline',
            } as ViewerOptions['drawing'],
          },
          '/file-viewer/',
        ),
      [compact, styleIsolation, theme],
    );

    return (
      <FileViewer
        ref={ref}
        url={url}
        name={filename}
        filename={filename}
        {...(type !== undefined ? { type } : {})}
        {...(size !== undefined ? { size } : {})}
        options={viewerOptions}
        onStateChange={onStateChange}
        className={className}
        style={style}
      />
    );
  },
);

export default LazyFlyfishViewer;

function FlyfishHostedEngineView({
  url,
  filename,
  typeOverride,
  size,
  theme,
  compact,
  containerRef,
  onStateChange,
}: UniversalViewerRenderProps): ReactNode {
  useEffect(() => {
    const root = containerRef.current;
    if (root === null) return;

    const observed = new Set<Node>();
    const scanAndSync = (): void => {
      applyFlyfishThemeToHost(root);
      if (!observed.has(root)) {
        observed.add(root);
        observer.observe(root, { childList: true, subtree: true });
      }
      const walk = (node: Element | ShadowRoot): void => {
        if (node instanceof Element && node.shadowRoot !== null && !observed.has(node.shadowRoot)) {
          observed.add(node.shadowRoot);
          observer.observe(node.shadowRoot, { childList: true, subtree: true });
          walk(node.shadowRoot);
        }
        for (const child of node.querySelectorAll('*')) {
          if (child.shadowRoot !== null && !observed.has(child.shadowRoot)) {
            observed.add(child.shadowRoot);
            observer.observe(child.shadowRoot, { childList: true, subtree: true });
            walk(child.shadowRoot);
          }
        }
      };
      walk(root);
    };

    const observer = new MutationObserver(() => {
      scanAndSync();
    });
    scanAndSync();
    return () => {
      observer.disconnect();
    };
  }, [containerRef]);

  return (
    <LazyFlyfishViewer
      url={url}
      filename={filename}
      type={typeOverride}
      size={size}
      theme={theme}
      compact={compact}
      styleIsolation="shadow"
      className="h-full min-h-0 w-full"
      onStateChange={(next) => {
        applyFlyfishThemeToHost(containerRef.current);
        const err = next.error;
        const errorMessage =
          err === null || err === undefined
            ? null
            : err instanceof Error
              ? err.message
              : typeof err === 'object' && 'message' in err && typeof err.message === 'string'
                ? err.message
                : 'Unable to render this file inline.';
        onStateChange({
          ready: next.ready,
          hasNativeZoom:
            next.availability?.zoom === true ||
            next.zoom?.canZoomIn === true ||
            next.zoom?.canZoomOut === true ||
            hasNativeDomZoomControl(containerRef.current),
          errorMessage,
        });
      }}
    />
  );
}

/** Concrete `@file-viewer/react` implementation behind `UniversalViewerEngine`. */
export const flyfishUniversalViewerEngine: UniversalViewerEngine = {
  id: 'flyfish',
  supportsFilename: async (filename) => isSupportedByUniversalViewer(filename),
  render: (props) => <FlyfishHostedEngineView {...props} />,
};
