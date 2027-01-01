/**
 * Pretty, mention-style display for annotation references in the composer and
 * transcript. Annotation references reuse the prompt-reference mechanism while
 * keeping the raw `<dirijen_annotation>` payload out of visible text.
 */
import type { PromptReference } from '@dirijen/web-sdk';
import type { ClientPluginSdk, PromptReferencePresentationSpec } from '@dirijen/web-sdk/client';
import { Badge } from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { ImageSquare } from '@phosphor-icons/react';
import type { ReactNode } from 'react';
import { createRefCountedRegistration } from './plugin-runtime.ts';
import {
  ANNOTATION_REFERENCE_LIMITS,
  type AnnotationReferenceInfo,
  annotationReferenceInfoOf,
  annotationSurfaceLabel,
} from './reference.ts';

export { annotationSurfaceLabel };

export interface AnnotationReferenceDisplay {
  readonly name: string;
  readonly detail: string;
  readonly data?: PromptReference['data'];
  /** Legacy payload shape tolerated for historical persisted references. */
  readonly annotation?: unknown;
}

export function annotationMarkBadge(info: AnnotationReferenceInfo | undefined): string | null {
  if (info === undefined || info.markCount <= 0) return null;
  return `${info.markCount} mark${info.markCount === 1 ? '' : 's'}`;
}

export function annotationPreviewUrl(
  info: AnnotationReferenceInfo | undefined,
  resolveUrl?: (url: string) => string,
): string | undefined {
  const raw = info?.previewUrl?.trim();
  if (raw === undefined || raw === '') return undefined;
  return resolveUrl ? resolveUrl(raw) : raw;
}

export function AnnotationReferenceIcon({
  info,
  resolveUrl,
  size = 16,
  className,
}: {
  readonly info?: AnnotationReferenceInfo | undefined;
  readonly resolveUrl?: ((url: string) => string) | undefined;
  readonly size?: number;
  readonly className?: string | undefined;
}) {
  const preview = annotationPreviewUrl(info, resolveUrl);
  if (preview !== undefined) {
    return (
      <img
        src={preview}
        alt=""
        loading="lazy"
        className={cn(
          'shrink-0 rounded-sm border border-border object-cover',
          size <= 12 ? 'size-3' : size <= 14 ? 'size-3.5' : size <= 16 ? 'size-4' : 'size-5',
          className,
        )}
      />
    );
  }
  return <ImageSquare size={size} className={cn('shrink-0 text-primary', className)} aria-hidden="true" />;
}

export function AnnotationReferenceChipContent({
  reference,
  resolveUrl,
}: {
  readonly reference: AnnotationReferenceDisplay;
  readonly resolveUrl?: ((url: string) => string) | undefined;
}): ReactNode {
  const info = annotationReferenceInfoOf(reference);
  const badge = annotationMarkBadge(info);
  return (
    <>
      <AnnotationReferenceIcon info={info} resolveUrl={resolveUrl} />
      <span className="min-w-0 max-w-full truncate font-medium text-foreground">
        {info?.target?.trim() || reference.name}
      </span>
      {badge !== null ? (
        <Badge variant="outline" size="sm" className="shrink-0 type-caption" mono>
          {badge}
        </Badge>
      ) : null}
    </>
  );
}

