import { useTouchOrCompact } from '@dirijen/web-sdk/client/hooks/use-compact-viewport';
import { IconButton } from '@dirijen/web-sdk/ui';
import { ArrowUp, Stop } from '@phosphor-icons/react';
import type { BusyBehaviour, ComposerToolbarSubmission } from './types.ts';

export function ComposerSendControls({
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
}: {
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
  return busy ? (
    <IconButton
      type="button"
      variant="destructive"
      size="icon-sm"
      shape="pill"
      onClick={onStop}
      loading={stopping}
      disabled={stopping}
      label={stopping ? 'Stopping…' : 'Stop the running turn'}
      className="size-8 shrink-0 touch-or-compact:size-9"
    >
      <Stop size={13} weight="fill" aria-hidden="true" />
    </IconButton>
  ) : (
    <IconButton
      type="button"
      size="icon-sm"
      shape="pill"
      variant={hasContent ? 'default' : 'secondary'}
      onClick={() => onSend()}
      loading={sending === 'send'}
      disabled={!canSubmit}
      label={
        coordinationBlocked
          ? 'Fix handoff issues before sending'
          : delegationCount !== undefined && delegationCount > 0
            ? `Send & delegate ${delegationCount}`
            : 'Send prompt'
      }
      className="size-8 shrink-0 touch-or-compact:size-9"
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
      <ArrowUp size={15} aria-hidden="true" />
    </IconButton>
  );
}
