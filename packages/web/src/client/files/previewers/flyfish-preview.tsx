import {
  DOCUMENT_PREVIEW_MAX_BYTES,
  MENTION_LABEL_ATTRIBUTE,
  type SessionFilesTextData,
} from '@dirijen/web-sdk';
import { useCompactViewport } from '@dirijen/web-sdk/client/hooks/use-compact-viewport';
import { Button, EmptyState } from '@dirijen/web-sdk/ui';
import { ArrowSquareOut, SpinnerGap, Warning } from '@phosphor-icons/react';
import { Component, lazy, type ReactNode, Suspense, useEffect, useRef, useState } from 'react';
import { DisplayTarget } from '@/display/adapter.tsx';
import { useFilesApi } from '@/hooks/app-context.tsx';
import { activeTheme, subscribeTheme } from '@/theme/index.ts';
import { CodePreview } from '../code-preview.tsx';
import { type FileRef, fileKindIcon, formatBytes } from './types.tsx';
import type { UniversalViewerEngine, UniversalViewerState } from './universal-viewer-port.ts';
import { useZoomScale, ZoomToolbarControls, zoomStyleForScale } from './zoom.tsx';

const LazyEngineHost = lazy(async () => {
  const mod = await import('./flyfish-viewer-lazy.tsx');
  const engine = mod.flyfishUniversalViewerEngine;
  return {
    default: (props: Parameters<UniversalViewerEngine['render']>[0]) => <>{engine.render(props)}</>,
  };
});

type ProbeResult =
  | { readonly mode: 'loading' }
  | { readonly mode: 'viewer'; readonly typeOverride?: string | undefined }
  | { readonly mode: 'code'; readonly textData: SessionFilesTextData };

class ViewerErrorBoundary extends Component<
  {
    readonly fallback: (error: Error) => ReactNode;
    readonly resetKey: string;
    readonly children: ReactNode;
  },
  { error: Error | null; resetKey: string }
> {
  override state: { error: Error | null; resetKey: string } = { error: null, resetKey: '' };

  static getDerivedStateFromProps(
    props: { resetKey: string },
    state: { error: Error | null; resetKey: string },
  ) {
    if (props.resetKey !== state.resetKey) {
      return { error: null, resetKey: props.resetKey };
    }
    return null;
  }

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  override render() {
    if (this.state.error !== null) return this.props.fallback(this.state.error);
    return this.props.children;
  }
}

export interface FlyfishPreviewProps {
  readonly sessionId?: string | undefined;
  readonly file: FileRef;
  readonly url: string;
  readonly downloadUrl: string;
  readonly mentionLabel: string;
  /** Swappable viewer backend behind `UniversalViewerEngine`; defaults to lazy `@file-viewer/react`. */
  readonly viewerEngine?: UniversalViewerEngine | undefined;
}

/**
 * Universal multi-format preview adapter. Delegates concrete rendering to an
 * injected or lazy-loaded `UniversalViewerEngine`, sniffs unrecognized text files
 * back through `<DisplayTarget domain="file.preview">`, and supplies touch/wheel
 * fallback zoom when the viewer engine has no native zoom control.
 */
