import { MENTION_LABEL_ATTRIBUTE } from '@dirijen/web-sdk';
import { Button } from '@dirijen/web-sdk/ui';
import { useRef, useState } from 'react';
import type { FileRef } from './types.tsx';
import { QuickLookPedestal } from './unsupported-preview.tsx';
import { useZoomScale, ZoomToolbarControls, zoomStyleForScale } from './zoom.tsx';

export interface ImagePreviewProps {
  readonly url: string;
  readonly name: string;
  readonly file?: FileRef | undefined;
  readonly downloadUrl?: string | undefined;
  readonly mentionLabel?: string | undefined;
}

/**
 * Lightweight, light-DOM image preview with fit/actual-size toggle,
 * wheel/pinch/button zoom, and QuickLook fallback on decode error.
 */
export function ImagePreview({ url, name, file, downloadUrl, mentionLabel }: ImagePreviewProps) {
  const [errored, setErrored] = useState(false);
  const [fitToFrame, setFitToFrame] = useState(true);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const zoom = useZoomScale({ containerRef });

  if (errored) {
    if (file) {
      return (
        <QuickLookPedestal
          file={file}
          downloadUrl={downloadUrl ?? url}
          mentionLabel={mentionLabel}
          note="Unable to decode this image in the browser."
        />
      );
    }
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center p-6 text-ui-sm text-muted-foreground">
        Unable to display image preview.
      </div>
    );
  }

  return (
    <div
      className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background"
      data-ui="image-preview"
      {...(mentionLabel ? { [MENTION_LABEL_ATTRIBUTE]: mentionLabel } : {})}
    >
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border bg-card/80 px-3 py-1.5">
        <span className="min-w-0 truncate text-ui-2xs text-muted-foreground">{name}</span>
        <Button
          type="button"
          variant={fitToFrame ? 'secondary' : 'ghost'}
          size="xs"
          onClick={() => {
            setFitToFrame((prev) => !prev);
            zoom.resetZoom();
          }}
        >
          {fitToFrame ? 'Fit' : '1:1'}
        </Button>
        <ZoomToolbarControls zoom={zoom} className="ml-auto" />
      </div>

      <div
        ref={containerRef}
        className="flex min-h-0 flex-1 items-center justify-center overflow-auto bg-muted/20 p-4 compact:p-6"
      >
        <div style={zoomStyleForScale(zoom.scale)} className="flex items-center justify-center">
          <img
            src={url}
            alt={name}
            onError={() => setErrored(true)}
            className={
              fitToFrame
                ? 'max-h-[75vh] max-w-full rounded-lg border border-border bg-background object-contain shadow-elev-1'
                : 'max-w-none rounded-lg border border-border bg-background shadow-elev-1'
            }
          />
        </div>
      </div>
    </div>
  );
}
