import {
  ArrowsOutSimple,
  DownloadSimple,
  File,
  FileCode,
  FileCsv,
  FilePdf,
  FileText,
  Image as ImageIcon,
  SpinnerGap,
  WarningCircle,
  X,
} from '@phosphor-icons/react';
import { useState } from 'react';
import { formatFileSize } from '../lib/format.ts';
import { cn } from '../lib/utils.ts';
import { Badge } from './ui/badge.tsx';
import { Button } from './ui/button.tsx';
import { Dialog, DialogBody, DialogClose, DialogHeader, DialogTitle } from './ui/dialog.tsx';

export interface AttachmentStripItem {
  key: string;
  name: string;
  mediaType?: string | undefined;
  size?: number | undefined;
  previewUrl?: string | undefined;
  uploading?: boolean | undefined;
  error?: string | undefined;
}

export interface AttachmentStripProps {
  items: readonly AttachmentStripItem[];
  variant?: 'composer' | 'transcript' | undefined;
  align?: 'start' | 'end' | undefined;
  resolveUrl?: ((url: string) => string) | undefined;
  onRemove?: ((key: string) => void) | undefined;
  className?: string | undefined;
}

const IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif|avif|svg|bmp|ico)$/i;
const CODE_EXT_RE = /\.(tsx?|jsx?|py|rs|go|java|rb|sh|css|html|json|ya?ml|toml|sql|xml)$/i;
const TEXT_EXT_RE = /\.(txt|md|mdx|log|rst)$/i;

export function isImageAttachment(item: Pick<AttachmentStripItem, 'name' | 'mediaType'>): boolean {
  if (item.mediaType?.startsWith('image/')) return true;
  return IMAGE_EXT_RE.test(item.name);
}

function fileExtensionLabel(item: Pick<AttachmentStripItem, 'name' | 'mediaType'>): string {
  const dot = item.name.lastIndexOf('.');
  if (dot > 0 && dot < item.name.length - 1) {
    return item.name.slice(dot + 1, dot + 7).toUpperCase();
  }
  const sub = item.mediaType?.split('/')[1]?.split(';')[0]?.trim();
  return sub ? sub.slice(0, 6).toUpperCase() : 'FILE';
}

export function renderFileGlyph(
  item: Pick<AttachmentStripItem, 'name' | 'mediaType'>,
  size = 18,
  className?: string,
) {
  if (isImageAttachment(item))
    return <ImageIcon size={size} weight="duotone" className={className} aria-hidden="true" />;
  if (item.mediaType === 'application/pdf' || /\.pdf$/i.test(item.name)) {
    return <FilePdf size={size} weight="duotone" className={className} aria-hidden="true" />;
  }
  if (item.mediaType === 'text/csv' || /\.csv$/i.test(item.name)) {
    return <FileCsv size={size} weight="duotone" className={className} aria-hidden="true" />;
  }
  if (CODE_EXT_RE.test(item.name) || item.mediaType === 'application/json') {
    return <FileCode size={size} weight="duotone" className={className} aria-hidden="true" />;
  }
  if (TEXT_EXT_RE.test(item.name) || item.mediaType?.startsWith('text/')) {
    return <FileText size={size} weight="duotone" className={className} aria-hidden="true" />;
  }
  return <File size={size} weight="duotone" className={className} aria-hidden="true" />;
}

/**
 * Tactile attachment preview strip used in both the prompt composer and user
 * transcript messages, with a full-resolution lightbox dialog for images.
 */
