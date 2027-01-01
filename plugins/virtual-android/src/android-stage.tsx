import { Button, MediaStage, StatusBadge, type StatusTone } from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { AndroidLogo, ArrowsClockwise, Play } from '@phosphor-icons/react';
import type { KeyboardEventHandler, PointerEventHandler, ReactNode, RefObject } from 'react';
import type { AndroidStreamMetadata } from './android-view-helpers.ts';

/** `live` mirrors the device; the others are the FigCraft placeholder screens inside the same phone bezel. */
export type AndroidStageKind = 'live' | 'no-device' | 'stopped' | 'not-started';

export interface AndroidStageProps {
  readonly kind: AndroidStageKind;
  readonly deviceLabel: string;
  readonly readyCount: number;
  readonly busy: boolean;
  readonly annotationOpen: boolean;
  readonly canvasRef: RefObject<HTMLCanvasElement | null>;
  readonly onPointerDown: PointerEventHandler<HTMLCanvasElement>;
  readonly onPointerMove: PointerEventHandler<HTMLCanvasElement>;
  readonly onPointerUp: PointerEventHandler<HTMLCanvasElement>;
  readonly onPointerCancel: PointerEventHandler<HTMLCanvasElement>;
  readonly onKeyDown: KeyboardEventHandler<HTMLCanvasElement>;
  readonly onKeyUp: KeyboardEventHandler<HTMLCanvasElement>;
  readonly onStart: () => void;
  readonly onRefresh: () => void;
  readonly metadata: AndroidStreamMetadata | null;
  /** Bottom device-key bar, rendered beneath the phone while mirroring. */
  readonly nav?: ReactNode;
  /** Phone panel: the mirrored screen alone, without a drawn phone around it. */
  readonly bare?: boolean;
}

interface PlaceholderCopy {
  readonly title: string;
  readonly badge: { readonly tone: StatusTone; readonly label: string };
  readonly hint: string;
}

function placeholderCopy(
  kind: Exclude<AndroidStageKind, 'live'>,
  deviceLabel: string,
  readyCount: number,
): PlaceholderCopy {
  if (kind === 'no-device') {
    return {
      title: 'No Android device',
      badge: { tone: 'warning', label: 'No device detected' },
      hint: 'Connect a device over USB or start an emulator, then refresh devices.',
    };
  }
  if (kind === 'stopped') {
    return {
      title: 'Mirror stopped',
      badge: { tone: 'neutral', label: `Stopped · ${readyCount} device ready` },
      hint: `${deviceLabel} is ready. Select Start mirror to resume.`,
    };
  }
  return {
    title: 'Mirror not started',
    badge: { tone: 'neutral', label: 'Not connected' },
    hint: `${deviceLabel} is selected. Start mirroring to view and annotate the live screen.`,
  };
}

/** Phone bezel that keeps the device's portrait proportion at any stage height. */
export function AndroidPhone({ children }: { readonly children: ReactNode }) {
  return (
    <div
      data-slot="android-phone"
      className="virtual-android-phone flex h-full max-h-full min-h-0 max-w-full flex-col overflow-hidden border-2 border-border bg-background"
    >
      <span aria-hidden="true" className="mx-auto mt-3 h-1 w-24 shrink-0 rounded-full bg-border" />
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
  deviceLabel,
  readyCount,
  busy,
  onStart,
  onRefresh,
}: {
  readonly kind: Exclude<AndroidStageKind, 'live'>;
  readonly deviceLabel: string;
  readonly readyCount: number;
  readonly busy: boolean;
  readonly onStart: () => void;
  readonly onRefresh: () => void;
}) {
  const copy = placeholderCopy(kind, deviceLabel, readyCount);
  return (
    <div className="flex max-w-56 flex-col items-center gap-2 px-4 text-center">
      <AndroidLogo size={22} aria-hidden="true" className="text-foreground" />
      <p className="type-label text-foreground">{copy.title}</p>
      <StatusBadge tone={copy.badge.tone} size="sm">
        {copy.badge.label}
      </StatusBadge>
      <p className="type-caption text-muted-foreground">{copy.hint}</p>
      {kind === 'no-device' ? (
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
      ) : null}
      {kind === 'not-started' ? (
        <div className="mt-1 flex flex-col items-center gap-1.5">
          <Button type="button" size="xs" disabled={busy} onClick={onStart}>
            <Play size={13} aria-hidden="true" />
            Start mirror
          </Button>
          <Button type="button" variant="outline" size="xs" disabled={busy} onClick={onRefresh}>
            <ArrowsClockwise size={13} aria-hidden="true" />
            Refresh devices
          </Button>
        </div>
      ) : null}
    </div>
  );
}

export function AndroidStage({
  kind,
  deviceLabel,
  readyCount,
  busy,
  annotationOpen,
  canvasRef,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onPointerCancel,
  onKeyDown,
  onKeyUp,
  onStart,
  onRefresh,
  metadata,
  nav,
  bare = false,
}: AndroidStageProps) {
  const Frame = bare ? BareScreen : AndroidPhone;
  return (
    <MediaStage
      className={bare ? 'flex-col gap-0 p-0' : 'flex-col gap-2 p-3'}
      data-slot="virtual-android-stage"
    >
      <div className="flex min-h-0 w-full flex-1 items-center justify-center">
        <Frame>
          {kind === 'live' ? (
            <canvas
              ref={canvasRef}
              tabIndex={annotationOpen ? -1 : 0}
              aria-label="Android device mirror"
              data-slot="virtual-android-canvas"
              data-streaming={metadata !== null ? 'true' : 'false'}
              className={cn(
                'virtual-android-canvas mx-auto h-full max-h-full w-full max-w-full object-contain outline-none focus-visible:ring-3 focus-visible:ring-ring/30',
                annotationOpen ? 'pointer-events-none' : 'touch-none',
              )}
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerUp}
              onPointerCancel={onPointerCancel}
              onKeyDown={onKeyDown}
              onKeyUp={onKeyUp}
              onContextMenu={(event) => event.preventDefault()}
            />
          ) : (
            <PlaceholderScreen
              kind={kind}
              deviceLabel={deviceLabel}
              readyCount={readyCount}
              busy={busy}
              onStart={onStart}
              onRefresh={onRefresh}
            />
          )}
        </Frame>
      </div>
      {nav}
    </MediaStage>
  );
}
