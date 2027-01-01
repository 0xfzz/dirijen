import { useCompactViewport } from '@dirijen/web-sdk/client/hooks/use-compact-viewport';
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  IconButton,
  Select,
  SelectItem,
  Spinner,
  StatusDot,
} from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { ArrowSquareOut, ArrowsClockwise, Camera, DotsThree, Play, Stop } from '@phosphor-icons/react';
import { deviceStatusTone, formatDeviceName, formatDeviceState } from './android-view-helpers.ts';
import type { AndroidDevicesResponse } from './shared.ts';

export interface AndroidToolbarProps {
  readonly devices: AndroidDevicesResponse | null;
  readonly selectedSerial: string;
  readonly deviceReady: boolean;
  readonly running: boolean;
  readonly busy: boolean;
  readonly annotationBusy: boolean;
  readonly detailsOpen: boolean;
  readonly onBack?: (() => void) | undefined;
  readonly onSelectSerial: (serial: string) => void;
  readonly onStart: () => void;
  readonly onRefresh: () => void;
  readonly onAnnotate: () => void;
  readonly onStop: () => void;
  readonly onToggleDetails: () => void;
}

interface DeviceSelectProps {
  readonly devices: AndroidDevicesResponse | null;
  readonly selectedSerial: string;
  readonly busy: boolean;
  readonly compactLabel?: boolean;
  readonly onSelectSerial: (serial: string) => void;
  readonly wrapperClassName: string;
}

/** Device picker shared by the page and the panel; translates raw ADB states to friendly labels. */
function DeviceSelect({
  devices,
  selectedSerial,
  busy,
  compactLabel = false,
  onSelectSerial,
  wrapperClassName,
}: DeviceSelectProps) {
  const list = devices?.devices ?? [];
  const selected = list.find((device) => device.serial === selectedSerial);
  const triggerLabel = (device: (typeof list)[number]): string => {
    const name = formatDeviceName(device);
    if (compactLabel) return name;
    const stateLabel = formatDeviceState(device.state);
    return device.state === 'device' ? `${name} · ${device.serial}` : `${name} · ${stateLabel}`;
  };
  const select = (
    <Select
      aria-label="Android device"
      value={selected !== undefined ? selected.serial : ''}
      onValueChange={onSelectSerial}
      placeholder={list.length === 0 ? 'No devices' : 'Select device'}
      disabled={busy || list.length === 0}
      wrapperClassName={compactLabel ? 'min-w-0 flex-1' : wrapperClassName}
      className={compactLabel ? 'h-8 border-0 bg-transparent px-0 shadow-none focus-visible:ring-0' : 'h-8'}
    >
      {list.map((device) => (
        <SelectItem
          key={device.serial}
          value={device.serial}
          label={triggerLabel(device)}
          description={`${device.serial} · ${formatDeviceState(device.state)}`}
        >
          {formatDeviceName(device)}
        </SelectItem>
      ))}
    </Select>
  );
  if (!compactLabel) return select;
  return (
    <div
      className={cn(
        'flex h-8 min-w-0 flex-1 items-center gap-2 rounded-lg border border-border-subtle bg-surface-subtle pl-2.5 pr-1 focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/20 touch-or-compact:h-10',
        wrapperClassName,
      )}
    >
      <StatusDot
        tone={selected !== undefined ? deviceStatusTone(selected.state) : 'neutral'}
        size="xs"
        className="shrink-0"
      />
      {select}
    </div>
  );
}

/** Header primary slot: device picker + refresh button for Android Workbench. */
export function AndroidHeaderControls({
  devices,
  selectedSerial,
  busy,
  onSelectSerial,
  onRefresh,
}: Pick<AndroidToolbarProps, 'devices' | 'selectedSerial' | 'busy' | 'onSelectSerial' | 'onRefresh'>) {
  return (
    <>
      <DeviceSelect
        devices={devices}
        selectedSerial={selectedSerial}
        busy={busy}
        compactLabel
        onSelectSerial={onSelectSerial}
        wrapperClassName="min-w-0 max-w-64 flex-1"
      />
      <IconButton label="Refresh devices" variant="ghost" size="icon-sm" disabled={busy} onClick={onRefresh}>
        <ArrowsClockwise size={15} aria-hidden="true" />
      </IconButton>
    </>
  );
}

