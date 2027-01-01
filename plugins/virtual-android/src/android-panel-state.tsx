import { Button, EmptyState, Spinner } from '@dirijen/web-sdk/ui';
import { AndroidLogo, ArrowsClockwise, WarningCircle } from '@phosphor-icons/react';

export type AndroidPanelStateKind = 'empty' | 'loading' | 'error';

export interface AndroidPanelStateProps {
  readonly kind: AndroidPanelStateKind;
  readonly busy: boolean;
  readonly errorMessage?: string | null | undefined;
  readonly onRetry: () => void;
  readonly compact?: boolean;
}

/** Quiet watermark states rendered directly below the single-row device toolbar. */
export function AndroidPanelState({ kind, busy, errorMessage, onRetry }: AndroidPanelStateProps) {
  return (
    <div
      data-slot="android-panel-state"
      data-kind={kind}
      className="flex min-h-0 flex-1 flex-col items-center justify-center px-4 py-8"
    >
      {kind === 'empty' ? (
        <EmptyState
          variant="watermark"
          icon={<AndroidLogo size={26} aria-hidden="true" />}
          title="No device connected"
          hint="Connect an Android device over USB or start an emulator."
          action={
            <Button
              type="button"
              variant="outline"
              size="xs"
              responsiveTouch
              disabled={busy}
              onClick={onRetry}
            >
              <ArrowsClockwise size={13} aria-hidden="true" />
              Refresh devices
            </Button>
          }
        />
      ) : null}
      {kind === 'loading' ? (
        <EmptyState
          variant="watermark"
          icon={<Spinner size={22} />}
          title="Starting mirror…"
          hint="Waiting for the device to respond."
        />
      ) : null}
      {kind === 'error' ? (
        <EmptyState
          variant="watermark"
          icon={<WarningCircle size={24} aria-hidden="true" />}
          title="Mirror error"
          hint={
            errorMessage !== undefined && errorMessage !== null && errorMessage.trim() !== ''
              ? errorMessage
              : 'Retry to restart the mirror.'
          }
          action={
            <Button
              type="button"
              variant="outline"
              size="xs"
              responsiveTouch
              disabled={busy}
              onClick={onRetry}
            >
              <ArrowsClockwise size={13} aria-hidden="true" />
              Retry
            </Button>
          }
        />
      ) : null}
    </div>
  );
}
