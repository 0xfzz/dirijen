import { Button, defineSurface, EmptyState, Spinner } from '@dirijen/web-sdk/ui';
import { ArrowSquareOut, ArrowsClockwise, UserCircle, WarningCircle } from '@phosphor-icons/react';

export const NoAssistantsEmptyState = defineSurface('onboarding.empty', NoAssistantsEmptyStateView);

/**
 * Shown while no assistant is installed (FigCraft 03.5 Empty, 03.6 Loading, 03.7 Error).
 * It replaces the whole home stage, so the starters and composer stay hidden here.
 */
function NoAssistantsEmptyStateView({
  refreshing,
  loadError = null,
  onRefresh,
  onManageHarnesses,
}: {
  refreshing: boolean;
  /** Set when the installed-assistant list failed to load; the empty copy would be misleading then. */
  loadError?: string | null | undefined;
  onRefresh: () => void;
  /** Open Settings → Harnesses, where an assistant is installed and configured. */
  onManageHarnesses?: (() => void) | undefined;
}) {
  const failed = loadError !== null && !refreshing;
  const checking = refreshing;
  const copy = failed
    ? {
        icon: <WarningCircle size={18} aria-hidden="true" />,
        title: 'Couldn’t load assistants',
        hint: 'Check the server connection or manage installed assistants in Settings.',
      }
    : checking
      ? {
          icon: <Spinner size={18} />,
          title: 'Checking installed assistants…',
          hint: 'This only takes a moment.',
        }
      : {
          icon: <UserCircle size={18} aria-hidden="true" />,
          title: 'No assistants installed',
          hint: 'Install or connect an assistant to start a conversation.',
        };
  return (
    <div className="mx-auto flex w-full max-w-148 px-4 py-8">
      <EmptyState
        variant="sheet"
        className="max-w-140"
        icon={copy.icon}
        title={copy.title}
        hint={copy.hint}
        action={
          checking ? undefined : (
            <div className="flex flex-wrap items-center justify-center gap-2">
              {onManageHarnesses === undefined ? null : (
                <Button
                  type="button"
                  variant="default"
                  size="sm"
                  onClick={onManageHarnesses}
                  className="min-h-9 gap-1.5 touch-or-compact:min-h-11"
                >
                  <ArrowSquareOut size={14} aria-hidden="true" />
                  <span>Open Harnesses</span>
                </Button>
              )}
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={onRefresh}
                className="min-h-9 gap-1.5 touch-or-compact:min-h-11"
              >
                <ArrowsClockwise size={14} aria-hidden="true" />
                <span>{failed ? 'Retry' : 'Refresh'}</span>
              </Button>
            </div>
          )
        }
      />
    </div>
  );
}