export function AttachmentStrip({
  items,
  variant = 'composer',
  align = 'start',
  resolveUrl,
  onRemove,
  className,
}: AttachmentStripProps) {
  const [lightbox, setLightbox] = useState<(AttachmentStripItem & { src: string }) | null>(null);

  if (items.length === 0) return null;

  const resolveSrc = (url?: string): string | undefined => {
    if (!url) return undefined;
    return resolveUrl ? resolveUrl(url) : url;
  };

  const imageCount = items.filter((item) => isImageAttachment(item)).length;
  const isComposer = variant === 'composer';
  const singleHeroImage = !isComposer && imageCount === 1 && items.length === 1;

  return (
    <>
      <div
        data-slot="attachment-strip"
        data-variant={variant}
        className={cn('flex flex-wrap gap-2', align === 'end' ? 'justify-end' : 'justify-start', className)}
      >
        {items.map((item) => {
          const src = resolveSrc(item.previewUrl);
          const isImage = isImageAttachment(item) && src !== undefined;
          const sizeLabel = formatFileSize(item.size);
          const extLabel = fileExtensionLabel(item);
          const subtitle = item.error
            ? item.error
            : item.uploading
              ? 'Uploading…'
              : [extLabel, sizeLabel].filter(Boolean).join(' · ');

          if (isImage) {
            return (
              <div
                key={item.key}
                data-attachment-key={item.key}
                data-attachment-kind="image"
                className={cn(
                  'group/att relative overflow-hidden rounded-xl border bg-muted/40 transition-colors duration-(--duration-fast)',
                  item.error ? 'border-destructive/75' : 'border-border/80 hover:border-ring/60',
                  isComposer
                    ? 'size-[74px]'
                    : singleHeroImage
                      ? 'max-h-64 max-w-[300px] min-w-[112px]'
                      : 'size-28',
                )}
              >
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => setLightbox({ ...item, src })}
                  aria-label={`Preview ${item.name}`}
                  title={item.name}
                  className={cn(
                    'h-full w-full rounded-none p-0 hover:bg-transparent focus-visible:ring-inset',
                    singleHeroImage ? 'block' : '',
                  )}
                >
                  <img
                    src={src}
                    alt={item.name}
                    loading="lazy"
                    className={cn(
                      'block transition-transform duration-(--duration-normal) group-hover/att:scale-[1.03]',
                      singleHeroImage
                        ? 'max-h-64 w-auto max-w-full object-contain'
                        : 'h-full w-full object-cover',
                    )}
                  />
                </Button>

                {item.uploading ? (
                  <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-background/80">
                    <SpinnerGap
                      size={18}
                      weight="duotone"
                      className="animate-spin text-foreground"
                      aria-hidden="true"
                    />
                  </div>
                ) : null}

                {item.error ? (
                  <div
                    className="pointer-events-none absolute inset-x-0 bottom-0 flex items-center gap-1 bg-destructive/90 px-1.5 py-0.5 text-ui-xs font-medium text-destructive-foreground"
                    title={item.error}
                  >
                    <WarningCircle size={12} weight="duotone" aria-hidden="true" />
                    <span className="truncate">Failed</span>
                  </div>
                ) : (
                  <div className="pointer-events-none absolute inset-x-0 bottom-0 flex items-center justify-between gap-1 bg-image-overlay-bg px-2 py-1 text-ui-xs text-on-overlay opacity-0 transition-opacity duration-(--duration-fast) group-hover/att:opacity-100">
                    <span className="truncate font-medium">{item.name}</span>
                    {!isComposer ? (
                      <ArrowsOutSimple size={12} weight="duotone" className="shrink-0" aria-hidden="true" />
                    ) : null}
                  </div>
                )}

                {onRemove !== undefined ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    shape="pill"
                    onClick={() => onRemove(item.key)}
                    aria-label={`Remove ${item.name}`}
                    title={`Remove ${item.name}`}
                    className="absolute top-1 right-1 size-5 bg-image-overlay-bg p-0 text-on-overlay opacity-90 transition-opacity touch-or-compact:size-6 coarse:before:-inset-2.5 hover:bg-image-overlay-bg hover:text-on-overlay hover:opacity-100"
                  >
                    <X size={11} weight="duotone" aria-hidden="true" />
                  </Button>
                ) : null}
              </div>
            );
          }

          return (
            <div
              key={item.key}
              data-attachment-key={item.key}
              data-attachment-kind="file"
              className={cn(
                'group/att flex max-w-[240px] min-w-[152px] items-center gap-2.5 rounded-xl bg-card px-2.5 py-2 transition-colors duration-(--duration-fast)',
                item.error ? 'bg-destructive-soft' : 'hover:bg-accent/55',
              )}
            >
              <div
                className={cn(
                  'flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted/70',
                  item.error ? 'text-destructive' : 'text-muted-foreground',
                )}
              >
                {item.uploading ? (
                  <SpinnerGap
                    size={17}
                    weight="duotone"
                    className="animate-spin text-foreground"
                    aria-hidden="true"
                  />
                ) : item.error ? (
                  <WarningCircle size={17} weight="duotone" aria-hidden="true" />
                ) : (
                  renderFileGlyph(item)
                )}
              </div>

              <div className="min-w-0 flex-1">
                <div className="truncate text-ui-xs font-medium text-foreground" title={item.name}>
                  {item.name}
                </div>
                <div
                  className={cn(
                    'truncate text-ui-xs',
                    item.error ? 'text-destructive' : 'text-muted-foreground',
                  )}
                  title={item.error ?? subtitle}
                >
                  {subtitle}
                </div>
              </div>

              {onRemove !== undefined ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  shape="pill"
                  onClick={() => onRemove(item.key)}
                  aria-label={`Remove ${item.name}`}
                  title={`Remove ${item.name}`}
                  className="size-6 shrink-0 text-muted-foreground touch-or-compact:size-7 coarse:before:-inset-2.5 hover:text-foreground"
                >
                  <X size={12} weight="duotone" aria-hidden="true" />
                </Button>
              ) : src !== undefined ? (
                <Button
                  asChild
                  variant="ghost"
                  size="icon-sm"
                  shape="pill"
                  className="size-6 shrink-0 text-muted-foreground touch-or-compact:size-7 coarse:before:-inset-2.5 hover:text-foreground"
                >
                  <a
                    href={src}
                    download={item.name}
                    aria-label={`Download ${item.name}`}
                    title={`Download ${item.name}`}
                  >
                    <DownloadSimple size={13} weight="duotone" aria-hidden="true" />
                  </a>
                </Button>
              ) : null}
            </div>
          );
        })}
      </div>

      <Dialog
        size="wide"
        open={lightbox !== null}
        onOpenChange={(open) => {
          if (!open) setLightbox(null);
        }}
      >
        {lightbox !== null ? (
          <>
            <DialogHeader>
              <div className="flex min-w-0 flex-1 items-center gap-2">
                <DialogTitle>{lightbox.name}</DialogTitle>
                <Badge variant="secondary" size="sm" className="shrink-0 font-mono">
                  {[fileExtensionLabel(lightbox), formatFileSize(lightbox.size)].filter(Boolean).join(' · ')}
                </Badge>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <Button asChild variant="outline" size="xs" className="gap-1.5">
                  <a href={lightbox.src} download={lightbox.name}>
                    <DownloadSimple size={13} aria-hidden="true" />
                    <span>Download</span>
                  </a>
                </Button>
                <DialogClose />
              </div>
            </DialogHeader>
            <DialogBody className="items-center justify-center bg-muted/35 p-4">
              <img
                src={lightbox.src}
                alt={lightbox.name}
                className="max-h-[70vh] max-w-full rounded-lg border border-border/60 bg-background object-contain shadow-elev-2"
              />
            </DialogBody>
          </>
        ) : null}
      </Dialog>
    </>
  );
}
