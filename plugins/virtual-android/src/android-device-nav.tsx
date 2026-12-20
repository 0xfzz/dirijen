import { IconButton } from '@dirijen/web-sdk/ui';
import { CaretLeft, House, Power, SquaresFour } from '@phosphor-icons/react';
import type { AndroidNavAction } from './shared.ts';

export interface AndroidDeviceNavProps {
  readonly disabled: boolean;
  readonly onNav: (action: AndroidNavAction) => void;
}

/** Dedicated device-key bar kept separate from session lifecycle controls. */
export function AndroidDeviceNav({ disabled, onNav }: AndroidDeviceNavProps) {
  return (
    <div
      role="toolbar"
      aria-label="Android device navigation"
      data-slot="android-device-nav"
      className="flex shrink-0 items-center justify-center gap-1 border-t border-border bg-background/95 px-2 py-1 touch-or-compact:py-1.5"
    >
      <IconButton
        label="Android Back"
        variant="ghost"
        size="icon-sm"
        disabled={disabled}
        onClick={() => onNav('back')}
      >
        <CaretLeft size={16} aria-hidden="true" />
      </IconButton>
      <IconButton
        label="Android Home"
        variant="ghost"
        size="icon-sm"
        disabled={disabled}
        onClick={() => onNav('home')}
      >
        <House size={15} aria-hidden="true" />
      </IconButton>
      <IconButton
        label="Android Recents"
        variant="ghost"
        size="icon-sm"
        disabled={disabled}
        onClick={() => onNav('app-switch')}
      >
        <SquaresFour size={15} aria-hidden="true" />
      </IconButton>
      <IconButton
        label="Android Power"
        variant="ghost"
        size="icon-sm"
        disabled={disabled}
        onClick={() => onNav('power')}
      >
        <Power size={15} aria-hidden="true" />
      </IconButton>
    </div>
  );
}