export function FlyfishPreview({
  sessionId,
  file,
  url,
  downloadUrl,
  mentionLabel,
  viewerEngine,
}: FlyfishPreviewProps) {
  const client = useFilesApi();
  const compact = useCompactViewport();
  const containerRef = useRef<HTMLDivElement>(null);

  const [theme, setTheme] = useState<'light' | 'dark'>(() => activeTheme());
  const sourceKey = `${file.path}\0${url}`;
  const [trackedKey, setTrackedKey] = useState(sourceKey);
  const [confirmLarge, setConfirmLarge] = useState(false);
  const [probe, setProbe] = useState<ProbeResult>({ mode: 'loading' });
  const [viewerState, setViewerState] = useState<UniversalViewerState>({
    ready: false,
    hasNativeZoom: true,
    errorMessage: null,
  });

  useEffect(() => {
    setTheme(activeTheme());
    return subscribeTheme(() => setTheme(activeTheme()));
  }, []);

  if (trackedKey !== sourceKey) {
    setTrackedKey(sourceKey);
    setConfirmLarge(false);
    setProbe({ mode: 'loading' });
    setViewerState({ ready: false, hasNativeZoom: true, errorMessage: null });
  }

  const overSizeLimit = !confirmLarge && file.size !== undefined && file.size > DOCUMENT_PREVIEW_MAX_BYTES;

  useEffect(() => {
    if (overSizeLimit) return;
    let cancelled = false;
    setProbe({ mode: 'loading' });

    const checkSupport = viewerEngine
      ? viewerEngine.supportsFilename(file.name)
      : import('./flyfish-viewer-lazy.tsx').then((mod) =>
          mod.flyfishUniversalViewerEngine.supportsFilename(file.name),
        );

    void checkSupport
      .then(async (supported) => {
        if (cancelled) return;
        if (supported) {
          setProbe({ mode: 'viewer' });
          return;
        }
        // Unrecognized extension: sniff whether the workspace file is UTF-8 text or binary.
        if (sessionId !== undefined) {
          try {
            const read = await client.sessionFileRead(sessionId, file.path);
            if (cancelled) return;
            if (!read.binary) {
              setProbe({ mode: 'code', textData: read });
              return;
            }
          } catch {
            // Fall through to binary inspector when text probing fails.
          }
        }
        if (!cancelled) {
          setProbe({ mode: 'viewer', typeOverride: 'bin' });
        }
      })
      .catch(() => {
        if (!cancelled) {
          setProbe({ mode: 'viewer' });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [client, file.name, file.path, overSizeLimit, sessionId, viewerEngine]);

  const useFallbackZoom =
    probe.mode === 'viewer' &&
    viewerState.ready &&
    viewerState.errorMessage === null &&
    !viewerState.hasNativeZoom;

  const fallbackZoom = useZoomScale({
    enabled: useFallbackZoom,
    containerRef,
    minScale: 0.5,
    maxScale: 2.5,
    step: 0.25,
  });

  const { resetZoom } = fallbackZoom;
  useEffect(() => {
    if (!useFallbackZoom) resetZoom();
  }, [resetZoom, useFallbackZoom]);

  if (overSizeLimit) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center p-6" data-ui="flyfish-large-guard">
        <div className="max-w-sm rounded-lg border border-border bg-card p-5 text-center shadow-elev-1">
          <div className="mx-auto mb-3 flex size-9 items-center justify-center rounded-md bg-warning-soft text-warning">
            <Warning size={18} aria-hidden="true" />
          </div>
          <p className="text-ui-md font-medium text-foreground">Large file ({formatBytes(file.size)})</p>
          <p className="mt-1 text-ui-xs text-muted-foreground">
            This file exceeds 50 MiB. Rendering it in the browser may use significant memory.
          </p>
          <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
            <Button type="button" variant="secondary" size="sm" onClick={() => setConfirmLarge(true)}>
              Preview anyway
            </Button>
            <Button asChild variant="outline" size="sm" className="gap-1.5">
              <a href={downloadUrl} download={file.name}>
                <ArrowSquareOut size={13} aria-hidden="true" />
                <span>Download file</span>
              </a>
            </Button>
          </div>
        </div>
      </div>
    );
  }

  if (probe.mode === 'loading') {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center gap-2 text-ui-sm text-muted-foreground">
        <SpinnerGap size={16} className="animate-spin" aria-hidden="true" />
        <span>Preparing preview…</span>
      </div>
    );
  }

  if (probe.mode === 'code') {
    // Route sniffed UTF-8 text back through DisplayTarget with `fileKind: 'text'`
    // so `filePreviewTranslator` selects the text adapter rather than recursing into FlyfishPreview.
    return (
      <DisplayTarget
        className="flex-1"
        compact={compact}
        input={{
          id: `file:${file.path}:sniffed-text`,
          domain: 'file.preview',
          kind: 'text',
          surface: 'file-preview',
          payload: {
            ctx: {
              sessionId,
              file: { ...file, fileKind: 'text' },
              inlineUrl: url,
              downloadUrl,
              mentionLabel,
              textData: probe.textData,
            },
          },
          context: { compact },
        }}
        fallback={
          <CodePreview
            key={file.path}
            text={probe.textData.text}
            filename={file.name}
            mentionLabel={mentionLabel}
            truncated={probe.textData.truncated}
          />
        }
      />
    );
  }

  if (viewerState.errorMessage !== null) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center p-6">
        <EmptyState
          size="compact"
          surface="card"
          icon={fileKindIcon(file.fileKind, 20)}
          title={file.name}
          hint={viewerState.errorMessage}
          action={
            <Button asChild variant="outline" size="sm" className="gap-1.5">
              <a href={downloadUrl} download={file.name}>
                <ArrowSquareOut size={13} aria-hidden="true" />
                <span>Download file</span>
              </a>
            </Button>
          }
        />
      </div>
    );
  }

  const engineProps = {
    url,
    filename: file.name,
    typeOverride: probe.typeOverride,
    size: file.size,
    theme,
    compact,
    containerRef,
    onStateChange: setViewerState,
  };

  return (
    <div
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background"
      data-ui="flyfish-preview"
    >
      {useFallbackZoom ? (
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border bg-card/60 px-3 py-1">
          <span className="hidden compact:inline text-ui-2xs text-muted-foreground">
            Highlight text or use Actions to mention
          </span>
          <ZoomToolbarControls zoom={fallbackZoom} className="ml-auto" />
        </div>
      ) : null}

      <div
        ref={containerRef}
        className="relative min-h-0 min-w-0 flex-1 overflow-auto"
        style={useFallbackZoom ? zoomStyleForScale(fallbackZoom.scale) : undefined}
        {...{ [MENTION_LABEL_ATTRIBUTE]: mentionLabel }}
        data-ui="flyfish-preview-surface"
      >
        <ViewerErrorBoundary
          resetKey={`${file.path}:${url}`}
          fallback={(err) => (
            <div className="flex min-h-full items-center justify-center p-6">
              <EmptyState
                size="compact"
                surface="card"
                icon={fileKindIcon(file.fileKind, 20)}
                title={file.name}
                hint={err.message || 'Unable to render this file inline.'}
                action={
                  <Button asChild variant="outline" size="sm" className="gap-1.5">
                    <a href={downloadUrl} download={file.name}>
                      <ArrowSquareOut size={13} aria-hidden="true" />
                      <span>Download file</span>
                    </a>
                  </Button>
                }
              />
            </div>
          )}
        >
          {viewerEngine ? (
            viewerEngine.render(engineProps)
          ) : (
            <Suspense
              fallback={
                <div className="flex h-full min-h-40 items-center justify-center gap-2 text-ui-sm text-muted-foreground">
                  <SpinnerGap size={16} className="animate-spin" aria-hidden="true" />
                  <span>Loading viewer…</span>
                </div>
              }
            >
              <LazyEngineHost {...engineProps} />
            </Suspense>
          )}
        </ViewerErrorBoundary>
      </div>
    </div>
  );
}