/** Header right actions slot: Annotate/Stop when mirroring, or Start mirror when stopped. */
export function AndroidHeaderActions({
  deviceReady,
  running,
  busy,
  annotationBusy,
  onStart,
  onAnnotate,
  onStop,
}: Pick<
  AndroidToolbarProps,
  'deviceReady' | 'running' | 'busy' | 'annotationBusy' | 'onStart' | 'onAnnotate' | 'onStop'
>) {
  if (running) {
    return (
      <>
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-label="Annotate screenshot"
          disabled={busy || annotationBusy}
          onClick={onAnnotate}
          className="h-8 gap-1.5"
        >
          {annotationBusy ? <Spinner size={13} /> : <Camera size={14} aria-hidden="true" />}
          <span className="hidden @min-[640px]/workbench:inline">Annotate</span>
        </Button>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          aria-label="Stop mirror"
          disabled={busy}
          onClick={onStop}
          className="h-8 gap-1.5"
        >
          <Stop size={13} aria-hidden="true" />
          <span className="hidden @min-[640px]/workbench:inline">Stop</span>
        </Button>
      </>
    );
  }
  return (
    <Button
      type="button"
      size="sm"
      aria-label="Start mirror"
      disabled={busy || !deviceReady}
      onClick={onStart}
      className="h-8 shrink-0 gap-1.5 px-2.5"
    >
      {busy ? <Spinner size={13} /> : <Play size={13} aria-hidden="true" />}
      <span className="hidden @min-[640px]/workbench:inline">Start mirror</span>
    </Button>
  );
}

export interface AndroidPanelActions {
  readonly deviceReady: boolean;
  readonly running: boolean;
  readonly annotationBusy: boolean;
  readonly resolutionLabel?: string | null | undefined;
  readonly onStart: () => void;
  readonly onAnnotate: () => void;
  readonly onStop: () => void;
  readonly onOpenFullPage?: (() => void) | undefined;
}

function PanelOverflowMenu({
  busy,
  deviceReady,
  running,
  annotationBusy,
  hasResolution,
  resolutionLabel,
  onStart,
  onRefresh,
  onAnnotate,
  onStop,
  onOpenFullPage,
  size,
}: {
  readonly busy: boolean;
  readonly deviceReady: boolean;
  readonly running: boolean;
  readonly annotationBusy: boolean;
  readonly hasResolution: boolean;
  readonly resolutionLabel?: string | null | undefined;
  readonly onStart: () => void;
  readonly onRefresh: () => void;
  readonly onAnnotate: () => void;
  readonly onStop: () => void;
  readonly onOpenFullPage?: (() => void) | undefined;
  readonly size: 'icon-sm' | 'icon-touch';
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <IconButton label="Device actions" variant="ghost" size={size} className="shrink-0">
          <DotsThree size={16} aria-hidden="true" />
        </IconButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {hasResolution ? (
          <>
            <DropdownMenuLabel className="tabular-nums">{resolutionLabel}</DropdownMenuLabel>
            <DropdownMenuSeparator />
          </>
        ) : null}
        {running ? (
          <DropdownMenuItem disabled={busy || annotationBusy} onSelect={onAnnotate}>
            <Camera size={14} aria-hidden="true" />
            Annotate screenshot
          </DropdownMenuItem>
        ) : (
          <DropdownMenuItem disabled={busy || !deviceReady} onSelect={onStart}>
            <Play size={14} aria-hidden="true" />
            Start mirror
          </DropdownMenuItem>
        )}
        <DropdownMenuItem disabled={busy} onSelect={onRefresh}>
          <ArrowsClockwise size={14} aria-hidden="true" />
          Refresh devices
        </DropdownMenuItem>
        {onOpenFullPage !== undefined ? (
          <DropdownMenuItem onSelect={onOpenFullPage}>
            <ArrowSquareOut size={14} aria-hidden="true" />
            Open full page
          </DropdownMenuItem>
        ) : null}
        {running ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem disabled={busy} onSelect={onStop}>
              <Stop size={14} aria-hidden="true" />
              Stop mirror
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * Single-row panel control bar: friendly device picker with live status dot
 * and one consolidated actions dropdown.
 */
export function AndroidPanelToolbar({
  devices,
  selectedSerial,
  busy,
  onSelectSerial,
  onRefresh,
  deviceReady,
  running,
  annotationBusy,
  resolutionLabel,
  onStart,
  onAnnotate,
  onStop,
  onOpenFullPage,
}: Pick<AndroidToolbarProps, 'devices' | 'selectedSerial' | 'busy' | 'onSelectSerial' | 'onRefresh'> &
  AndroidPanelActions) {
  const compact = useCompactViewport();
  const hasResolution = resolutionLabel !== undefined && resolutionLabel !== null && resolutionLabel !== '';

  return (
    <div
      role="toolbar"
      aria-label="Android controls"
      className="flex shrink-0 items-center gap-1.5 border-b border-border-subtle px-3 py-2"
    >
      <DeviceSelect
        devices={devices}
        selectedSerial={selectedSerial}
        busy={busy}
        compactLabel
        onSelectSerial={onSelectSerial}
        wrapperClassName="min-w-0 flex-1"
      />
      <PanelOverflowMenu
        busy={busy}
        deviceReady={deviceReady}
        running={running}
        annotationBusy={annotationBusy}
        hasResolution={hasResolution}
        resolutionLabel={resolutionLabel}
        onStart={onStart}
        onRefresh={onRefresh}
        onAnnotate={onAnnotate}
        onStop={onStop}
        onOpenFullPage={onOpenFullPage}
        size={compact ? 'icon-touch' : 'icon-sm'}
      />
    </div>
  );
}
