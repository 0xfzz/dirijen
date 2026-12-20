import { Button, EmptyState, ListFrame, StatusBadge } from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { ArrowsClockwise, Check, DeviceMobile, SpinnerGap, WarningCircle } from '@phosphor-icons/react';
import { type AdbDeviceState, type AndroidDevicesResponse, androidInstallHint } from './shared.ts';

function deviceTone(state: AdbDeviceState): 'success' | 'warning' | 'neutral' {
  if (state === 'device') return 'success';
  if (state === 'unauthorized') return 'warning';
  return 'neutral';
}

export interface AndroidDeviceListProps {
  readonly devices: AndroidDevicesResponse | null;
  readonly selectedSerial: string;
  readonly busy: boolean;
  readonly onSelect: (serial: string) => void;
  readonly onRefresh: () => void;
}

/** Stopped-stage body: tool repair, empty, loading, or selectable device rows. */
export function AndroidDeviceList({
  devices,
  selectedSerial,
  busy,
  onSelect,
  onRefresh,
}: AndroidDeviceListProps) {
  if (devices === null) {
    return (
      <div className="m-auto flex w-full max-w-lg justify-center">
        <EmptyState
          className="max-w-lg px-5 py-6 @min-[480px]/workbench:px-7 @min-[480px]/workbench:py-8"
          icon={<SpinnerGap size={22} className="animate-spin" aria-hidden="true" />}
          title="Checking adb devices…"
          hint="Looking for adb and connected devices."
        />
      </div>
    );
  }

  if (!devices.adbAvailable || !devices.scrcpyServerAvailable) {
    const missing = !devices.adbAvailable ? 'adb' : 'scrcpy';
    return (
      <div className="m-auto flex w-full max-w-lg justify-center">
        <EmptyState
          className="max-w-lg px-5 py-6 @min-[480px]/workbench:px-7 @min-[480px]/workbench:py-8"
          icon={<WarningCircle size={24} aria-hidden="true" />}
          title="Android tools unavailable"
          hint={devices.error ?? androidInstallHint(missing)}
          action={
            <Button type="button" size="sm" disabled={busy} onClick={onRefresh}>
              <ArrowsClockwise size={14} aria-hidden="true" />
              Refresh devices
            </Button>
          }
        />
      </div>
    );
  }

  if (devices.devices.length === 0) {
    return (
      <div className="m-auto flex w-full max-w-lg justify-center">
        <EmptyState
          className="max-w-lg px-5 py-6 @min-[480px]/workbench:px-7 @min-[480px]/workbench:py-8"
          icon={<DeviceMobile size={24} aria-hidden="true" />}
          title="No Android devices"
          hint={
            devices.error ?? 'Connect a device or start an emulator, authorize USB debugging, then refresh.'
          }
          action={
            <Button type="button" size="sm" disabled={busy} onClick={onRefresh}>
              <ArrowsClockwise size={14} aria-hidden="true" />
              Refresh devices
            </Button>
          }
        />
      </div>
    );
  }

  return (
    <div className="m-auto flex w-full max-w-lg flex-col items-center gap-3">
      <EmptyState
        className="max-w-lg gap-2 px-5 py-4 @min-[480px]/workbench:px-7 @min-[480px]/workbench:py-5"
        icon={<DeviceMobile size={24} aria-hidden="true" />}
        title="No Android mirror running"
        hint="Select an authorized device below and start the mirror."
      />
      <ListFrame as="ul" variant="framed" className="w-full shrink-0">
        {devices.devices.map((device) => {
          const selected = device.serial === selectedSerial;
          return (
            <li key={device.serial}>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-pressed={selected}
                aria-label={`Select ${device.model ?? device.serial}`}
                data-device-serial={device.serial}
                onClick={() => onSelect(device.serial)}
                className={cn(
                  'h-auto min-h-11 w-full justify-start gap-2 rounded-lg px-2.5 py-2 text-left font-normal whitespace-normal touch-or-compact:min-h-12',
                  selected ? 'bg-accent font-medium text-foreground' : 'text-foreground',
                )}
              >
                <DeviceMobile size={18} aria-hidden="true" className="shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-ui-sm touch-or-compact:text-ui-md">
                    {device.model ?? device.serial}
                  </span>
                  <span className="block truncate type-identifier text-muted-foreground">
                    {device.serial}
                  </span>
                </span>
                <StatusBadge tone={deviceTone(device.state)} size="sm">
                  {device.state}
                </StatusBadge>
                {selected ? <Check size={14} className="shrink-0 text-primary" aria-hidden="true" /> : null}
              </Button>
            </li>
          );
        })}
      </ListFrame>
    </div>
  );
}
