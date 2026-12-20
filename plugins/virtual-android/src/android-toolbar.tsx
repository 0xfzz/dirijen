import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  IconButton,
  Select,
  WorkbenchToolbar,
} from '@dirijen/web-sdk/ui';
import {
  ArrowClockwise,
  ArrowSquareOut,
  ArrowsClockwise,
  Camera,
  DotsThree,
  Play,
  SpinnerGap,
  Stop,
} from '@phosphor-icons/react';
import type { AndroidDevicesResponse } from './shared.ts';

export interface AndroidToolbarProps {
  readonly variant: 'page' | 'panel';
  readonly devices: AndroidDevicesResponse | null;
  readonly selectedSerial: string;
  readonly activeSerial: string | null;
  readonly running: boolean;
  readonly busy: boolean;
  readonly annotationBusy: boolean;
  readonly onSelectSerial: (serial: string) => void;
  readonly onStart: () => void;
  readonly onRefresh: () => void;
  readonly onAnnotate: () => void;
  readonly onReconnect: () => void;
  readonly onStop: () => void;
  readonly onOpenFullPage?: (() => void) | undefined;
}

export function AndroidToolbar({
  variant,
  devices,
  selectedSerial,
  activeSerial,
  running,
  busy,
  annotationBusy,
  onSelectSerial,
  onStart,
  onRefresh,
  onAnnotate,
  onReconnect,
  onStop,
  onOpenFullPage,
}: AndroidToolbarProps) {
  const selectedDevice = devices?.devices.find((device) => device.serial === selectedSerial);
  const ready = selectedDevice?.state === 'device';
  const startLabel = !running
    ? 'Start mirror'
    : activeSerial === selectedSerial
      ? 'Restart mirror'
      : 'Switch device';

  const primary = (
    <div className="flex min-w-0 flex-1 items-center gap-1">
      <div className="min-w-48 flex-1">
        <Select
          value={selectedSerial}
          onValueChange={onSelectSerial}
          aria-label="Android device"
          options={
            devices?.devices.length
              ? devices.devices.map((device) => ({
                  value: device.serial,
                  label: `${device.model ?? device.serial} · ${device.serial} (${device.state})`,
                }))
              : [{ value: '', label: 'No devices detected' }]
          }
        />
      </div>
      <Button type="button" size="xs" disabled={busy || selectedSerial === '' || !ready} onClick={onStart}>
        {busy ? (
          <SpinnerGap size={13} className="animate-spin" aria-hidden="true" />
        ) : (
          <Play size={13} aria-hidden="true" />
        )}
        {startLabel}
      </Button>
    </div>
  );

  const directActions = (
    <div className="hidden items-center gap-1 @min-[640px]/workbench:flex">
      <IconButton
        label="Refresh Android devices"
        variant="ghost"
        size="icon-sm"
        disabled={busy}
        onClick={onRefresh}
      >
        <ArrowsClockwise size={15} aria-hidden="true" />
      </IconButton>
      {running ? (
        <>
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={busy || annotationBusy}
            onClick={onAnnotate}
          >
            {annotationBusy ? (
              <SpinnerGap size={13} className="animate-spin" aria-hidden="true" />
            ) : (
              <Camera size={13} aria-hidden="true" />
            )}
            Annotate
          </Button>
          <Button type="button" variant="outline" size="xs" disabled={busy} onClick={onReconnect}>
            <ArrowClockwise size={13} aria-hidden="true" />
            Reconnect
          </Button>
        </>
      ) : null}
      {onOpenFullPage !== undefined ? (
        <IconButton label="Open full page" variant="ghost" size="icon-sm" onClick={onOpenFullPage}>
          <ArrowSquareOut size={15} aria-hidden="true" />
        </IconButton>
      ) : null}
    </div>
  );

  const overflowActions = (
    <div className="@min-[640px]/workbench:hidden">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="More Android actions"
            title="More Android actions"
          >
            <DotsThree size={16} aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-56">
          <DropdownMenuItem disabled={busy} onSelect={onRefresh}>
            <ArrowsClockwise size={14} aria-hidden="true" />
            Refresh devices
          </DropdownMenuItem>
          {running ? (
            <>
              <DropdownMenuItem disabled={busy || annotationBusy} onSelect={onAnnotate}>
                <Camera size={14} aria-hidden="true" />
                Annotate screenshot
              </DropdownMenuItem>
              <DropdownMenuItem disabled={busy} onSelect={onReconnect}>
                <ArrowClockwise size={14} aria-hidden="true" />
                Reconnect mirror
              </DropdownMenuItem>
            </>
          ) : null}
          {onOpenFullPage !== undefined ? (
            <DropdownMenuItem onSelect={onOpenFullPage}>
              <ArrowSquareOut size={14} aria-hidden="true" />
              Open full page
            </DropdownMenuItem>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );

  const actions = (
    <>
      {directActions}
      {overflowActions}
      {running ? (
        <IconButton label="Stop mirror" variant="ghost" size="icon-sm" disabled={busy} onClick={onStop}>
          <Stop size={15} aria-hidden="true" />
        </IconButton>
      ) : null}
    </>
  );

  return (
    <WorkbenchToolbar
      ariaLabel="Android mirror controls"
      className={variant === 'panel' ? 'bg-sidebar/95' : undefined}
      primary={primary}
      actions={actions}
    />
  );
}
