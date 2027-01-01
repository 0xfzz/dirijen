/**
 * Visible pending-artifact handoff bar mounted above both the active session
 * composer and `/` (New chat). Never auto-dumps untargeted or orphaned items
 * into the wrong conversation; users explicitly Attach here, Attach all, or
 * Discard, and failed uploads remain in the bar for retry.
 */
import type { Session } from '@dirijen/web-sdk';
import type { PendingComposerArtifact } from '@dirijen/web-sdk/client';
import { useClientRuntime } from '@dirijen/web-sdk/client/plugins/react';
import { Badge, Button, defineSurface, IconButton, Spinner } from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { CaretDown, CaretUp, Check, ImageSquare, Paperclip, Trash, X } from '@phosphor-icons/react';
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';

export interface PendingArtifactsBarProps {
  readonly items: readonly PendingComposerArtifact[];
  /** Live non-archived sessions used to display target names (e.g. `For "Chat A"`). */
  readonly sessions?: readonly Session[] | undefined;
  /** Session id currently open in this composer, if any. */
  readonly currentSessionId?: string | undefined;
  /** Artifact ids marked to attach on send (used on `/` New chat before session exists). */
  readonly stagedIds?: ReadonlySet<string> | undefined;
  /** Artifact ids currently uploading/attaching. */
  readonly busyIds?: ReadonlySet<string> | undefined;
  readonly onAttachOne: (id: string) => void;
  readonly onAttachAll?: (() => void) | undefined;
  readonly onUnstageOne?: ((id: string) => void) | undefined;
  readonly onDiscardOne: (id: string) => void;
  readonly onDiscardAll?: (() => void) | undefined;
  readonly className?: string | undefined;
}

function useBlobPreviewUrl(blob: Blob, mediaType?: string | undefined): string | null {
  const isImage = (mediaType ?? blob.type).startsWith('image/') && blob.size > 0;
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!isImage || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
      setUrl(null);
      return;
    }
    const created = URL.createObjectURL(blob);
    setUrl(created);
    return () => {
      URL.revokeObjectURL(created);
    };
  }, [blob, isImage]);
  return url;
}

function targetSessionLabel(
  item: PendingComposerArtifact,
  currentSessionId: string | undefined,
  sessionMap: ReadonlyMap<string, Session>,
): string | null {
  if (item.targetSessionId === undefined || item.targetSessionId === currentSessionId) return null;
  const session = sessionMap.get(item.targetSessionId);
  if (session === undefined) return null;
  const title = session.title?.trim();
  if (title !== undefined && title !== '') return title;
  const parts = session.cwd.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? session.id.slice(0, 8);
}

function ArtifactThumbnail({
  blob,
  mediaType,
}: {
  readonly blob: Blob;
  readonly mediaType?: string | undefined;
}) {
  const previewUrl = useBlobPreviewUrl(blob, mediaType);
  return (
    <div className="flex size-8 shrink-0 items-center justify-center overflow-hidden rounded-md border border-border-subtle bg-surface-subtle text-muted-foreground">
      {previewUrl !== null ? (
        <img src={previewUrl} alt="" className="size-full object-cover" />
      ) : (
        <ImageSquare size={15} aria-hidden="true" />
      )}
    </div>
  );
}

function PendingArtifactRow({
  item,
  targetLabel,
  staged,
  busy,
  onAttachOne,
  onUnstageOne,
  onDiscardOne,
}: {
  readonly item: PendingComposerArtifact;
  readonly targetLabel: string | null;
  readonly staged: boolean;
  readonly busy: boolean;
  readonly onAttachOne: (id: string) => void;
  readonly onUnstageOne?: ((id: string) => void) | undefined;
  readonly onDiscardOne: (id: string) => void;
}) {
  const title = item.label?.trim() || item.fileName;
  const detail = item.detail?.trim() || '';
  return (
    <div data-ui="pending-artifact-row" className="flex min-w-0 items-center gap-2.5 px-2.5 py-2">
      <ArtifactThumbnail blob={item.blob} mediaType={item.mediaType} />
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="truncate type-label text-foreground">{title}</span>
          {staged ? (
            <Badge variant="info-subtle" className="shrink-0">
              <Check size={11} aria-hidden="true" />
              <span>Will attach</span>
            </Badge>
          ) : null}
        </div>
        {detail !== '' || targetLabel !== null ? (
          <p className="m-0 truncate type-caption text-muted-foreground">
            {targetLabel !== null ? `For "${targetLabel}"` : ''}
            {targetLabel !== null && detail !== '' ? ' · ' : ''}
            {detail}
          </p>
        ) : null}
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        {staged && onUnstageOne !== undefined ? (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={busy}
            onClick={() => onUnstageOne(item.id)}
          >
            Remove
          </Button>
        ) : (
          <Button
            type="button"
            variant="secondary"
            size="xs"
            disabled={busy}
            onClick={() => onAttachOne(item.id)}
            className="gap-1"
          >
            {busy ? <Spinner size={12} /> : <Paperclip size={12} aria-hidden="true" />}
            <span>Attach here</span>
          </Button>
        )}
        <IconButton
          label={`Discard ${title}`}
          variant="ghost"
          size="icon-sm"
          disabled={busy}
          onClick={() => onDiscardOne(item.id)}
          className="text-muted-foreground hover:text-destructive"
        >
          <X size={14} aria-hidden="true" />
        </IconButton>
      </div>
    </div>
  );
}

