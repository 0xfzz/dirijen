import {
  ArrowsOutSimple,
  DownloadSimple,
  File,
  FileCode,
  FileCsv,
  FilePdf,
  FileText,
  Image as ImageIcon,
  WarningCircle,
  X,
} from '@phosphor-icons/react';
import { type KeyboardEvent as ReactKeyboardEvent, useState } from 'react';
import {
  assetMimeTypeFor,
  classifyFile,
  type FileKind,
  languageFromPath,
} from '../../../contracts/file-kind.ts';
import { formatFileSize } from '../../lib/format.ts';
import { cn } from '../../lib/utils.ts';
import { Badge } from '../ui/badge.tsx';
import { Button } from '../ui/button.tsx';
import { Dialog, DialogBody, DialogClose, DialogHeader, DialogTitle } from '../ui/dialog.tsx';
import { Spinner } from '../ui/spinner.tsx';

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

const PLAIN_TEXT_LANGUAGES = new Set(['text', 'txt', 'log', 'md', 'mdx', 'rst']);

function effectiveMediaType(item: Pick<AttachmentStripItem, 'name' | 'mediaType'>): string {
  const declared = item.mediaType?.trim();
  return declared !== undefined && declared !== '' ? declared : assetMimeTypeFor(item.name);
}

/** Canonical attachment classification backed by `contracts/file-kind.ts`. */
export function attachmentFileKind(item: Pick<AttachmentStripItem, 'name' | 'mediaType'>): FileKind {
  const mime = effectiveMediaType(item).toLowerCase();
  // Declared image types win over the extension: `.svg` classifies as source text but is a thumbnail.
  if (mime.startsWith('image/')) return 'image';
  const classified = classifyFile(item.name);
  if (classified !== 'binary') return classified;
  if (mime === 'application/pdf') return 'pdf';
  if (mime === 'text/csv') return 'csv';
  if (mime.startsWith('text/') || mime.startsWith('application/json') || mime.startsWith('application/xml')) {
    return 'text';
  }
  return classified;
}

export function isImageAttachment(item: Pick<AttachmentStripItem, 'name' | 'mediaType'>): boolean {
  return attachmentFileKind(item) === 'image';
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
  const kind = attachmentFileKind(item);
  if (kind === 'image') return <ImageIcon size={size} className={className} aria-hidden="true" />;
  if (kind === 'pdf') return <FilePdf size={size} className={className} aria-hidden="true" />;
  if (kind === 'csv') return <FileCsv size={size} className={className} aria-hidden="true" />;
  if (kind === 'markdown') return <FileText size={size} className={className} aria-hidden="true" />;
  if (kind === 'text') {
    const language = languageFromPath(item.name);
    return PLAIN_TEXT_LANGUAGES.has(language) ? (
      <FileText size={size} className={className} aria-hidden="true" />
    ) : (
      <FileCode size={size} className={className} aria-hidden="true" />
    );
  }
  return <File size={size} className={className} aria-hidden="true" />;
}

interface AttachmentRemoveArgs {
  readonly onRemove: ((key: string) => void) | undefined;
  readonly itemKey: string;
  readonly index: number;
  readonly total: number;
}

function removeAttachmentWithFocus(element: HTMLElement | null, args: AttachmentRemoveArgs): void {
  const { onRemove } = args;
  if (onRemove === undefined) return;
  const list = element?.closest('ul[data-slot="attachment-strip"]');
  const nextIndex = args.index < args.total - 1 ? args.index + 1 : args.index - 1;
  const nextItem =
    nextIndex >= 0 ? list?.querySelectorAll<HTMLElement>('[data-attachment-key]')[nextIndex] : undefined;
  const nextFocus = nextItem?.querySelector<HTMLElement>('button, a');
  onRemove(args.itemKey);
  if (nextFocus) {
    requestAnimationFrame(() => nextFocus.focus());
  }
}

function handleAttachmentKeyDown(event: ReactKeyboardEvent<HTMLLIElement>, args: AttachmentRemoveArgs): void {
  if (args.onRemove === undefined) return;
  if (event.key !== 'Delete' && event.key !== 'Backspace') return;
  event.preventDefault();
  event.stopPropagation();
  removeAttachmentWithFocus(event.currentTarget, args);
}

function attachmentSubtitle(item: AttachmentStripItem, extLabel: string, sizeLabel: string | null): string {
  if (item.error) return item.error;
  if (item.uploading) return 'Uploading…';
  return [extLabel, sizeLabel].filter(Boolean).join(' · ');
}

