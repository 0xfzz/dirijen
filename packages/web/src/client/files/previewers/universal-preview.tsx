import {
  DOCUMENT_PREVIEW_MAX_BYTES,
  MENTION_LABEL_ATTRIBUTE,
  type SessionFilesTextData,
} from '@dirijen/web-sdk';
import { useCompactViewport } from '@dirijen/web-sdk/client/hooks/use-compact-viewport';
import { Button } from '@dirijen/web-sdk/ui';
import { formatFileSize } from '@dirijen/web-sdk/ui/format';
import { ArrowSquareOut, SpinnerGap, Warning } from '@phosphor-icons/react';
import { Component, type ReactNode, useEffect, useRef, useState } from 'react';
import { DisplayTarget } from '@/display/target.tsx';
import { useFilesApi } from '@/hooks/app-context.tsx';
import { activeTheme, subscribeTheme } from '@/theme/index.ts';
import { CodePreview } from '../code-preview.tsx';
import { builtinUniversalViewerEngine } from './builtin-viewer.tsx';
import type { FileRef } from './types.tsx';
import type { UniversalViewerEngine, UniversalViewerState } from './universal-viewer-port.ts';
import { QuickLookPedestal } from './unsupported-preview.tsx';
import { useZoomScale, ZoomToolbarControls, zoomStyleForScale } from './zoom.tsx';

type ProbeResult =
  | { readonly mode: 'loading' }
  | { readonly mode: 'viewer'; readonly typeOverride?: string | undefined }
  | { readonly mode: 'code'; readonly textData: SessionFilesTextData }
  | { readonly mode: 'unsupported' };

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

export interface UniversalPreviewProps {
  readonly sessionId?: string | undefined;
  readonly file: FileRef;
  readonly url: string;
  readonly downloadUrl: string;
  readonly mentionLabel: string;
  /** Swappable viewer backend behind `UniversalViewerEngine`; defaults to `builtinUniversalViewerEngine`. */
  readonly viewerEngine?: UniversalViewerEngine | undefined;
}

/**
 * Universal multi-format preview adapter. Delegates concrete rendering to an
 * injected or built-in `UniversalViewerEngine`, sniffs unrecognized text files
 * back through `<DisplayTarget domain="file.preview">`, and falls back cleanly
 * to `BinaryHexPreview` or `QuickLookPedestal` for unsupported formats.
 */
