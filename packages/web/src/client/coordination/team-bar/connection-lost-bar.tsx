import { Button, defineSurface } from '@dirijen/web-sdk/ui';
import { ArrowsClockwise, WarningCircle } from '@phosphor-icons/react';

export const ConnectionLostBar = defineSurface('thread.connectionLost', ConnectionLostBarView);

/**
 * Takes the team bar's slot while the event stream is down. Reconnect reloads the
 * app because the stream client has no in-place reconnect; the chat is kept locally.
 */
function ConnectionLostBarView() {
  return (
    <div
      data-ui="connection-lost-strip"
      role="status"
      className="flex min-h-10 shrink-0 items-center gap-2 border-b border-warning-border bg-warning-soft px-3 py-1.5 text-ui-xs text-warning max-compact:px-4"
    >
      <WarningCircle size={14} className="shrink-0" aria-hidden="true" />
      <span className="min-w-0 flex-1">Connection lost — your chat and draft are saved on this device.</span>
      <Button
        type="button"
        size="compact"
        variant="outline"
        onClick={() => window.location.reload()}
        className="h-6.5 min-h-6.5 gap-2 rounded-lg bg-card px-3 text-ui-xs font-medium text-foreground touch-or-compact:min-h-11"
      >
        <ArrowsClockwise size={12} aria-hidden="true" />
        <span>Reconnect</span>
      </Button>
    </div>
  );
}
