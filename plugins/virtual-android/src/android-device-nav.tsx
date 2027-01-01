import { useCompactViewport } from '@dirijen/web-sdk/client/hooks/use-compact-viewport';
import { IconButton } from '@dirijen/web-sdk/ui';
import { CaretLeft, House, Power, SquaresFour } from '@phosphor-icons/react';
import type { AndroidNavAction } from './shared.ts';

export interface AndroidDeviceNavProps {
  readonly disabled: boolean;
  readonly onNav: (action: AndroidNavAction) => void;
}

/** Floating hardware-key pill on desktop; full-width touch bar on compact screens. */
export function AndroidDeviceNav({ disabled, onNav }: AndroidDeviceNavProps) {
  const compact = useCompactViewport();
  const size = compact ? 'icon-touch' : 'icon-sm';
  return (
    <div
      role="toolbar"
      aria-label="Android device navigation"
      data-slot="android-device-nav"
      className={
        compact
          ? 'flex w-full shrink-0 items-center justify-around border-t border-border bg-background/95 px-2 pb-[env(safe-area-inset-bottom)]'
          : 'flex shrink-0 items-center justify-center gap-1 rounded-full border border-border bg-card px-2 py-1 shadow-elev-1'
      }
    >
      <IconButton
        label="Android Back"
        variant="ghost"
        size={size}
        shape={compact ? 'default' : 'pill'}
        disabled={disabled}
        onClick={() => onNav('back')}
      >
        <CaretLeft size={16} aria-hidden="true" />
      </IconButton>
      <IconButton
        label="Android Home"
        variant="ghost"
        size={size}
        shape={compact ? 'default' : 'pill'}
        disabled={disabled}
        onClick={() => onNav('home')}
      >
        <House size={15} aria-hidden="true" />
      </IconButton>
      <IconButton
        label="Android Recents"
        variant="ghost"
        size={size}
        shape={compact ? 'default' : 'pill'}
        disabled={disabled}
        onClick={() => onNav('app-switch')}
      >
        <SquaresFour size={15} aria-hidden="true" />
      </IconButton>
      <IconButton
        label="Android Power"
        variant="ghost"
        size={size}
        shape={compact ? 'default' : 'pill'}
        disabled={disabled}
        onClick={() => onNav('power')}
      >
        <Power size={15} aria-hidden="true" />
      </IconButton>
    </div>
  );
}