export function UniversalPreview({
  sessionId,
  file,
  url,
  downloadUrl,
  mentionLabel,
  viewerEngine,
}: UniversalPreviewProps) {
  const client = useFilesApi();
  const compact = useCompactViewport();
  const containerRef = useRef<HTMLDivElement>(null);
  const activeEngine = viewerEngine ?? builtinUniversalViewerEngine;

  const [theme, setTheme] = useState<'light' | 'dark'>(() => activeTheme());
  const sourceKey = `${file.path}\0${url}`;
  const [trackedKey, setTrackedKey] = useState(sourceKey);
  const [confirmLarge, setConfirmLarge] = useState(false);
  const [probe, setProbe] = useState<ProbeResult>({ mode: 'loading' });
  const [viewerState, setViewerState] = useState<UniversalViewerState>({
    ready: true,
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
    setViewerState({ ready: true, hasNativeZoom: true, errorMessage: null });
  }

  const overSizeLimit = !confirmLarge && file.size !== undefined && file.size > DOCUMENT_PREVIEW_MAX_BYTES;

  useEffect(() => {
    if (overSizeLimit) return;
    let cancelled = false;
    setProbe({ mode: 'loading' });

    void activeEngine
      .supportsFilename(file.name)
      .then(async (supported) => {
        if (cancelled) return;
        if (supported) {
          setProbe({ mode: 'viewer' });
          return;
        }
        if (sessionId) {
          const res = await client.sessionFileRead(sessionId, file.path).catch(() => null);
          if (cancelled) return;
          if (res !== null) {
            if (!res.binary) {
              setProbe({ mode: 'code', textData: res });
              return;
            }
            setProbe({ mode: 'viewer', typeOverride: 'binary' });
            return;
          }
        }
        setProbe({ mode: 'unsupported' });
      })
      .catch(() => {
        if (!cancelled) setProbe({ mode: 'unsupported' });
      });

    return () => {
      cancelled = true;
    };
  }, [activeEngine, client, file.name, file.path, overSizeLimit, sessionId]);

  const fallbackZoom = useZoomScale({
    enabled: probe.mode === 'viewer' && !viewerState.hasNativeZoom,
    containerRef,
    minScale: 0.5,
    maxScale: 2.5,
    step: 0.25,
  });

  if (overSizeLimit) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center p-6" data-ui="universal-large-guard">
        <div className="max-w-md space-y-3 rounded-lg border border-border bg-card p-5 text-center shadow-elev-1">
          <div className="mx-auto flex size-10 items-center justify-center rounded-full bg-warning-soft text-warning">
            <Warning size={20} aria-hidden="true" />
          </div>
          <div className="space-y-1">
            <div className="text-ui-sm font-semibold text-foreground">
              Large file (
              {file.size !== undefined
                ? (formatFileSize(file.size, { empty: '—', preciseKb: true }) ?? '—')
                : 'unknown size'}
              )
            </div>
            <p className="text-ui-xs text-muted-foreground">
              Previewing files larger than{' '}
              {formatFileSize(DOCUMENT_PREVIEW_MAX_BYTES, { empty: '—', preciseKb: true }) ?? '—'} inline may
              slow down this tab.
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2">
            <Button type="button" size="sm" variant="secondary" onClick={() => setConfirmLarge(true)}>
              Load preview
            </Button>
            <Button asChild size="sm" variant="outline">
              <a href={downloadUrl} download={file.name}>
                <ArrowSquareOut size={13} aria-hidden="true" />
                <span>Download</span>
              </a>
            </Button>
          </div>
        </div>
      </div>
    );
  }

  if (probe.mode === 'loading') {
    return (
      <div
        className="flex min-h-0 flex-1 items-center justify-center gap-2 p-6 text-ui-sm text-muted-foreground"
        data-ui="universal-preview-loading"
      >
        <SpinnerGap size={16} className="animate-spin" aria-hidden="true" />
        <span>Preparing preview…</span>
      </div>
    );
  }

  if (probe.mode === 'code') {
    return (
      <DisplayTarget
        className="flex-1"
        compact={compact}
        input={{
          id: `file:${file.path}`,
          domain: 'file.preview',
          kind: 'text',
          surface: 'file-preview',
          payload: {
            sessionId,
            file,
            textData: probe.textData,
            inlineUrl: url,
            downloadUrl,
            mentionLabel,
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

  if (probe.mode === 'unsupported' || viewerState.errorMessage !== null) {
    return (
      <QuickLookPedestal
        file={file}
        downloadUrl={downloadUrl}
        mentionLabel={mentionLabel}
        note={viewerState.errorMessage ?? 'Inline preview is not available for this format.'}
      />
    );
  }

  const useFallbackZoomBar = !viewerState.hasNativeZoom;

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden" data-ui="universal-preview">
      {useFallbackZoomBar ? (
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border bg-muted/30 px-3 py-1">
          <span className="truncate text-ui-xs text-muted-foreground">{file.name}</span>
          <ZoomToolbarControls zoom={fallbackZoom} className="ml-auto" />
        </div>
      ) : null}

      <div
        ref={fallbackZoom.attachContainer}
        data-ui="universal-preview-surface"
        data-no-swipe="true"
        {...{ [MENTION_LABEL_ATTRIBUTE]: mentionLabel }}
        className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-auto overscroll-x-contain"
      >
        <ViewerErrorBoundary
          resetKey={sourceKey}
          fallback={(err) => (
            <QuickLookPedestal
              file={file}
              downloadUrl={downloadUrl}
              mentionLabel={mentionLabel}
              note={err.message}
            />
          )}
        >
          <div
            style={useFallbackZoomBar ? zoomStyleForScale(fallbackZoom.scale) : undefined}
            className="flex min-h-0 min-w-0 flex-1 flex-col"
          >
            {activeEngine.render({
              url,
              downloadUrl,
              filename: file.name,
              path: file.path,
              mentionLabel,
              typeOverride: probe.typeOverride,
              size: file.size,
              theme,
              compact,
              containerRef,
              onStateChange: setViewerState,
            })}
          </div>
        </ViewerErrorBoundary>
      </div>
    </div>
  );
}