export function AnnotationReferencePreview({
  reference,
  resolveUrl,
}: {
  readonly reference: AnnotationReferenceDisplay;
  readonly resolveUrl?: ((url: string) => string) | undefined;
}) {
  const info = annotationReferenceInfoOf(reference);
  if (info === undefined) {
    return <div className="type-caption text-muted-foreground">Annotated image attached to prompt.</div>;
  }
  const preview = annotationPreviewUrl(info, resolveUrl);
  const notes = Array.from(new Set(info.notes ?? []));
  const visibleNotes = notes.slice(0, ANNOTATION_REFERENCE_LIMITS.visibleNotes);
  const dimensions =
    info.image !== undefined ? `${Math.round(info.image.width)} × ${Math.round(info.image.height)}` : null;
  const target = info.target?.trim() || reference.name;
  const detail = reference.detail.trim();
  const markBadge = annotationMarkBadge(info) ?? 'No marks';
  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center gap-1.5">
        <Badge variant="secondary" size="sm" className="type-caption">
          {annotationSurfaceLabel(info.surface)}
        </Badge>
        <Badge variant="outline" size="sm" className="type-caption">
          {markBadge}
        </Badge>
        {notes.length > 0 ? (
          <Badge variant="outline" size="sm" className="type-caption">
            {notes.length} note{notes.length === 1 ? '' : 's'}
          </Badge>
        ) : null}
      </div>

      {preview !== undefined ? (
        <div className="overflow-hidden rounded-lg border border-border bg-muted/35">
          <img src={preview} alt={target} loading="lazy" className="max-h-56 w-full object-contain" />
        </div>
      ) : null}

      <div className="min-w-0 space-y-0.5">
        <div className="truncate type-label text-foreground" title={target}>
          {target}
        </div>
        {detail !== '' && detail !== target ? (
          <div className="truncate type-caption text-muted-foreground" title={detail}>
            {detail}
          </div>
        ) : null}
        {info.url !== undefined && info.url !== detail ? (
          <div className="truncate type-identifier text-muted-foreground" title={info.url}>
            {info.url}
          </div>
        ) : null}
        {dimensions !== null ? (
          <div className="type-caption text-muted-foreground">{dimensions} px source</div>
        ) : null}
      </div>

      {notes.length > 0 ? (
        <div className="space-y-1.5 rounded-md border border-border bg-muted/25 p-2">
          <div className="type-caption font-medium text-muted-foreground">Notes</div>
          <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
            {visibleNotes.map((note) => {
              const numbered = /^(\d+)\.\s+(.+)$/.exec(note);
              return (
                <li key={note} className="flex min-w-0 items-start gap-1.5 type-caption text-foreground">
                  {numbered !== null ? (
                    <span
                      className="mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full bg-primary type-caption font-semibold tabular-nums text-primary-foreground"
                      aria-hidden="true"
                    >
                      {numbered[1]}
                    </span>
                  ) : (
                    <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-primary" aria-hidden="true" />
                  )}
                  <span className="min-w-0 break-words">{numbered !== null ? numbered[2] : note}</span>
                </li>
              );
            })}
          </ul>
          {notes.length > visibleNotes.length ? (
            <div className="type-caption text-muted-foreground">
              +{notes.length - visibleNotes.length} more
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="type-caption text-muted-foreground">
        Drag into or within the prompt to order annotation context.
      </div>
    </div>
  );
}

export type AnnotationDisplayReference = Pick<PromptReference, 'name' | 'detail' | 'data'> & {
  readonly annotation?: unknown;
};

/** Client presentation spec contributed by annotation-enabled plugins. */
export const annotationPromptReferencePresentation: PromptReferencePresentationSpec = {
  kind: 'annotation',
  label: 'Annotation',
  tone: 'neutral',
  draggable: true,
  placeable: true,
  sans: true,
  displayText: (reference) => reference.detail,
  renderIcon: ({ reference, layout, resolveUrl }) => (
    <AnnotationReferenceIcon
      info={annotationReferenceInfoOf(reference)}
      resolveUrl={resolveUrl}
      size={layout === 'inline' ? 14 : 13}
    />
  ),
  renderChipContent: ({ reference, resolveUrl }) => (
    <AnnotationReferenceChipContent reference={reference} resolveUrl={resolveUrl} />
  ),
  renderPreview: ({ reference, resolveUrl }) => (
    <AnnotationReferencePreview reference={reference} resolveUrl={resolveUrl} />
  ),
};

let registerReferenceUiShared: ((sdk: Pick<ClientPluginSdk, 'extensions'>) => () => void) | null = null;

/**
 * Register the annotation reference UI contribution from an annotation plugin.
 * Shared ref-counted across active plugins so the global id owns one live
 * registration and each plugin lifecycle can dispose independently.
 */
export function registerAnnotationReferenceUi(sdk: Pick<ClientPluginSdk, 'extensions'>): () => void {
  registerReferenceUiShared ??= createRefCountedRegistration<Pick<ClientPluginSdk, 'extensions'>>(
    (target) =>
      target.extensions.contribute<PromptReferencePresentationSpec>('composer.promptReference', {
        id: 'kind:annotation',
        spec: annotationPromptReferencePresentation,
      }),
    { sharedKey: 'annotationReferenceUi' },
  );
  return registerReferenceUiShared(sdk);
}