function resolveAttachmentSrc(
  url: string | undefined,
  resolveUrl: AttachmentStripProps['resolveUrl'],
): string | undefined {
  if (!url) return undefined;
  return resolveUrl ? resolveUrl(url) : url;
}

interface AttachmentItemProps {
  readonly item: AttachmentStripItem;
  readonly index: number;
  readonly total: number;
  readonly onRemove: ((key: string) => void) | undefined;
}

function ImageAttachmentItem({
  item,
  index,
  total,
  onRemove,
  src,
  isComposer,
  singleHeroImage,
  onPreview,
}: AttachmentItemProps & {
  readonly src: string;
  readonly isComposer: boolean;
  readonly singleHeroImage: boolean;
  readonly onPreview: () => void;
}) {
  return (
    <li
      data-attachment-key={item.key}
      data-attachment-kind="image"
      onKeyDown={(event) => handleAttachmentKeyDown(event, { onRemove, itemKey: item.key, index, total })}
      className={cn(
        'group/att relative rounded-xl border bg-muted/40 transition-colors duration-(--duration-fast)',
        item.error ? 'border-destructive/75' : 'border-border hover:border-ring/60',
        isComposer ? 'size-18.5' : singleHeroImage ? 'max-h-64 max-w-75 min-w-28' : 'size-28',
      )}
    >
      <Button
        type="button"
        variant="ghost"
        onClick={onPreview}
        aria-label={`Preview ${item.name}`}
        title={item.name}
        className={cn(
          'h-full w-full overflow-hidden rounded-[inherit] p-0 hover:bg-transparent focus-visible:ring-inset',
          singleHeroImage ? 'block' : '',
        )}
      >
        <img
          src={src}
          alt={item.name}
          loading="lazy"
          className={cn(
            'block transition-transform duration-(--duration-normal) group-hover/att:scale-[1.03]',
            singleHeroImage ? 'max-h-64 w-auto max-w-full object-contain' : 'h-full w-full object-cover',
          )}
        />
      </Button>

      {item.uploading ? (
        <div
          role="status"
          className="pointer-events-none absolute inset-0 flex items-center justify-center bg-background/80"
        >
          <Spinner size={18} tone="foreground" />
          <span className="sr-only">{`Uploading ${item.name}`}</span>
        </div>
      ) : null}

      {item.error ? (
        <div
          role="status"
          className="pointer-events-none absolute inset-x-0 bottom-0 flex items-center gap-1 rounded-b-xl bg-destructive/90 px-1.5 py-0.5 text-destructive-foreground type-label"
          title={item.error}
        >
          <WarningCircle size={12} aria-hidden="true" />
          <span className="truncate">Failed</span>
          <span className="sr-only">{` to upload ${item.name}: ${item.error}`}</span>
        </div>
      ) : (
        <div className="pointer-events-none absolute inset-x-0 bottom-0 flex items-center justify-between gap-1 rounded-b-xl bg-image-overlay-bg px-2 py-1 text-on-overlay opacity-0 transition-opacity duration-(--duration-fast) group-hover/att:opacity-100 group-focus-within/att:opacity-100 type-caption">
          <span className="truncate font-medium type-label">{item.name}</span>
          {!isComposer ? <ArrowsOutSimple size={12} className="shrink-0" aria-hidden="true" /> : null}
        </div>
      )}

      {onRemove !== undefined ? (
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          shape="pill"
          onClick={(event) => {
            event.stopPropagation();
            removeAttachmentWithFocus(event.currentTarget, { onRemove, itemKey: item.key, index, total });
          }}
          aria-label={`Remove ${item.name}`}
          title={`Remove ${item.name}`}
          className="absolute top-1 right-1 size-6 bg-image-overlay-bg p-0 text-on-overlay opacity-90 transition-opacity coarse:before:-inset-2.5 hover:bg-image-overlay-bg hover:text-on-overlay hover:opacity-100"
        >
          <X size={11} aria-hidden="true" />
        </Button>
      ) : null}
    </li>
  );
}

