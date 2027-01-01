import { useTouchOrCompact } from '@dirijen/web-sdk/client/hooks/use-compact-viewport';
import { defineSurface, IconButton, Spinner } from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { ArrowUp, Warning } from '@phosphor-icons/react';
import { SendRing, type SendRingContext, type SendRingTone } from './composer-send-ring.tsx';
import type { BusyBehaviour, ComposerToolbarSubmission } from './types.ts';

const BUTTON_CLASS = 'size-7.5 shrink-0 touch-or-compact:size-11 touch-hit-area';
/** Empty-draft pill: a 32px ring around a 24px button (design Pill). */
const PILL_BUTTON_CLASS = 'size-6 shrink-0 touch-or-compact:size-11 touch-hit-area';

/** Picks the ring tone from live submit state; the first matching condition wins. */
function sendRingTone({
  canSubmit,
  coordinationBlocked,
  hasAttachmentErrors,
  uploadingAny,
  sending,
}: {
  readonly canSubmit: boolean;
  readonly coordinationBlocked: boolean | undefined;
  readonly hasAttachmentErrors: boolean;
  readonly uploadingAny: boolean;
  readonly sending: ComposerToolbarSubmission['sending'];
}): SendRingTone {
  if (coordinationBlocked) return 'blocked';
  if (hasAttachmentErrors) return 'critical';
  if (uploadingAny) return 'uploading';
  if (sending === 'send') return 'sending';
  return canSubmit ? 'idle' : 'disabled';
}

export const ComposerSendControls = defineSurface('composer.sendControls', ComposerSendControlsView);

function ComposerSendControlsView({
  busy,
  stopping,
  canSubmit,
  hasContent,
  uploadingAny,
  hasAttachmentErrors,
  sending,
  delegationCount,
  coordinationBlocked,
  onSend,
  onStop,
  compact = false,
  context,
}: {
  readonly compact?: boolean | undefined;
  /** Context window occupancy for the ring around the button. */
  readonly context?: SendRingContext | undefined;
  readonly busy: boolean;
  readonly stopping: boolean;
  readonly canSubmit: boolean;
  readonly hasContent: boolean;
  readonly uploadingAny: boolean;
  readonly hasAttachmentErrors: boolean;
  readonly sending: ComposerToolbarSubmission['sending'];
  readonly delegationCount?: number | undefined;
  readonly coordinationBlocked?: boolean | undefined;
  readonly onSend: (onBusy?: BusyBehaviour) => void;
  readonly onStop: () => void;
}) {
  const touchOrCompact = useTouchOrCompact();
  const iconSize = compact ? 12 : 14;
  // A draft typed during a running turn sends as "Send next", so the arrow takes over from Stop.
  if (busy && !hasContent) {
    return (
      <SendRing tone="streaming" compact={compact} context={context}>
        <IconButton
          type="button"
          variant="default"
          size="icon-sm"
          shape="pill"
          onClick={onStop}
          loading={stopping}
          disabled={stopping}
          label={stopping ? 'Stopping…' : 'Stop the running turn'}
          className={cn(compact ? PILL_BUTTON_CLASS : BUTTON_CLASS, 'data-[loading]:disabled:opacity-100')}
        >
          <span aria-hidden="true" className="size-2.25 rounded-xs bg-primary-foreground" />
        </IconButton>
      </SendRing>
    );
  }

  const tone = sendRingTone({ canSubmit, coordinationBlocked, hasAttachmentErrors, uploadingAny, sending });
  const blocked = tone === 'blocked';
  return (
    <SendRing tone={tone} compact={compact} context={context}>
      <IconButton
        type="button"
        size="icon-sm"
        shape="pill"
        variant={blocked ? 'destructive' : 'default'}
        onClick={() => onSend(busy ? 'queue' : undefined)}
        loading={sending === 'send'}
        disabled={!canSubmit}
        label={
          coordinationBlocked
            ? 'Fix handoff issues before sending'
            : delegationCount !== undefined && delegationCount > 0
              ? `Send & delegate ${delegationCount}`
              : 'Send prompt'
        }
        // The disc stays solid while disabled (empty draft, uploading, sending): the design
        // shows it black; the disabled attribute alone blocks clicks.
        className={cn(compact ? PILL_BUTTON_CLASS : BUTTON_CLASS, 'disabled:opacity-100')}
        title={
          coordinationBlocked
            ? 'Fix handoff issues before sending'
            : uploadingAny
              ? 'Waiting for uploads to finish…'
              : hasAttachmentErrors
                ? 'Remove failed attachments before sending'
                : sending === 'send'
                  ? 'Sending…'
                  : delegationCount !== undefined && delegationCount > 0
                    ? `Send & delegate ${delegationCount}${touchOrCompact ? '' : ' (Enter)'}`
                    : touchOrCompact
                      ? 'Send message'
                      : 'Send message (Enter)'
        }
      >
        {blocked ? (
          <Warning size={iconSize} aria-hidden="true" />
        ) : uploadingAny ? (
          <Spinner size={iconSize} />
        ) : (
          <ArrowUp size={iconSize} aria-hidden="true" />
        )}
      </IconButton>
    </SendRing>
  );
}
