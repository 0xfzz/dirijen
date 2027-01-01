import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
  IconButton,
  Input,
  Spinner,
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
  Stop,
} from '@phosphor-icons/react';
import { type FormEvent, useId } from 'react';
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
  readonly onApplyPreset: (presetId: string) => void;
}

function BrowserLeadingNav({
  isPanel,
  running,
  busy,
  canGoBack,
  canGoForward,
  loading,
  onBack,
  onForward,
  onReload,
}: Pick<
  BrowserToolbarProps,
  'running' | 'busy' | 'canGoBack' | 'canGoForward' | 'loading' | 'onBack' | 'onForward' | 'onReload'
> & { readonly isPanel: boolean }) {
  const navSize = isPanel ? 'size-9' : 'size-8';
  const iconButtonSize = isPanel ? 'icon-sm' : 'icon';
  return (
    <div
      className={
        isPanel ? 'hidden items-center gap-1 @min-[480px]/workbench:flex' : 'flex items-center gap-1'
      }
    >
      <IconButton
        label="Back"
        variant="ghost"
        size={iconButtonSize}
        className={navSize}
        disabled={!canGoBack}
        onClick={onBack}
      >
        <ArrowLeft size={15} aria-hidden="true" />
      </IconButton>
      <IconButton
        label="Forward"
        variant="ghost"
        size={iconButtonSize}
        className={navSize}
        disabled={!canGoForward}
        onClick={onForward}
      >
        <ArrowRight size={15} aria-hidden="true" />
      </IconButton>
      <IconButton
        label="Reload"
        variant="ghost"
        size={iconButtonSize}
        className={navSize}
        disabled={!running || busy}
        onClick={onReload}
      >
        {loading ? <Spinner size={15} /> : <ArrowsClockwise size={15} aria-hidden="true" />}
      </IconButton>
    </div>
  );
}

function BrowserOverflowMenu({
  variant,
  running,
  busy,
  annotationBusy,
  canAnnotate,
  canGoBack,
  canGoForward,
  onBack,
  onForward,
  onReload,
  onAnnotate,
  onOpenFullPage,
  viewportPreset,
  onApplyPreset,
}: Pick<
  BrowserToolbarProps,
  | 'variant'
  | 'running'
  | 'busy'
  | 'annotationBusy'
  | 'canAnnotate'
  | 'canGoBack'
  | 'canGoForward'
  | 'onBack'
  | 'onForward'
  | 'onReload'
  | 'onAnnotate'
  | 'onOpenFullPage'
  | 'viewportPreset'
  | 'onApplyPreset'
>) {
  const isPanel = variant === 'panel';
  return (
    <div className="@min-[540px]/workbench:hidden">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="More browser actions"
            title="More browser actions"
            className={isPanel ? '@max-[359px]/workbench:size-6 @min-[360px]/workbench:size-7' : undefined}
          >
            <DotsThree size={16} aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-56">
          {isPanel ? (
            <div className="@min-[480px]/workbench:hidden">
              <DropdownMenuItem disabled={!canGoBack} onSelect={onBack}>
                <ArrowLeft size={14} aria-hidden="true" />
                Back
              </DropdownMenuItem>
              <DropdownMenuItem disabled={!canGoForward} onSelect={onForward}>
                <ArrowRight size={14} aria-hidden="true" />
                Forward
              </DropdownMenuItem>
              <DropdownMenuItem disabled={!running || busy} onSelect={onReload}>
                <ArrowsClockwise size={14} aria-hidden="true" />
                Reload
              </DropdownMenuItem>
            </div>
          ) : null}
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
}

function BrowserDirectActions({
  isPanel,
  running,
  busy,
  annotationBusy,
  canAnnotate,
  onAnnotate,
  onOpenFullPage,
}: Pick<
  BrowserToolbarProps,
  'running' | 'busy' | 'annotationBusy' | 'canAnnotate' | 'onAnnotate' | 'onOpenFullPage'
> & { readonly isPanel: boolean }) {
  const controlSize = isPanel ? 'xs' : 'sm';
  return (
    <div className="hidden items-center gap-1 @min-[540px]/workbench:flex">
      <Button
        type="button"
        variant="outline"
        size={controlSize}
        disabled={!running || busy || annotationBusy || !canAnnotate}
        onClick={onAnnotate}
      >
        {annotationBusy ? <Spinner size={13} /> : <Camera size={13} aria-hidden="true" />}
        <span>Annotate</span>
      </Button>
      {onOpenFullPage !== undefined ? (
        <IconButton
          label="Open full page"
          variant="ghost"
          size={isPanel ? 'icon-sm' : 'icon'}
          onClick={onOpenFullPage}
        >
          <ArrowSquareOut size={15} aria-hidden="true" />
        </IconButton>
      ) : null}
    </div>
  );
}

export function BrowserToolbar(props: BrowserToolbarProps) {
  const {
    variant,
    placeholderUrl,
    running,
    busy,
    address,
    onAddressChange,
    onAddressFocus,
    onAddressBlur,
    onSubmitAddress,
    onStop,
  } = props;
  const formId = useId();
  const isPanel = variant === 'panel';
  const controlSize = isPanel ? 'xs' : 'sm';
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    onSubmitAddress(address.trim());
  };

  const primary = (
    <form
      id={formId}
      onSubmit={submit}
      className={
        isPanel
          ? 'flex min-w-0 flex-1 items-center gap-0.5 @min-[360px]/workbench:gap-1'
          : 'flex min-w-0 flex-1 items-center gap-1.5'
      }
    >
      <Input
        value={address}
        onChange={(event) => onAddressChange(event.target.value)}
        onFocus={onAddressFocus}
        onBlur={onAddressBlur}
        placeholder={placeholderUrl}
        aria-label="Address"
        size="sm"
        spellCheck={false}
        className={isPanel ? 'min-w-48 h-9 flex-1' : 'min-w-48 h-8.5 flex-1'}
      />
      <Button
        type="submit"
        size={controlSize}
        disabled={busy}
        className={
          isPanel ? 'hidden @min-[280px]/workbench:inline-flex @max-[360px]/workbench:px-1.5' : undefined
        }
      >
        {running ? 'Go' : 'Open'}
      </Button>
    </form>
  );

  const actions = (
    <>
      {isPanel ? (
        <Button
          type="submit"
          form={formId}
          size="xs"
          disabled={busy}
          className="@min-[280px]/workbench:hidden"
        >
          {running ? 'Go' : 'Open'}
        </Button>
      ) : null}
      <BrowserDirectActions {...props} isPanel={isPanel} />
      <BrowserOverflowMenu {...props} />
      <Button
        type="button"
        variant="outline"
        size={controlSize}
        aria-label="Stop browser"
        disabled={!running || busy}
        onClick={onStop}
        className={
          isPanel
            ? '@max-[359px]/workbench:size-6 @max-[359px]/workbench:px-0 @min-[360px]/workbench:px-2'
            : undefined
        }
      >
        <Stop size={13} aria-hidden="true" />
        <span className={isPanel ? 'hidden @min-[360px]/workbench:inline' : undefined}>Stop</span>
      </Button>
    </>
  );

  return (
    <WorkbenchToolbar
      ariaLabel="Browser controls"
      className={
        isPanel
          ? 'bg-sidebar/95 px-1 @min-[280px]/workbench:flex-row @min-[280px]/workbench:items-center @min-[280px]/workbench:gap-1 @min-[360px]/workbench:px-2'
          : undefined
      }
      leading={<BrowserLeadingNav {...props} isPanel={isPanel} />}
      primary={primary}
      actions={actions}
    />
  );
}