function FileAttachmentItem({
  item,
  index,
  total,
  onRemove,
  src,
}: AttachmentItemProps & { readonly src: string | undefined }) {
  const sizeLabel = formatFileSize(item.size);
  const extLabel = fileExtensionLabel(item);
  const subtitle = attachmentSubtitle(item, extLabel, sizeLabel);
  return (
    <li
      data-attachment-key={item.key}
      data-attachment-kind="file"
      onKeyDown={(event) => handleAttachmentKeyDown(event, { onRemove, itemKey: item.key, index, total })}
      className={cn(
        'group/att flex max-w-60 min-w-38 items-center gap-2.5 rounded-xl border px-2.5 py-2 transition-colors duration-(--duration-fast)',
        item.error ? 'border-destructive/75 bg-destructive-soft' : 'border-border bg-card hover:bg-accent/55',
      )}
    >
      <div
        className={cn(
          'flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted/70',
          item.error ? 'text-destructive' : 'text-muted-foreground',
        )}
      >
        {item.uploading ? (
          <Spinner size={17} tone="foreground" />
        ) : item.error ? (
          <WarningCircle size={17} aria-hidden="true" />
        ) : (
          renderFileGlyph(item)
        )}
      </div>

      <div className="min-w-0 flex-1">
        <div className="truncate text-foreground type-label" title={item.name}>
          {item.name}
        </div>
        <div
          className={cn(
            'type-caption',
            item.error ? 'line-clamp-2 break-words text-destructive' : 'truncate text-muted-foreground',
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
          onClick={(event) => {
            event.stopPropagation();
            removeAttachmentWithFocus(event.currentTarget, { onRemove, itemKey: item.key, index, total });
          }}
          aria-label={`Remove ${item.name}`}
          title={`Remove ${item.name}`}
          className="size-6 shrink-0 text-muted-foreground touch-or-compact:size-7 coarse:before:-inset-2.5 hover:text-foreground"
        >
          <X size={12} aria-hidden="true" />
        </Button>
      ) : src !== undefined ? (
        <Button
          asChild
          variant="ghost"
          size="icon-sm"
          shape="pill"
          aria-label={`Download ${item.name}`}
          className="size-6 shrink-0 text-muted-foreground touch-or-compact:size-7 coarse:before:-inset-2.5 hover:text-foreground"
        >
          <a href={src} download={item.name} title={`Download ${item.name}`}>
            <DownloadSimple size={13} aria-hidden="true" />
          </a>
        </Button>
      ) : null}
    </li>
  );
}

type AttachmentLightboxState = AttachmentStripItem & { src: string };

function AttachmentLightbox({
  lightbox,
  onClose,
}: {
  readonly lightbox: AttachmentLightboxState | null;
  readonly onClose: () => void;
}) {
  return (
    <Dialog
      size="wide"
      open={lightbox !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      {lightbox !== null ? (
        <>
          <DialogHeader>
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <DialogTitle>{lightbox.name}</DialogTitle>
              <Badge variant="secondary" size="sm" mono className="shrink-0">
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
              className="max-h-[calc(var(--app-viewport-height,100dvh)-8rem)] max-w-full rounded-lg border border-border bg-background object-contain shadow-elev-2"
            />
          </DialogBody>
        </>
      ) : null}
    </Dialog>
  );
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
  const [lightbox, setLightbox] = useState<AttachmentLightboxState | null>(null);

  if (items.length === 0) return null;

  const imageCount = items.filter((item) => isImageAttachment(item)).length;
  const isComposer = variant === 'composer';
  const singleHeroImage = !isComposer && imageCount === 1 && items.length === 1;

  return (
    <>
      <ul
        data-slot="attachment-strip"
        data-variant={variant}
        className={cn(
          'flex list-none flex-wrap gap-2 p-0 m-0',
          align === 'end' ? 'justify-end' : 'justify-start',
          className,
        )}
      >
        {items.map((item, index) => {
          const src = resolveAttachmentSrc(item.previewUrl, resolveUrl);
          if (isImageAttachment(item) && src !== undefined) {
            return (
              <ImageAttachmentItem
                key={item.key}
                item={item}
                index={index}
                total={items.length}
                onRemove={onRemove}
                src={src}
                isComposer={isComposer}
                singleHeroImage={singleHeroImage}
                onPreview={() => setLightbox({ ...item, src })}
              />
            );
          }
          return (
            <FileAttachmentItem
              key={item.key}
              item={item}
              index={index}
              total={items.length}
              onRemove={onRemove}
              src={src}
            />
          );
        })}
      </ul>

      <AttachmentLightbox lightbox={lightbox} onClose={() => setLightbox(null)} />
    </>
  );
}
