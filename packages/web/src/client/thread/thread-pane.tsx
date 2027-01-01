import { ChatBody, ChatStart, PaneGrid } from '../lib/deferred-chat.tsx';
import { PaneActionsProvider } from './pane-actions-context.tsx';
import { ThreadPaneHeader } from './thread-pane-header.tsx';
import { type ThreadPaneProps, useThreadPaneState } from './use-thread-pane-state.ts';

export type { PaneActions } from './pane-actions-context.tsx';
export type { PaneLayoutRendererProps } from './pane-grid.tsx';
export type { GridSlotEntry } from './pane-slot-cell.tsx';
export type { ThreadPaneProps, ThreadPaneShellState, ThreadPaneViewState } from './use-thread-pane-state.ts';

/**
 * The main workspace area: displays up to 4 resizable conversation or empty slots
 * (2 per swipeable page on mobile, or 1 fullscreen) above one single shared composer
 * bound to the currently focused pane.
 */
export function ThreadPane({
  paneState,
  shellState,
  onboarding,
  actions,
  layoutRenderer: LayoutRenderer = PaneGrid,
  onActiveSnapshotChange,
  ports,
}: ThreadPaneProps) {
  const model = useThreadPaneState({ paneState, shellState, actions, onActiveSnapshotChange, ports });

  if (model.normalizedCells.length === 0) {
    return <ChatStart model={model} onboarding={onboarding} />;
  }

  return (
    <PaneActionsProvider value={model.paneScopeValue}>
      <main
        id="main-content"
        tabIndex={-1}
        aria-label="Workspace"
        className="@container/workspace flex h-full min-h-0 flex-col bg-background outline-none"
      >
        <ThreadPaneHeader model={model} />
        <ChatBody model={model} LayoutRenderer={LayoutRenderer} />
      </main>
    </PaneActionsProvider>
  );
}
