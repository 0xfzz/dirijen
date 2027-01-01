import { useCompactViewport } from '@dirijen/web-sdk/client/hooks/use-compact-viewport';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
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
  /** Phone extras: the status row is gone there, so stop and page size live here. */
  readonly onStop: () => void;
  readonly phonePage: boolean;
  readonly onTogglePageSize: () => void;
}

/** Phone: one row. The address sits in a soft pill led by the live-status dot (design 19.8). */
function PhoneControls({
  field,
  running,
  busy,
  loading,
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
  | 'loading'
  | 'annotationBusy'
  | 'canAnnotate'
  | 'phonePage'
  | 'onTogglePageSize'
  | 'onReload'
  | 'onAnnotate'
  | 'onOpenFullPage'
  | 'onStop'
> & { readonly field: ReactNode }) {
  return (
    <>
      <div className="flex h-10 min-w-0 flex-1 items-center gap-2 rounded-lg bg-muted px-3">
        <StatusDot tone={running ? 'success' : 'neutral'} size="xs" />
        {field}
      </div>
      <IconButton
        label={phonePage ? 'Show the desktop-sized page' : 'Show the phone-sized page'}
        variant="outline"
        size="icon-touch"
        disabled={!running || busy}
        onClick={onTogglePageSize}
      >
        {phonePage ? <Desktop size={16} aria-hidden="true" /> : <DeviceMobile size={16} aria-hidden="true" />}
      </IconButton>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <IconButton label="More browser actions" variant="outline" size="icon-touch">
            <DotsThree size={16} aria-hidden="true" />
          </IconButton>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem disabled={!running || busy} onSelect={onReload}>
            <ArrowsClockwise size={14} aria-hidden="true" />
            Reload
          </DropdownMenuItem>
          <DropdownMenuItem disabled={busy || annotationBusy || !canAnnotate} onSelect={onAnnotate}>
            <CursorClick size={14} aria-hidden="true" />
            Annotate screenshot
          </DropdownMenuItem>
          {onOpenFullPage === undefined ? null : (
            <DropdownMenuItem onSelect={onOpenFullPage}>
              <ArrowSquareOut size={14} aria-hidden="true" />
              Open full page
            </DropdownMenuItem>
          )}
          <DropdownMenuItem disabled={busy} onSelect={onStop}>
            <Stop size={14} aria-hidden="true" />
            Stop browser
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {loading ? <Spinner size={14} label="Loading" className="shrink-0" /> : null}
    </>
  );
}

/** Narrow inspector toolbar: address field plus icon actions. Enter submits, so no Go button is needed. */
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
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    onSubmitAddress(address.trim());
  };
  const field = (
    <Input
      value={address}
      onChange={(event) => onAddressChange(event.target.value)}
      onFocus={onAddressFocus}
      onBlur={onAddressBlur}
      placeholder={placeholderUrl}
      aria-label="Address"
      size="sm"
      spellCheck={false}
      className="h-8 min-w-0 flex-1"
    />
  );
  return (
    <form
      aria-label="Browser controls"
      onSubmit={submit}
      className="flex shrink-0 items-center gap-1.5 px-3 pt-3 pb-2"
    >
      {compact ? (
        <PhoneControls
          field={field}
          running={running}
          busy={busy}
          loading={loading}
          annotationBusy={annotationBusy}
          canAnnotate={canAnnotate}
          phonePage={phonePage}
          onTogglePageSize={onTogglePageSize}
          onReload={onReload}
          onAnnotate={onAnnotate}
          onOpenFullPage={onOpenFullPage}
          onStop={onStop}
        />
      ) : (
        <>
          {field}
          <IconButton
            label="Reload"
            variant="outline"
            size="icon-sm"
            disabled={!running || busy}
            onClick={onReload}
          >
            {loading ? <Spinner size={14} /> : <ArrowsClockwise size={14} aria-hidden="true" />}
          </IconButton>
          <IconButton
            label="Annotate screenshot"
            variant="outline"
            size="icon-sm"
            disabled={!running || busy || annotationBusy || !canAnnotate}
            onClick={onAnnotate}
          >
            {annotationBusy ? <Spinner size={14} /> : <CursorClick size={14} aria-hidden="true" />}
          </IconButton>
          {onOpenFullPage === undefined ? null : (
            <IconButton label="Open full page" variant="outline" size="icon-sm" onClick={onOpenFullPage}>
              <ArrowSquareOut size={14} aria-hidden="true" />
            </IconButton>
          )}
        </>
      )}
    </form>
  );
}
