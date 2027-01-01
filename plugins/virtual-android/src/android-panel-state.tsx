import { Button, EmptyState, Spinner } from '@dirijen/web-sdk/ui';
import { AndroidLogo, ArrowsClockwise, WarningCircle } from '@phosphor-icons/react';

export type AndroidPanelStateKind = 'empty' | 'loading' | 'error';

export interface AndroidPanelStateProps {
  readonly kind: AndroidPanelStateKind;
  readonly busy: boolean;
  readonly onRetry: () => void;
  /** Retained for caller compatibility; desktop and compact sheets share one EmptyState card. */
  readonly compact?: boolean;
}

/** Panel data-state card shared by the no-device, starting, and failed-mirror states. */
export function AndroidPanelState({ kind, busy, onRetry }: AndroidPanelStateProps) {
  return (
    <div
      data-slot="android-panel-state"
      data-kind={kind}
      className="flex min-h-0 flex-1 flex-col items-center p-3 pt-12 @[360px]/workbench:pt-21"
    >
      {kind === 'empty' ? (
        <EmptyState
          variant="sheet"
          size="compact"
          iconTile={false}
          className="w-full"
          icon={<AndroidLogo size={20} aria-hidden="true" />}
          title="No device connected"
          hint="Connect an Android device over USB or start an emulator to mirror its screen."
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
          variant="sheet"
          size="compact"
          iconTile={false}
          className="w-full"
          icon={<Spinner size={20} />}
          title="Starting mirror"
          hint="Waiting for the device to respond."
        />
      ) : null}
      {kind === 'error' ? (
        <EmptyState
          variant="sheet"
          size="compact"
          iconTile={false}
          className="w-full"
          icon={<WarningCircle size={20} aria-hidden="true" />}
          title="Mirror error"
          hint="Retry to restart the mirror."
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
