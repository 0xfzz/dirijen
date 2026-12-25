import { classifyFile, type ToolMediaRef } from '@dirijen/web-sdk';
import {
  Button,
  Dialog,
  DialogBody,
  DialogClose,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  Skeleton,
} from '@dirijen/web-sdk/ui';
import { formatFileSize } from '@dirijen/web-sdk/ui/format';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { FileText, ImageBroken } from '@phosphor-icons/react';
import { useState } from 'react';

export interface ToolMediaItem extends ToolMediaRef {
  readonly url: string;
}

export function mediaUrl(media: ToolMediaRef): string {
  return `/api/media/${encodeURIComponent(media.mediaId)}`;
}

export function workspaceImageUrl(sessionId: string, path: string): string | undefined {
  const clean = path.trim();
  if (clean === '' || clean.startsWith('/') || clean.startsWith('..') || clean.includes('\\'))
    return undefined;
  if (classifyFile(clean) !== 'image') return undefined;
  return `/api/sessions/${encodeURIComponent(sessionId)}/files/download?path=${encodeURIComponent(clean)}`;
}

export function formatMediaBytes(bytes: number | undefined): string | undefined {
  if (bytes === undefined || !Number.isFinite(bytes) || bytes <= 0) return undefined;
  return formatFileSize(bytes) ?? undefined;
}

function MediaThumb({ item, onOpen }: { item: ToolMediaItem; onOpen: (item: ToolMediaItem) => void }) {
  const [loading, setLoading] = useState(true);
  const [errored, setErrored] = useState(false);
  const label = item.name ?? item.mediaId.slice(0, 12);
  return (
    <Button
      type="button"
      variant="ghost"
      size="xs"
      onClick={() => onOpen(item)}
      aria-label={`Open image ${label}`}
      className="group/media relative h-28 w-40 shrink-0 overflow-hidden rounded-lg border border-border bg-muted/25 p-0 touch-or-compact:h-32 touch-or-compact:w-44"
    >
      {errored ? (
        <span className="flex h-full w-full flex-col items-center justify-center gap-1 p-2 text-center text-ui-xs text-muted-foreground">
          <ImageBroken size={18} aria-hidden="true" />
          <span className="max-w-full truncate">{label}</span>
        </span>
      ) : (
        <img
          src={item.url}
          alt={label}
          loading="lazy"
          onLoad={() => setLoading(false)}
          onError={() => {
            setLoading(false);
            setErrored(true);
          }}
          className={cn(
            'ui-media-fade h-full w-full object-cover group-hover/media:opacity-90',
            loading ? 'opacity-0' : 'opacity-100',
          )}
        />
      )}
      {loading && !errored ? <Skeleton className="absolute inset-0 rounded-none" aria-hidden="true" /> : null}
    </Button>
  );
}

/**
 * Tool-read image gallery with a keyboard-accessible native dialog lightbox.
 * Media refs are always served from the runtime media store; inline base64
 * never reaches the DOM/offline cache.
 */
export function ToolMediaGallery({
  media,
  path,
  sessionId,
}: {
  media: readonly ToolMediaRef[];
  path?: string | undefined;
  sessionId?: string | undefined;
}) {
  const [selected, setSelected] = useState<ToolMediaItem | null>(null);
  const items: ToolMediaItem[] = media.map((item) => ({ ...item, url: mediaUrl(item) }));
  if (items.length === 0 && path !== undefined && sessionId !== undefined) {
    const fallback = workspaceImageUrl(sessionId, path);
    if (fallback !== undefined) {
      items.push({ mediaId: 'workspace', mediaType: 'image', name: path, url: fallback });
    }
  }
  if (items.length === 0) return null;
  return (
    <div className="min-w-0 space-y-2" data-block="tool-media-gallery" data-no-swipe="true">
      <div className="flex max-w-full flex-wrap gap-2">
        {items.map((item) => (
          <MediaThumb key={`${item.mediaId}-${item.name ?? ''}`} item={item} onOpen={setSelected} />
        ))}
      </div>
      {items.length === 1 && items[0]?.name !== undefined ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-ui-xs text-muted-foreground">
          <span className="max-w-full truncate type-identifier">{items[0].name}</span>
          {items[0].width !== undefined && items[0].height !== undefined ? (
            <span>{`${items[0].width}×${items[0].height}`}</span>
          ) : null}
          {formatMediaBytes(items[0].bytes) !== undefined ? (
            <span>{formatMediaBytes(items[0].bytes)}</span>
          ) : null}
        </div>
      ) : null}
      <Dialog
        open={selected !== null}
        onOpenChange={(open) => {
          if (!open) setSelected(null);
        }}
        size="wide"
      >
        {selected !== null ? (
          <>
            <DialogHeader>
              <DialogTitle>{selected.name ?? selected.mediaId.slice(0, 12)}</DialogTitle>
              <DialogClose />
            </DialogHeader>
            <DialogBody className="gap-2 bg-muted/20" data-no-swipe="true">
              <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto">
                <img
                  src={selected.url}
                  alt={selected.name ?? 'Tool image'}
                  className="max-h-screen max-w-full rounded-lg border border-border bg-background object-contain shadow-elev-1"
                />
              </div>
              <DialogDescription>
                {[
                  selected.name,
                  selected.mediaType !== 'image' ? selected.mediaType : undefined,
                  selected.width !== undefined && selected.height !== undefined
                    ? `${selected.width}×${selected.height}`
                    : undefined,
                  formatMediaBytes(selected.bytes),
                ]
                  .filter((part): part is string => part !== undefined && part !== '')
                  .join(' · ')}
              </DialogDescription>
            </DialogBody>
          </>
        ) : null}
      </Dialog>
    </div>
  );
}

export function MediaFallbackCard({ path }: { path: string }) {
  return (
    <div className="flex min-w-0 items-center gap-2 rounded-md border border-border-subtle bg-muted/20 px-2.5 py-2 text-ui-sm">
      <FileText size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
      <span className="min-w-0 flex-1 truncate type-identifier">{path}</span>
    </div>
  );
}
