import { useCompactViewport } from '@dirijen/web-sdk/client/hooks/use-compact-viewport';
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  IconButton,
  Select,
  SelectItem,
  WorkbenchToolbar,
} from '@dirijen/web-sdk/ui';
import { AndroidLogo, ArrowsClockwise, Camera, DotsThree, Play, Stop } from '@phosphor-icons/react';
import type { AndroidDevicesResponse } from './shared.ts';

export interface AndroidToolbarProps {
  readonly devices: AndroidDevicesResponse | null;
  readonly selectedSerial: string;
  readonly deviceReady: boolean;
  readonly running: boolean;
  readonly busy: boolean;
  readonly annotationBusy: boolean;
  readonly onSelectSerial: (serial: string) => void;
  readonly onStart: () => void;
  readonly onRefresh: () => void;
  readonly onAnnotate: () => void;
  readonly onStop: () => void;
}

interface DeviceSelectProps {
  readonly devices: AndroidDevicesResponse | null;
  readonly selectedSerial: string;
  readonly busy: boolean;
  readonly onSelectSerial: (serial: string) => void;
  readonly wrapperClassName: string;
}

/** Device picker shared by the page and the panel; it lists every adb device, ready or not. */
function DeviceSelect({
  devices,
  selectedSerial,
  busy,
  onSelectSerial,
  wrapperClassName,
}: DeviceSelectProps) {
  const list = devices?.devices ?? [];
  const compact = useCompactViewport();
  const nameOf = (device: (typeof list)[number]): string => {
    const name = device.model ?? device.serial;
    if (!compact) return `${name} · ${device.serial} · ${device.state}`;
    return device.state === 'device' ? name : `${name} · ${device.state}`;
  };
  return (
    <Select
      aria-label="Android device"
      value={list.some((device) => device.serial === selectedSerial) ? selectedSerial : ''}
      onValueChange={onSelectSerial}
      placeholder={list.length === 0 ? 'No devices detected' : 'Select a device'}
      disabled={busy || list.length === 0}
      wrapperClassName={wrapperClassName}
      className="h-8"
    >
      {list.map((device) => (
        <SelectItem key={device.serial} value={device.serial} label={nameOf(device)}>
          {nameOf(device)}
        </SelectItem>
      ))}
    </Select>
  );
}

/** Page toolbar: device picker and lifecycle on the left, annotate and stop on the right. */
export function AndroidToolbar({
  devices,
  selectedSerial,
  deviceReady,
  running,
  busy,
  annotationBusy,
  onSelectSerial,
  onStart,
  onRefresh,
  onAnnotate,
  onStop,
}: AndroidToolbarProps) {
  return (
    <WorkbenchToolbar
      ariaLabel="Android controls"
      className="border-b border-border-subtle bg-background px-4 py-2"
      primary={
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <AndroidLogo size={16} aria-hidden="true" className="shrink-0 text-muted-foreground" />
          <DeviceSelect
            devices={devices}
            selectedSerial={selectedSerial}
            busy={busy}
            onSelectSerial={onSelectSerial}
            wrapperClassName="min-w-0 flex-1 @min-[480px]/workbench:w-80 @min-[480px]/workbench:flex-none"
          />
          <Button
            type="button"
            size="sm"
            aria-label="Start mirror"
            disabled={running || busy || !deviceReady}
            onClick={onStart}
          >
            <Play size={13} aria-hidden="true" />
            <span className="hidden @min-[480px]/workbench:inline">Start mirror</span>
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-label="Refresh devices"
            disabled={busy}
            onClick={onRefresh}
          >
            <ArrowsClockwise size={13} aria-hidden="true" />
            <span className="hidden @min-[640px]/workbench:inline">Refresh devices</span>
          </Button>
        </div>
      }
      actions={
        <div className="flex shrink-0 items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-label="Annotate"
            disabled={!running || busy || annotationBusy}
            onClick={onAnnotate}
          >
            <Camera size={13} aria-hidden="true" />
            <span className="hidden @min-[640px]/workbench:inline">Annotate</span>
          </Button>
          <Button
            type="button"
            size="sm"
            aria-label="Stop mirror"
            disabled={!running || busy}
            onClick={onStop}
          >
            <Stop size={13} aria-hidden="true" />
            <span className="hidden @min-[640px]/workbench:inline">Stop mirror</span>
          </Button>
        </div>
      }
    />
  );
}

/** What the phone panel needs beyond the device picker, since it drops the status row. */
export interface AndroidPanelActions {
  readonly running: boolean;
  readonly annotationBusy: boolean;
  readonly onAnnotate: () => void;
  readonly onStop: () => void;
}

/** Panel toolbar: a compact device picker; on phones every other action sits behind ⋯. */
export function AndroidPanelToolbar({
  devices,
  selectedSerial,
  busy,
  onSelectSerial,
  onRefresh,
  running,
  annotationBusy,
  onAnnotate,
  onStop,
}: Pick<AndroidToolbarProps, 'devices' | 'selectedSerial' | 'busy' | 'onSelectSerial' | 'onRefresh'> &
  AndroidPanelActions) {
  const compact = useCompactViewport();
  return (
    <div className="flex shrink-0 items-center gap-1.5 px-3 pt-3 pb-2">
      <DeviceSelect
        devices={devices}
        selectedSerial={selectedSerial}
        busy={busy}
        onSelectSerial={onSelectSerial}
        wrapperClassName="min-w-0 flex-1"
      />
      {compact ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <IconButton label="More device actions" variant="outline" size="icon-touch">
              <DotsThree size={16} aria-hidden="true" />
            </IconButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem disabled={busy} onSelect={onRefresh}>
              <ArrowsClockwise size={14} aria-hidden="true" />
              Refresh devices
            </DropdownMenuItem>
            <DropdownMenuItem disabled={!running || busy || annotationBusy} onSelect={onAnnotate}>
              <Camera size={14} aria-hidden="true" />
              Annotate screenshot
            </DropdownMenuItem>
            <DropdownMenuItem disabled={!running || busy} onSelect={onStop}>
              <Stop size={14} aria-hidden="true" />
              Stop mirror
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : (
        <IconButton
          label="Refresh devices"
          variant="outline"
          size="icon-sm"
          disabled={busy}
          onClick={onRefresh}
        >
          <ArrowsClockwise size={14} aria-hidden="true" />
        </IconButton>
      )}
    </div>
  );
}
