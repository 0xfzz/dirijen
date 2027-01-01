import { defineSurface } from '@dirijen/web-sdk/ui';
import type { ThreadPaneModel } from './use-thread-pane-state.ts';
import { WorkspacePaneBar } from './workspace-pane-bar.tsx';

export const ThreadPaneHeader = defineSurface('pane.header', ThreadPaneHeaderView);

/** Split-pane workspace bar; renders only when the pane is a multi-session grid. */
function ThreadPaneHeaderView({ model }: { readonly model: ThreadPaneModel }) {
  const {
    isGridView,
    paneSummaries,
    activeSession,
    normalizedCells,
    effectiveTemplate,
    sizes,
    maximizedSession,
    keyboardFocusedPane,
    safeMobilePage,
    mobilePages,
    activeWaitingCount,
    splitCandidates,
    savedPaneName,
    swipeMode,
    barSwipeHandlers,
    handleResetSizes,
    setMobilePage,
    handleChangeSwipeMode,
  } = model;

  if (!isGridView) return null;

  return (
    <WorkspacePaneBar
      panes={paneSummaries}
      activeId={activeSession?.id ?? null}
      slotCount={normalizedCells.length}
      template={effectiveTemplate}
      hasCustomSizes={sizes !== undefined && Object.keys(sizes).length > 0}
      maximizedSessionId={maximizedSession?.id ?? null}
      keyboardFocusMode={keyboardFocusedPane}
      mobilePage={safeMobilePage}
      mobilePages={mobilePages}
      activeWaitingCount={activeWaitingCount}
      addableSessions={splitCandidates}
      savedPaneName={savedPaneName}
      swipeMode={swipeMode}
      barSwipeHandlers={barSwipeHandlers}
      onResetSizes={handleResetSizes}
      onMobilePageChange={setMobilePage}
      onChangeSwipeMode={handleChangeSwipeMode}
    />
  );
}
