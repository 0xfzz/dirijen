import { Button, MediaStage, Spinner } from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { AndroidLogo, ArrowsClockwise } from '@phosphor-icons/react';
import type { KeyboardEventHandler, PointerEventHandler, ReactNode, RefObject } from 'react';
import type { AndroidStreamMetadata } from './android-view-helpers.ts';

/** `live` mirrors the device; the others show quiet placeholders inside the phone bezel. */
export type AndroidStageKind = 'live' | 'no-device' | 'stopped' | 'not-started';

export interface AndroidStageProps {
  readonly kind: AndroidStageKind;
  readonly deviceName: string;
  readonly deviceSerial?: string | undefined;
  readonly readyCount: number;
  readonly busy: boolean;
  readonly hasFrame?: boolean | undefined;
  readonly annotationOpen: boolean;
  readonly canvasRef: RefObject<HTMLCanvasElement | null>;
  readonly onPointerDown: PointerEventHandler<HTMLCanvasElement>;
  readonly onPointerMove: PointerEventHandler<HTMLCanvasElement>;
  readonly onPointerUp: PointerEventHandler<HTMLCanvasElement>;
  readonly onPointerCancel: PointerEventHandler<HTMLCanvasElement>;
  readonly onKeyDown: KeyboardEventHandler<HTMLCanvasElement>;
  readonly onKeyUp: KeyboardEventHandler<HTMLCanvasElement>;
  readonly onRefresh: () => void;
  readonly metadata: AndroidStreamMetadata | null;
  /** Bottom device-key bar, rendered beneath the phone while mirroring. */
  readonly nav?: ReactNode;
  /** Phone panel: the mirrored screen alone, without a drawn phone around it. */
  readonly bare?: boolean;
}

/** Phone bezel that keeps the device's portrait proportion; softens while idle. */
export function AndroidPhone({
  live = false,
  children,
}: {
  readonly live?: boolean;
  readonly children: ReactNode;
}) {
  return (
    <div
      data-slot="android-phone"
      className={cn(
        'virtual-android-phone flex h-full max-h-full min-h-0 max-w-full flex-col overflow-hidden border',
        live ? 'border-border bg-background shadow-elev-2' : 'border-border-subtle bg-surface-subtle/30',
      )}
    >
      <span
        aria-hidden="true"
        className={cn('mx-auto mt-3 h-1 w-16 shrink-0 rounded-full', live ? 'bg-border' : 'bg-border-subtle')}
      />
      <div className="relative flex min-h-0 flex-1 flex-col items-center justify-center">{children}</div>
    </div>
  );
}

function BareScreen({ children }: { readonly children: ReactNode }) {
  return (
    <div className="relative flex h-full min-h-0 w-full flex-col items-center justify-center">{children}</div>
  );
}

function PlaceholderScreen({
  kind,
  deviceName,
  deviceSerial,
  readyCount,
  busy,
  onRefresh,
}: {
  readonly kind: Exclude<AndroidStageKind, 'live'>;
  readonly deviceName: string;
  readonly deviceSerial?: string | undefined;
  readonly readyCount: number;
  readonly busy: boolean;
  readonly onRefresh: () => void;
}) {
  if (kind === 'no-device') {
    return (
      <div className="flex max-w-56 flex-col items-center gap-2 px-4 text-center">
        <AndroidLogo size={26} aria-hidden="true" className="text-muted-foreground/50" />
        <p className="type-label text-foreground">No Android device</p>
        <p className="type-caption text-muted-foreground">Connect over USB or start an emulator.</p>
        <Button
          type="button"
          variant="outline"
          size="xs"
          disabled={busy}
          onClick={onRefresh}
          className="mt-1"
        >
          <ArrowsClockwise size={13} aria-hidden="true" />
          Refresh devices
        </Button>
      </div>
    );
  }

  const hint =
    kind === 'stopped'
      ? readyCount > 0
        ? 'Select Start mirror to resume.'
        : 'Device is not ready to mirror.'
      : 'Open the menu above to start mirroring.';

  return (
    <div className="flex max-w-56 flex-col items-center gap-1.5 px-5 text-center">
      <AndroidLogo size={28} aria-hidden="true" className="mb-1 text-muted-foreground/50" />
      <p className="type-label max-w-full truncate text-foreground">{deviceName}</p>
      {deviceSerial !== undefined && deviceSerial !== '' && deviceSerial !== deviceName ? (
        <p className="type-caption max-w-full truncate tabular-nums text-muted-foreground/75">
          {deviceSerial}
        </p>
      ) : null}
      <p className="mt-1.5 type-caption text-muted-foreground">{hint}</p>
    </div>
  );
}

function AndroidStageContent(props: Omit<AndroidStageProps, 'nav' | 'bare'>) {
  if (props.kind !== 'live') {
    return (
      <PlaceholderScreen
        kind={props.kind}
        deviceName={props.deviceName}
        deviceSerial={props.deviceSerial}
        readyCount={props.readyCount}
        busy={props.busy}
        onRefresh={props.onRefresh}
      />
    );
  }
  const waitingForFrame = props.hasFrame === false;
  return (
    <div className="relative flex h-full w-full min-h-0 items-center justify-center">
      <canvas
        ref={props.canvasRef}
        tabIndex={props.annotationOpen ? -1 : 0}
        aria-label="Android device mirror"
        data-slot="virtual-android-canvas"
        data-streaming={props.metadata !== null ? 'true' : 'false'}
        className={cn(
          'virtual-android-canvas mx-auto h-full max-h-full w-full max-w-full object-contain outline-none focus-visible:ring-3 focus-visible:ring-ring/30',
          props.annotationOpen ? 'pointer-events-none' : 'touch-none',
        )}
        onPointerDown={props.onPointerDown}
        onPointerMove={props.onPointerMove}
        onPointerUp={props.onPointerUp}
        onPointerCancel={props.onPointerCancel}
        onKeyDown={props.onKeyDown}
        onKeyUp={props.onKeyUp}
        onContextMenu={(event) => event.preventDefault()}
      />
      {waitingForFrame ? (
        <div
          role="status"
          className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2 bg-background/90 px-4 text-center"
        >
          <Spinner size={22} />
          <p className="type-caption text-muted-foreground">Waiting for video frame…</p>
        </div>
      ) : null}
    </div>
  );
}

export function AndroidStage({ nav, bare = false, ...rest }: AndroidStageProps) {
  const live = rest.kind === 'live';
  const content = <AndroidStageContent {...rest} />;
  return (
    <MediaStage
      className={bare ? 'flex-col gap-0 p-0' : 'flex-col gap-3 bg-surface-subtle/30 px-4 py-5'}
      data-slot="virtual-android-stage"
    >
      <div className="flex min-h-0 w-full flex-1 items-center justify-center">
        {bare ? <BareScreen>{content}</BareScreen> : <AndroidPhone live={live}>{content}</AndroidPhone>}
      </div>
      {nav}
    </MediaStage>
  );
}
