import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  IconButton,
  Input,
  Spinner,
  StatusDot,
} from '@dirijen/web-sdk/ui';
import {
  ArrowLeft,
  ArrowRight,
  ArrowsClockwise,
  Camera,
  Check,
  Desktop,
  DeviceMobile,
  DeviceTablet,
  DotsThree,
  Laptop,
  Stop,
} from '@phosphor-icons/react';
import type { FormEvent } from 'react';
import { VIEWPORT_PRESETS } from './shared.ts';

export interface BrowserToolbarProps {
  readonly variant: 'page' | 'panel';
  readonly placeholderUrl: string;
  readonly running: boolean;
  readonly busy: boolean;
  readonly annotationBusy: boolean;
  readonly canAnnotate: boolean;
  readonly canGoBack: boolean;
  readonly canGoForward: boolean;
  readonly loading: boolean;
  readonly address: string;
  readonly onAddressChange: (value: string) => void;
  readonly onAddressFocus: () => void;
  readonly onAddressBlur: () => void;
  readonly onSubmitAddress: (target: string) => void;
  readonly onBack: () => void;
  readonly onForward: () => void;
  readonly onReload: () => void;
  readonly onAnnotate: () => void;
  readonly onStop: () => void;
  readonly onWorkspaceBack?: (() => void) | undefined;
  readonly onOpenFullPage?: (() => void) | undefined;
  readonly viewportPreset: string;
  readonly onApplyPreset: (presetId: string) => void;
}

function presetShortLabel(presetId: string): string {
  const found = VIEWPORT_PRESETS.find((preset) => preset.id === presetId);
  return found !== undefined ? (found.label.split(' · ')[0] ?? found.label) : 'Custom';
}

function PresetIcon({ presetId }: { readonly presetId: string }) {
  if (presetId === 'mobile') return <DeviceMobile size={14} aria-hidden="true" />;
  if (presetId === 'tablet') return <DeviceTablet size={14} aria-hidden="true" />;
  if (presetId === 'laptop') return <Laptop size={14} aria-hidden="true" />;
  return <Desktop size={14} aria-hidden="true" />;
}

