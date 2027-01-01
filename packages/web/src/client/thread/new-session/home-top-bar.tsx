import { DirijenMark, defineSurface } from '@dirijen/web-sdk/ui';
import { PanelLauncher } from '../../panels/panel-launcher.tsx';
import { ThreadNavigationToggle } from '../header/thread-header-parts.tsx';
import { usePaneActions } from '../pane-actions-context.tsx';

export const HomeTopBar = defineSurface('onboarding.topBar', HomeTopBarView);

/**
 * Phone home top bar (15.2): brand mark and "New chat" on the left, one chats-drawer
 * toggle on the right, hairline below. Replaces the chat header on the blank session.
 */
function HomeTopBarView() {
  const { sessionsOpen, onToggleSessions, activePanel, onTogglePanel } = usePaneActions();
  return (
    <header
      data-ui="home-top-bar"
      className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-border bg-background pr-2 pl-4 select-none"
    >
      <ThreadNavigationToggle sessionsOpen={sessionsOpen} onToggleSessions={onToggleSessions} />
      <h1 className="m-0 flex min-w-0 items-center gap-2 text-ui-md font-semibold text-foreground">
        <DirijenMark size={18} />
        <span className="truncate">New chat</span>
      </h1>
      {onTogglePanel === undefined ? null : (
        <PanelLauncher hasSession={false} activePanel={activePanel} compact onToggle={onTogglePanel} />
      )}
    </header>
  );
}
