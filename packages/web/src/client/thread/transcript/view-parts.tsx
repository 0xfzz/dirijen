import type { Message, Session } from '@dirijen/web-sdk';
import { Button, defineSurface, Skeleton } from '@dirijen/web-sdk/ui';
import { CircleNotch, ClockCounterClockwise } from '@phosphor-icons/react';
import type { RefObject } from 'react';
import { ThreadEmptyCanvas } from '../thread-empty-canvas.tsx';
import { MessageRow } from '../transcript-message-row.tsx';
import { rowGapAfter, type VirtualWindow } from '../virtual-transcript.ts';

export const TranscriptEarlierControls = defineSurface('transcript.earlier', TranscriptEarlierControlsView);

function TranscriptEarlierControlsView({
  visible,
  isVirtual,
  hiddenCount,
  showEarlier,
  hasOlder,
  onLoadOlder,
  loadingOlder,
}: {
  /** Reserve the fixed slot only once a transcript exists. */
  visible: boolean;
  isVirtual: boolean;
  hiddenCount: number;
  showEarlier: () => void;
  hasOlder: boolean;
  onLoadOlder: (() => void) | undefined;
  loadingOlder: boolean;
}) {
  if (!visible) return null;
  const showEarlierButton = !isVirtual && hiddenCount > 0 && !loadingOlder;
  const showLoadButton = (hasOlder || loadingOlder) && !showEarlierButton;
  if (!showEarlierButton && !showLoadButton) return null;
  return (
    // Normal document flow keeps history controls out of readable transcript text.
    <div
      data-slot="transcript-earlier-controls"
      aria-live="polite"
      className="flex h-10 shrink-0 items-center justify-center bg-background"
    >
      {showEarlierButton ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={showEarlier}
          className="bg-card shadow-elev-1 touch-or-compact:min-h-11"
        >
          {`Show earlier messages (${hiddenCount} older)`}
        </Button>
      ) : null}
      {showLoadButton ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={onLoadOlder}
          disabled={loadingOlder || onLoadOlder === undefined}
          aria-busy={loadingOlder}
          className="h-7 gap-1.5 rounded-full bg-card px-3 text-ui-xs font-normal shadow-elev-1 touch-or-compact:min-h-11"
        >
          {loadingOlder ? (
            <>
              <CircleNotch size={12} className="animate-spin" aria-hidden="true" />
              <span>Loading earlier messages…</span>
            </>
          ) : (
            <>
              <ClockCounterClockwise size={12} aria-hidden="true" />
              <span>Load earlier messages</span>
            </>
          )}
        </Button>
      ) : null}
    </div>
  );
}

export const TranscriptLoadingPlaceholder = defineSurface(
  'transcript.loading',
  TranscriptLoadingPlaceholderView,
);

function TranscriptLoadingPlaceholderView(_: { loading: boolean }) {
  return (
    <div className="mx-auto flex w-full max-w-(--chat-content-max-width) flex-col items-center gap-6 py-6">
      <div
        role="status"
        className="inline-flex h-7 items-center gap-2 rounded-full border border-border bg-card px-3 text-ui-xs text-muted-foreground shadow-elev-1"
      >
        <CircleNotch size={12} className="shrink-0 animate-spin" aria-hidden="true" />
        <span>Loading conversation…</span>
      </div>
      <div className="w-full space-y-6">
        {[0, 1, 2].map((row) => (
          <div key={row} className="flex items-start gap-3">
            <Skeleton className="size-7 shrink-0 rounded-full" />
            <div className="min-w-0 flex-1 space-y-2.5 pt-1">
              <Skeleton className="h-2.5 w-1/3 rounded-full" />
              <Skeleton className="h-2.5 w-1/2 rounded-full" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function TranscriptEmptyView({
  busy,
  session,
  branchLabel,
  dirtyCount,
  onSelectStarter,
}: {
  readonly busy: boolean;
  readonly session: Session | undefined;
  readonly branchLabel: string | null | undefined;
  readonly dirtyCount: number;
  readonly onSelectStarter: ((prompt: string) => void) | undefined;
}) {
  return (
    <div className="my-auto pb-[6vh] touch-or-compact:my-0 touch-or-compact:mt-auto touch-or-compact:pb-2">
      <ThreadEmptyCanvas
        session={session}
        branchLabel={branchLabel}
        dirtyCount={dirtyCount}
        busy={busy}
        onSelectStarter={onSelectStarter}
      />
    </div>
  );
}

const TranscriptEmptySurface = defineSurface('transcript.empty', TranscriptEmptyView);

export function TranscriptEmptyPlaceholder({
  busy,
  session,
  emptyBranchLabel,
  emptyDirtyCount,
  onSelectStarter,
}: {
  busy: boolean;
  session: Session | undefined;
  emptyBranchLabel: string | null | undefined;
  emptyDirtyCount: number;
  onSelectStarter: ((prompt: string) => void) | undefined;
}) {
  return (
    <TranscriptEmptySurface
      busy={busy}
      session={session}
      branchLabel={emptyBranchLabel}
      dirtyCount={emptyDirtyCount}
      onSelectStarter={onSelectStarter}
    />
  );
}

export function TranscriptVirtualBody({
  virtualBodyRef,
  messages,
  virtualWindow,
  resolveAttachmentUrl,
  busy = false,
}: {
  virtualBodyRef: RefObject<HTMLDivElement | null>;
  messages: readonly Message[];
  virtualWindow: VirtualWindow;
  resolveAttachmentUrl?: ((url: string) => string) | undefined;
  busy?: boolean | undefined;
}) {
  const lastIndex = messages.length - 1;
  return (
    // Virtual body: spacers carry the unmounted rows' estimated / measured
    // heights; each mounted row wrapper carries the fixed gap (ROW_GAP_PX
    // margin) the spacer math assumes. Virtualization already windows long
    // transcripts; rows themselves stay plain so offscreen measurements match
    // mounted heights (content-visibility placeholders caused wheel jitter).
    <div ref={virtualBodyRef}>
      {virtualWindow.topSpacerPx > 0 ? (
        <div aria-hidden="true" data-virtual-spacer="top" style={{ height: virtualWindow.topSpacerPx }} />
      ) : null}
      {messages.slice(virtualWindow.startIndex, virtualWindow.endIndex).map((message, offset) => {
        const index = virtualWindow.startIndex + offset;
        const isLatest = index === lastIndex;
        return (
          <div
            key={message.id}
            data-virtual-row-id={message.id}
            style={{ marginBottom: rowGapAfter(message) }}
          >
            <MessageRow
              message={message}
              resolveAttachmentUrl={resolveAttachmentUrl}
              live={busy && isLatest}
              autoOpenFailed={isLatest}
            />
          </div>
        );
      })}
      {virtualWindow.bottomSpacerPx > 0 ? (
        <div
          aria-hidden="true"
          data-virtual-spacer="bottom"
          style={{ height: virtualWindow.bottomSpacerPx }}
        />
      ) : null}
    </div>
  );
}

export const TranscriptBusyIndicator = defineSurface('transcript.busy', TranscriptBusyIndicatorView);

function TranscriptBusyIndicatorView() {
  return (
    <div role="status" className="flex items-center gap-2 text-ui-xs text-muted-foreground">
      <CircleNotch size={13} className="shrink-0 animate-spin text-info" aria-hidden="true" />
      <span>Working…</span>
    </div>
  );
}
