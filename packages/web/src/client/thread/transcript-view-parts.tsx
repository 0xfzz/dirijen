import type { Message, Session } from '@dirijen/web-sdk';
import { Button, Overridable, Skeleton } from '@dirijen/web-sdk/ui';
import { CircleNotch } from '@phosphor-icons/react';
import type { RefObject } from 'react';
import { ThreadEmptyCanvas } from './thread-empty-canvas.tsx';
import { MessageRow } from './transcript-message-row.tsx';
import { ROW_GAP_PX, type VirtualWindow } from './virtual-transcript.ts';

export function TranscriptEarlierControls({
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
    // Fixed-height sticky slot: swapping between Show earlier / Load earlier /
    // Loading earlier never changes message geometry or steals button focus.
    // Virtualization already mounts earlier rows as the reader scrolls up, so
    // the virtual transcript only exposes the real network fetch control.
    <div
      data-slot="transcript-earlier-controls"
      aria-live="polite"
      className="pointer-events-none sticky top-2 z-10 flex h-10 shrink-0 items-center justify-center"
    >
      {showEarlierButton ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={showEarlier}
          className="pointer-events-auto bg-card shadow-elev-1 touch-or-compact:min-h-9"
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
          className="pointer-events-auto bg-card shadow-elev-1 touch-or-compact:min-h-9"
        >
          {loadingOlder ? (
            <>
              <CircleNotch size={13} className="animate-spin" aria-hidden="true" />
              <span>Loading earlier messages…</span>
            </>
          ) : (
            'Load earlier messages'
          )}
        </Button>
      ) : null}
    </div>
  );
}

export function TranscriptLoadingPlaceholder({ loading }: { loading: boolean }) {
  return (
    <Overridable
      id="transcript.loading"
      props={{ loading }}
      fallback={() => (
        <div className="space-y-4 py-8">
          <div className="flex justify-end">
            <Skeleton className="h-10 w-56 rounded-2xl" />
          </div>
          <div className="space-y-2">
            <Skeleton className="h-4 w-3/4" />
            <Skeleton className="h-4 w-2/3" />
            <Skeleton className="h-4 w-1/2" />
          </div>
          <div className="text-center text-ui-xs text-muted-foreground">Loading conversation…</div>
        </div>
      )}
    />
  );
}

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
    <Overridable
      id="transcript.empty"
      props={{ busy, session, branchLabel: emptyBranchLabel, dirtyCount: emptyDirtyCount }}
      fallback={() => (
        <div className="my-auto pb-[6vh] touch-or-compact:my-0 touch-or-compact:mt-auto touch-or-compact:pb-2">
          <ThreadEmptyCanvas
            session={session}
            branchLabel={emptyBranchLabel}
            dirtyCount={emptyDirtyCount}
            busy={busy}
            onSelectStarter={onSelectStarter}
          />
        </div>
      )}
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
          <div key={message.id} data-virtual-row-id={message.id} style={{ marginBottom: ROW_GAP_PX }}>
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

export function TranscriptBusyIndicator() {
  return (
    <div role="status" className="flex items-center gap-2 text-ui-xs text-muted-foreground">
      <CircleNotch size={13} className="shrink-0 animate-spin text-info" aria-hidden="true" />
      <span>Working…</span>
    </div>
  );
}