function ViewportPresetMenu({
  running,
  viewportPreset,
  onApplyPreset,
}: Pick<BrowserToolbarProps, 'running' | 'viewportPreset' | 'onApplyPreset'>) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={!running}
          aria-label="Viewport size"
          className="hidden h-8 gap-1.5 text-muted-foreground hover:text-foreground @min-[640px]/workbench:inline-flex"
        >
          <PresetIcon presetId={viewportPreset} />
          <span>{presetShortLabel(viewportPreset)}</span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuLabel>Viewport size</DropdownMenuLabel>
        {VIEWPORT_PRESETS.map((preset) => (
          <DropdownMenuItem key={preset.id} onSelect={() => onApplyPreset(preset.id)}>
            <span className="flex w-4 shrink-0 items-center justify-center">
              {preset.id === viewportPreset ? <Check size={13} aria-hidden="true" /> : null}
            </span>
            {preset.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function WorkbenchOverflowMenu({
  running,
  busy,
  annotationBusy,
  canAnnotate,
  viewportPreset,
  onAnnotate,
  onStop,
  onApplyPreset,
}: Pick<
  BrowserToolbarProps,
  | 'running'
  | 'busy'
  | 'annotationBusy'
  | 'canAnnotate'
  | 'viewportPreset'
  | 'onAnnotate'
  | 'onStop'
  | 'onApplyPreset'
>) {
  return (
    <div className="@min-[640px]/workbench:hidden">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <IconButton label="More browser actions" variant="ghost" size="icon-sm">
            <DotsThree size={16} aria-hidden="true" />
          </IconButton>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-56">
          <DropdownMenuLabel>Viewport size</DropdownMenuLabel>
          {VIEWPORT_PRESETS.map((preset) => (
            <DropdownMenuItem key={preset.id} disabled={!running} onSelect={() => onApplyPreset(preset.id)}>
              <span className="flex w-4 shrink-0 items-center justify-center">
                {preset.id === viewportPreset ? <Check size={13} aria-hidden="true" /> : null}
              </span>
              {preset.label}
            </DropdownMenuItem>
          ))}
          {running ? (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem disabled={busy || annotationBusy || !canAnnotate} onSelect={onAnnotate}>
                <Camera size={14} aria-hidden="true" />
                Annotate screenshot
              </DropdownMenuItem>
              <DropdownMenuItem disabled={busy} onSelect={onStop}>
                <Stop size={14} aria-hidden="true" />
                Stop browser
              </DropdownMenuItem>
            </>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

/** Header primary slot: optional history nav plus address bar form for Browser Workbench. */
export function BrowserHeaderControls({
  placeholderUrl,
  running,
  busy,
  canGoBack,
  canGoForward,
  loading,
  address,
  onAddressChange,
  onAddressFocus,
  onAddressBlur,
  onSubmitAddress,
  onBack,
  onForward,
  onReload,
}: Pick<
  BrowserToolbarProps,
  | 'placeholderUrl'
  | 'running'
  | 'busy'
  | 'canGoBack'
  | 'canGoForward'
  | 'loading'
  | 'address'
  | 'onAddressChange'
  | 'onAddressFocus'
  | 'onAddressBlur'
  | 'onSubmitAddress'
  | 'onBack'
  | 'onForward'
  | 'onReload'
>) {
  const submit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const target = address.trim() === '' ? placeholderUrl : address.trim();
    if (target !== '') onSubmitAddress(target);
  };

  const dotTone = running ? (loading ? 'info' : 'success') : busy ? 'info' : 'neutral';

  return (
    <>
      <div className="hidden shrink-0 items-center gap-0.5 @min-[520px]/workbench:flex">
        <IconButton label="Page back" variant="ghost" size="icon-sm" disabled={!canGoBack} onClick={onBack}>
          <ArrowLeft size={15} aria-hidden="true" />
        </IconButton>
        <IconButton
          label="Page forward"
          variant="ghost"
          size="icon-sm"
          disabled={!canGoForward}
          onClick={onForward}
        >
          <ArrowRight size={15} aria-hidden="true" />
        </IconButton>
        <IconButton
          label="Reload"
          variant="ghost"
          size="icon-sm"
          disabled={!running || busy}
          onClick={onReload}
        >
          <ArrowsClockwise size={15} aria-hidden="true" />
        </IconButton>
      </div>

      <form
        noValidate
        aria-label="Browser address"
        onSubmit={submit}
        className="flex min-w-0 flex-1 items-center gap-1.5"
      >
        <div className="flex h-8 min-w-0 flex-1 items-center gap-1.5 rounded-lg border border-border-subtle bg-surface-subtle px-2 focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/20 @min-[640px]/workbench:gap-2 @min-[640px]/workbench:px-2.5">
          <StatusDot tone={dotTone} size="xs" />
          <Input
            type="text"
            inputMode="url"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            value={address}
            onChange={(event) => onAddressChange(event.target.value)}
            onFocus={onAddressFocus}
            onBlur={onAddressBlur}
            placeholder={placeholderUrl}
            aria-label="Address"
            size="sm"
            className="h-full min-w-0 flex-1 border-0 bg-transparent px-0 shadow-none focus-visible:ring-0"
          />
          {running && loading ? <Spinner size={13} label="Loading" className="shrink-0" /> : null}
        </div>
        {!running ? (
          <Button type="submit" size="sm" disabled={busy} className="h-8 shrink-0 px-2.5">
            Open
          </Button>
        ) : null}
      </form>
    </>
  );
}

/** Header right actions slot: viewport preset menu, Annotate/Stop, and compact overflow menu. */
export function BrowserHeaderActions({
  running,
  busy,
  annotationBusy,
  canAnnotate,
  viewportPreset,
  onAnnotate,
  onStop,
  onApplyPreset,
}: Pick<
  BrowserToolbarProps,
  | 'running'
  | 'busy'
  | 'annotationBusy'
  | 'canAnnotate'
  | 'viewportPreset'
  | 'onAnnotate'
  | 'onStop'
  | 'onApplyPreset'
>) {
  return (
    <>
      <ViewportPresetMenu running={running} viewportPreset={viewportPreset} onApplyPreset={onApplyPreset} />
      {running ? (
        <div className="hidden items-center gap-1.5 @min-[640px]/workbench:flex">
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-label="Annotate screenshot"
            disabled={busy || annotationBusy || !canAnnotate}
            onClick={onAnnotate}
            className="h-8 gap-1.5"
          >
            {annotationBusy ? <Spinner size={13} /> : <Camera size={14} aria-hidden="true" />}
            <span className="hidden md:inline">Annotate</span>
          </Button>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            aria-label="Stop browser"
            disabled={busy}
            onClick={onStop}
            className="h-8 gap-1.5"
          >
            <Stop size={13} aria-hidden="true" />
            <span className="hidden sm:inline">Stop</span>
          </Button>
        </div>
      ) : null}
      <WorkbenchOverflowMenu
        running={running}
        busy={busy}
        annotationBusy={annotationBusy}
        canAnnotate={canAnnotate}
        viewportPreset={viewportPreset}
        onAnnotate={onAnnotate}
        onStop={onStop}
        onApplyPreset={onApplyPreset}
      />
    </>
  );
}
