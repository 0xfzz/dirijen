import { useCompactViewport } from '@dirijen/web-sdk/client/hooks/use-compact-viewport';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  IconButton,
  Input,
  Spinner,
  StatusDot,
} from '@dirijen/web-sdk/ui';
import {
  ArrowSquareOut,
  ArrowsClockwise,
  CursorClick,
  Desktop,
  DeviceMobile,
  DotsThree,
  Stop,
} from '@phosphor-icons/react';
import type { FormEvent, ReactNode } from 'react';

export interface BrowserPanelToolbarProps {
  readonly placeholderUrl: string;
  readonly running: boolean;
  readonly busy: boolean;
  readonly loading: boolean;
  readonly annotationBusy: boolean;
  readonly canAnnotate: boolean;
  readonly address: string;
  readonly onAddressChange: (value: string) => void;
  readonly onAddressFocus: () => void;
  readonly onAddressBlur: () => void;
  readonly onSubmitAddress: (target: string) => void;
  readonly onReload: () => void;
  readonly onAnnotate: () => void;
  readonly onOpenFullPage?: (() => void) | undefined;
  readonly onStop: () => void;
  readonly phonePage: boolean;
  readonly onTogglePageSize: () => void;
}

function BrowserPanelOverflowMenu({
  running,
  busy,
  annotationBusy,
  canAnnotate,
  phonePage,
  compact,
  onTogglePageSize,
  onReload,
  onAnnotate,
  onOpenFullPage,
  onStop,
}: Pick<
  BrowserPanelToolbarProps,
  | 'running'
  | 'busy'
  | 'annotationBusy'
  | 'canAnnotate'
  | 'phonePage'
  | 'onTogglePageSize'
  | 'onReload'
  | 'onAnnotate'
  | 'onOpenFullPage'
  | 'onStop'
> & { readonly compact: boolean }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <IconButton label="More browser actions" variant="ghost" size={compact ? 'icon-touch' : 'icon-sm'}>
          <DotsThree size={16} aria-hidden="true" />
        </IconButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {compact ? (
          <>
            <DropdownMenuItem disabled={!running || busy} onSelect={onReload}>
              <ArrowsClockwise size={14} aria-hidden="true" />
              Reload
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={!running || busy || annotationBusy || !canAnnotate}
              onSelect={onAnnotate}
            >
              <CursorClick size={14} aria-hidden="true" />
              Annotate screenshot
            </DropdownMenuItem>
          </>
        ) : (
          <DropdownMenuItem disabled={!running || busy} onSelect={onTogglePageSize}>
            {phonePage ? (
              <Desktop size={14} aria-hidden="true" />
            ) : (
              <DeviceMobile size={14} aria-hidden="true" />
            )}
            {phonePage ? 'Switch to desktop view' : 'Switch to phone view'}
          </DropdownMenuItem>
        )}
        {onOpenFullPage === undefined ? null : (
          <DropdownMenuItem onSelect={onOpenFullPage}>
            <ArrowSquareOut size={14} aria-hidden="true" />
            Open full page
          </DropdownMenuItem>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem disabled={!running || busy} onSelect={onStop}>
          <Stop size={14} aria-hidden="true" />
          Stop browser
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * Single-row inspector address bar shared across empty, loading, error, and live states.
 * Uses `type="text"` with `inputMode="url"` so bare hosts and search terms submit.
 */
function PanelToolbarActions({
  compact,
  running,
  busy,
  annotationBusy,
  canAnnotate,
  phonePage,
  onTogglePageSize,
  onReload,
  onAnnotate,
  onOpenFullPage,
  onStop,
}: Pick<
  BrowserPanelToolbarProps,
  | 'running'
  | 'busy'
  | 'annotationBusy'
  | 'canAnnotate'
  | 'phonePage'
  | 'onTogglePageSize'
  | 'onReload'
  | 'onAnnotate'
  | 'onOpenFullPage'
  | 'onStop'
> & { readonly compact: boolean }) {
  if (!running) {
    if (onOpenFullPage === undefined) return null;
    return (
      <IconButton
        label="Open full page"
        variant="ghost"
        size={compact ? 'icon-touch' : 'icon-sm'}
        onClick={onOpenFullPage}
      >
        <ArrowSquareOut size={15} aria-hidden="true" />
      </IconButton>
    );
  }
  const menu = (
    <BrowserPanelOverflowMenu
      compact={compact}
      running={running}
      busy={busy}
      annotationBusy={annotationBusy}
      canAnnotate={canAnnotate}
      phonePage={phonePage}
      onTogglePageSize={onTogglePageSize}
      onReload={onReload}
      onAnnotate={onAnnotate}
      onOpenFullPage={onOpenFullPage}
      onStop={onStop}
    />
  );
  if (compact) {
    return (
      <>
        <IconButton
          label={phonePage ? 'Switch to desktop view' : 'Switch to phone view'}
          variant="ghost"
          size="icon-touch"
          disabled={busy}
          onClick={onTogglePageSize}
        >
          {phonePage ? (
            <Desktop size={16} aria-hidden="true" />
          ) : (
            <DeviceMobile size={16} aria-hidden="true" />
          )}
        </IconButton>
        {menu}
      </>
    );
  }
  return (
    <>
      <IconButton label="Reload" variant="ghost" size="icon-sm" disabled={busy} onClick={onReload}>
        <ArrowsClockwise size={14} aria-hidden="true" />
      </IconButton>
      <IconButton
        label="Annotate screenshot"
        variant="ghost"
        size="icon-sm"
        disabled={busy || annotationBusy || !canAnnotate}
        onClick={onAnnotate}
      >
        {annotationBusy ? <Spinner size={14} /> : <CursorClick size={14} aria-hidden="true" />}
      </IconButton>
      {menu}
    </>
  );
}

export function BrowserPanelToolbar({
  placeholderUrl,
  running,
  busy,
  loading,
  annotationBusy,
  canAnnotate,
  address,
  onAddressChange,
  onAddressFocus,
  onAddressBlur,
  onSubmitAddress,
  onReload,
  onAnnotate,
  onOpenFullPage,
  onStop,
  phonePage,
  onTogglePageSize,
}: BrowserPanelToolbarProps) {
  const compact = useCompactViewport();
  const submit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const target = address.trim() === '' ? placeholderUrl : address.trim();
    if (target !== '') onSubmitAddress(target);
  };

  const dotTone = running ? (loading ? 'info' : 'success') : busy ? 'info' : 'neutral';

  const addressField: ReactNode = (
    <div className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-lg border border-border-subtle bg-surface-subtle px-2.5 focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/20 touch-or-compact:h-10 touch-or-compact:px-3">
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
  );

  return (
    <form
      noValidate
      aria-label="Browser controls"
      onSubmit={submit}
      className="flex shrink-0 items-center gap-1 border-b border-border-subtle px-3 py-2"
    >
      {addressField}
      <PanelToolbarActions
        compact={compact}
        running={running}
        busy={busy}
        annotationBusy={annotationBusy}
        canAnnotate={canAnnotate}
        phonePage={phonePage}
        onTogglePageSize={onTogglePageSize}
        onReload={onReload}
        onAnnotate={onAnnotate}
        onOpenFullPage={onOpenFullPage}
        onStop={onStop}
      />
    </form>
  );
}
