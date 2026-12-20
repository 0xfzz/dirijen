import { MediaFrame, MediaStage } from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import type { KeyboardEventHandler, PointerEventHandler, RefObject } from 'react';
import { AndroidDeviceList } from './android-device-list.tsx';
import type { AndroidStreamMetadata } from './android-view-helpers.ts';
import type { AndroidDevicesResponse } from './shared.ts';

export interface AndroidStageProps {
  readonly running: boolean;
  readonly annotationOpen: boolean;
  readonly devices: AndroidDevicesResponse | null;
  readonly selectedSerial: string;
  readonly busy: boolean;
  readonly onSelectDevice: (serial: string) => void;
  readonly onRefreshDevices: () => void;
  readonly canvasRef: RefObject<HTMLCanvasElement | null>;
  readonly onPointerDown: PointerEventHandler<HTMLCanvasElement>;
  readonly onPointerMove: PointerEventHandler<HTMLCanvasElement>;
  readonly onPointerUp: PointerEventHandler<HTMLCanvasElement>;
  readonly onPointerCancel: PointerEventHandler<HTMLCanvasElement>;
  readonly onKeyDown: KeyboardEventHandler<HTMLCanvasElement>;
  readonly onKeyUp: KeyboardEventHandler<HTMLCanvasElement>;
  readonly metadata: AndroidStreamMetadata | null;
}

export function AndroidStage({
  running,
  annotationOpen,
  devices,
  selectedSerial,
  busy,
  onSelectDevice,
  onRefreshDevices,
  canvasRef,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onPointerCancel,
  onKeyDown,
  onKeyUp,
  metadata,
}: AndroidStageProps) {
  if (!running) {
    return (
      <MediaStage className="overflow-auto">
        <AndroidDeviceList
          devices={devices}
          selectedSerial={selectedSerial}
          busy={busy}
          onSelect={onSelectDevice}
          onRefresh={onRefreshDevices}
        />
      </MediaStage>
    );
  }

  const hint = (
    <>
      <span className="touch-or-compact:hidden">
        Tap/click to touch · type for the device · wheel scrolls
      </span>
      <span className="hidden touch-or-compact:inline">Tap to touch · type for the device</span>
    </>
  );

  return (
    <MediaStage hint={hint}>
      <MediaFrame>
        <canvas
          ref={canvasRef}
          tabIndex={annotationOpen ? -1 : 0}
          aria-label="Android device mirror"
          data-slot="virtual-android-canvas"
          data-streaming={metadata !== null ? 'true' : 'false'}
          className={cn(
            'virtual-android-canvas mx-auto max-h-full max-w-full outline-none focus-visible:ring-3 focus-visible:ring-ring/30',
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
      </MediaFrame>
    </MediaStage>
  );
}