function PendingArtifactsBarView({
  items,
  sessions,
  currentSessionId,
  stagedIds,
  busyIds,
  onAttachOne,
  onAttachAll,
  onUnstageOne,
  onDiscardOne,
  onDiscardAll,
  className,
}: PendingArtifactsBarProps) {
  const runtime = useClientRuntime();
  const hostState = useSyncExternalStore(
    runtime.hostStore.subscribe,
    runtime.hostStore.getState,
    runtime.hostStore.getState,
  );
  const [expanded, setExpanded] = useState(false);
  const effectiveSessions = sessions ?? hostState.sessions;
  const sessionMap = useMemo(() => {
    const map = new Map<string, Session>();
    for (const session of effectiveSessions) map.set(session.id, session);
    return map;
  }, [effectiveSessions]);

  if (items.length === 0) return null;

  const first = items[0];
  const anyBusy = busyIds !== undefined && items.some((item) => busyIds.has(item.id));
  const allStaged =
    stagedIds !== undefined && items.length > 0 && items.every((item) => stagedIds.has(item.id));

  if (items.length === 1 && first !== undefined) {
    return (
      <div
        data-ui="pending-artifacts-bar"
        className={cn(
          'mb-2 overflow-hidden rounded-xl border border-border-subtle bg-card shadow-elev-1',
          className,
        )}
      >
        <PendingArtifactRow
          item={first}
          targetLabel={targetSessionLabel(first, currentSessionId, sessionMap)}
          staged={stagedIds?.has(first.id) === true}
          busy={busyIds?.has(first.id) === true}
          onAttachOne={onAttachOne}
          onUnstageOne={onUnstageOne}
          onDiscardOne={onDiscardOne}
        />
      </div>
    );
  }

  return (
    <div
      data-ui="pending-artifacts-bar"
      className={cn(
        'mb-2 overflow-hidden rounded-xl border border-border-subtle bg-card shadow-elev-1',
        className,
      )}
    >
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 px-2.5 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <Badge variant="info-subtle" className="shrink-0">
            <Paperclip size={11} aria-hidden="true" />
            <span>{items.length}</span>
          </Badge>
          <span className="truncate type-label text-foreground">{items.length} pending annotations</span>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={() => setExpanded((prev) => !prev)}
            className="gap-1 text-muted-foreground"
          >
            <span>{expanded ? 'Hide' : 'Show'}</span>
            {expanded ? <CaretUp size={12} aria-hidden="true" /> : <CaretDown size={12} aria-hidden="true" />}
          </Button>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {!allStaged && onAttachAll !== undefined ? (
            <Button type="button" variant="secondary" size="xs" disabled={anyBusy} onClick={onAttachAll}>
              {anyBusy ? <Spinner size={12} /> : null}
              <span>Attach all</span>
            </Button>
          ) : null}
          {onDiscardAll !== undefined ? (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              disabled={anyBusy}
              onClick={onDiscardAll}
              className="gap-1 text-muted-foreground hover:text-destructive"
            >
              <Trash size={12} aria-hidden="true" />
              <span>Discard all</span>
            </Button>
          ) : null}
        </div>
      </div>
      {expanded ? (
        <div className="divide-y divide-border-subtle border-t border-border-subtle">
          {items.map((item) => (
            <PendingArtifactRow
              key={item.id}
              item={item}
              targetLabel={targetSessionLabel(item, currentSessionId, sessionMap)}
              staged={stagedIds?.has(item.id) === true}
              busy={busyIds?.has(item.id) === true}
              onAttachOne={onAttachOne}
              onUnstageOne={onUnstageOne}
              onDiscardOne={onDiscardOne}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}

export const PendingArtifactsBar = defineSurface('composer.pendingArtifacts', PendingArtifactsBarView);
