import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
  IconButton,
  Input,
  Select,
  WorkbenchToolbar,
} from '@dirijen/web-sdk/ui';
import {
  ArrowLeft,
  ArrowRight,
  ArrowSquareOut,
  ArrowsClockwise,
  Camera,
  Check,
  DotsThree,
  SpinnerGap,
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
  readonly onOpenFullPage?: (() => void) | undefined;
  readonly viewportPreset: string;
  readonly currentViewport: { readonly width: number; readonly height: number };
  readonly onApplyPreset: (presetId: string) => void;
}

export function BrowserToolbar({
  variant,
  placeholderUrl,
  running,
  busy,
  annotationBusy,
  canAnnotate,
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
  onAnnotate,
  onStop,
  onOpenFullPage,
  viewportPreset,
  currentViewport,
  onApplyPreset,
}: BrowserToolbarProps) {
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    onSubmitAddress(address.trim());
  };

  const leading = (
    <>
      <IconButton label="Back" variant="ghost" size="icon-sm" disabled={!canGoBack} onClick={onBack}>
        <ArrowLeft size={15} aria-hidden="true" />
      </IconButton>
      <IconButton label="Forward" variant="ghost" size="icon-sm" disabled={!canGoForward} onClick={onForward}>
        <ArrowRight size={15} aria-hidden="true" />
      </IconButton>
      <IconButton
        label="Reload"
        variant="ghost"
        size="icon-sm"
        disabled={!running || busy}
        onClick={onReload}
      >
        {loading ? (
          <SpinnerGap size={15} aria-hidden="true" className="animate-spin" />
        ) : (
          <ArrowsClockwise size={15} aria-hidden="true" />
        )}
      </IconButton>
    </>
  );

  const primary = (
    <form onSubmit={submit} className="flex min-w-0 flex-1 items-center gap-1">
      <Input
        value={address}
        onChange={(event) => onAddressChange(event.target.value)}
        onFocus={onAddressFocus}
        onBlur={onAddressBlur}
        placeholder={placeholderUrl}
        aria-label="Address"
        size="sm"
        spellCheck={false}
        className="min-w-48 flex-1"
      />
      <Button type="submit" size="xs" disabled={busy}>
        {running ? 'Go' : 'Open'}
      </Button>
    </form>
  );

  const directActions = (
    <div className="hidden items-center gap-1 @min-[540px]/workbench:flex">
      {variant === 'page' ? (
        <div className="w-40 shrink-0">
          <Select
            value={viewportPreset}
            onValueChange={onApplyPreset}
            aria-label="Viewport size"
            options={[
              ...VIEWPORT_PRESETS.map((preset) => ({ value: preset.id, label: preset.label })),
              ...(viewportPreset === 'custom'
                ? [
                    {
                      value: 'custom',
                      label: `Custom · ${currentViewport.width}×${currentViewport.height}`,
                    },
                  ]
                : []),
            ]}
          />
        </div>
      ) : null}
      {running ? (
        <Button
          type="button"
          variant="outline"
          size="xs"
          disabled={busy || annotationBusy || !canAnnotate}
          onClick={onAnnotate}
        >
          {annotationBusy ? (
            <SpinnerGap size={13} className="animate-spin" aria-hidden="true" />
          ) : (
            <Camera size={13} aria-hidden="true" />
          )}
          <span>Annotate</span>
        </Button>
      ) : null}
      {onOpenFullPage !== undefined ? (
        <IconButton label="Open full page" variant="ghost" size="icon-sm" onClick={onOpenFullPage}>
          <ArrowSquareOut size={15} aria-hidden="true" />
        </IconButton>
      ) : null}
    </div>
  );

  const overflowActions = (
    <div className="@min-[540px]/workbench:hidden">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="More browser actions"
            title="More browser actions"
          >
            <DotsThree size={16} aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-56">
          {running ? (
            <DropdownMenuItem disabled={busy || annotationBusy || !canAnnotate} onSelect={onAnnotate}>
              <Camera size={14} aria-hidden="true" />
              Annotate screenshot
            </DropdownMenuItem>
          ) : null}
          {onOpenFullPage !== undefined ? (
            <DropdownMenuItem onSelect={onOpenFullPage}>
              <ArrowSquareOut size={14} aria-hidden="true" />
              Open full page
            </DropdownMenuItem>
          ) : null}
          {variant === 'page' ? (
            <>
              <DropdownMenuLabel>Viewport</DropdownMenuLabel>
              {VIEWPORT_PRESETS.map((preset) => (
                <DropdownMenuItem
                  key={preset.id}
                  disabled={!running}
                  onSelect={() => onApplyPreset(preset.id)}
                >
                  <span className="flex w-4 shrink-0 items-center justify-center">
                    {preset.id === viewportPreset ? <Check size={13} aria-hidden="true" /> : null}
                  </span>
                  {preset.label}
                </DropdownMenuItem>
              ))}
            </>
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
        <IconButton label="Stop browser" variant="ghost" size="icon-sm" disabled={busy} onClick={onStop}>
          <Stop size={15} aria-hidden="true" />
        </IconButton>
      ) : null}
    </>
  );

  return (
    <WorkbenchToolbar
      ariaLabel="Browser controls"
      className={variant === 'panel' ? 'bg-sidebar/95' : undefined}
      leading={leading}
      primary={primary}
      actions={actions}
    />
  );
}
