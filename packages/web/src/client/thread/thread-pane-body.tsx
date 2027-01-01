import { describeError } from '@dirijen/web-sdk/client';
import { Alert, AlertDescription, Button, defineSurface, ScopeProvider } from '@dirijen/web-sdk/ui';
import type { ComponentType, ReactNode } from 'react';
import { Composer } from '../composer/composer.tsx';
import { ComposerTargetStrip } from '../composer/crown/composer-target-strip.tsx';
import { appendOptimisticUserMessage } from '../hooks/use-thread.ts';
import { sessionIsBusy } from '../sidebar/session-title.ts';
import type { PaneLayoutRendererProps } from './pane-grid.tsx';
import { EmptyPaneSlot, FilledDropCell, type GridSlotEntry } from './pane-slot-cell.tsx';
import { SessionPane } from './session-pane.tsx';
import { countPendingForSession, type ThreadPaneModel } from './use-thread-pane-state.ts';

export const ThreadPaneBody = defineSurface('thread.body', ThreadPaneBodyView);

/** Grid, swipe container, and the shared composer tray for an active thread pane. */
function ThreadPaneBodyView({
  model,
  LayoutRenderer,
}: {
  readonly model: ThreadPaneModel;
  readonly LayoutRenderer: ComponentType<PaneLayoutRendererProps>;
}) {
  const {
    activeSession,
    adapters,
    compact,
    sizes,
    client,
    events,
    upsertSession,
    toast,
    onAssignSlotSession,
    onFocusPane,
    onSelectSession,
    resetNonce,
    mobilePages,
    safeMobilePage,
    swipeMode,
    swipeAnimDir,
    setSwipeAnimDir,
    setComposerFocused,
    authDrift,
    setAuthDrift,
    normalizedCells,
    isGridView,
    effectiveTemplate,
    maximizedSession,
    handleSnapshotChange,
    handleLayoutUserChange,
    handleResetSizes,
    bodySwipeHandlers,
    splitCandidates,
    keyboardFocusedPane,
    maximizedSlotIndex,
    visibleCells,
    attentionPending,
    paneSummaries,
    now,
  } = model;

  const renderGridCell = (cell: GridSlotEntry, isFullscreenCell = false): ReactNode => {
    if (cell.session === null) {
      return (
        <ScopeProvider
          key={`empty-slot-${cell.slotIndex}`}
          value={{ paneSlotIndex: cell.slotIndex, surface: 'pane-slot' }}
        >
          <EmptyPaneSlot
            slotIndex={cell.slotIndex}
            compact={compact}
            candidates={splitCandidates}
            onAssignSession={onAssignSlotSession}
          />
        </ScopeProvider>
      );
    }

    const paneSession = cell.session;
    const isFocused = activeSession !== undefined && paneSession.id === activeSession.id;
    const paneAdapter = adapters.find((candidate) => candidate.id === paneSession.adapterId);
    const cellPane = (
      <SessionPane
        key={paneSession.id}
        session={paneSession}
        adapter={paneAdapter}
        waitingCount={countPendingForSession(attentionPending, paneSession.id, now)}
        multiPane={isGridView}
        isFocused={isFocused}
        isMaximized={isFullscreenCell}
        paneNumber={isGridView ? cell.slotIndex + 1 : undefined}
        slotIndex={cell.slotIndex}
        hideHeader={compact && isGridView && visibleCells.length === 1 && !isFullscreenCell}
        splitCandidates={isGridView ? undefined : splitCandidates}
        onSnapshotChange={handleSnapshotChange}
      />
    );

    const scopedCell = (
      <ScopeProvider
        key={paneSession.id}
        value={{
          workspaceId: paneSession.workspaceId,
          paneSlotIndex: cell.slotIndex,
          sessionId: paneSession.id,
          surface: 'pane-slot',
        }}
      >
        {cellPane}
      </ScopeProvider>
    );

    if (!isGridView || onAssignSlotSession === undefined) return scopedCell;
    return (
      <FilledDropCell key={paneSession.id} slotIndex={cell.slotIndex} onAssignSession={onAssignSlotSession}>
        {scopedCell}
      </FilledDropCell>
    );
  };

  return (
    <>
      <div
        data-ui="pane-grid"
        data-pane-template={
          maximizedSession !== undefined
            ? 'fullscreen'
            : keyboardFocusedPane
              ? 'mobile-keyboard'
              : compact && isGridView
                ? visibleCells.length > 1
                  ? 'mobile-2'
                  : 'mobile-1'
                : effectiveTemplate
        }
        data-pane-count={normalizedCells.length}
        data-visible-panes={visibleCells.length}
        data-mobile-page={compact && mobilePages > 1 ? safeMobilePage : undefined}
        data-swipe-mode={compact && isGridView ? swipeMode : undefined}
        data-swipe-transition={swipeAnimDir ?? undefined}
        onAnimationEnd={() => {
          if (swipeAnimDir !== null) setSwipeAnimDir(null);
        }}
        {...(swipeMode === 'anywhere' ? bodySwipeHandlers : undefined)}
        className="flex min-h-0 flex-1 flex-col overflow-hidden overscroll-x-contain touch-pan-y"
      >
        {maximizedSession !== undefined ? (
          <div data-ui="pane-fullscreen" className="flex min-h-0 flex-1 flex-col">
            {renderGridCell({ slotIndex: maximizedSlotIndex, session: maximizedSession }, true)}
          </div>
        ) : (
          <LayoutRenderer
            cells={visibleCells}
            template={effectiveTemplate}
            compact={compact}
            occupied={normalizedCells.some((cell) => cell.session !== null)}
            sizes={sizes}
            resetNonce={resetNonce}
            onLayoutUserChange={handleLayoutUserChange}
            onResetSizes={handleResetSizes}
            renderCell={(cell) => renderGridCell(cell, false)}
          />
        )}
      </div>

      <div
        data-thread-container=""
        className="@container/thread shrink-0 bg-background"
        onFocusCapture={() => setComposerFocused(true)}
        onBlurCapture={(event) => {
          const next = event.relatedTarget as Node | null;
          if (next && event.currentTarget.contains(next)) return;
          setComposerFocused(false);
        }}
      >
        {activeSession !== undefined ? (
          <ScopeProvider
            value={{
              workspaceId: activeSession.workspaceId,
              sessionId: activeSession.id,
              surface: 'composer',
              targetId: `composer:${activeSession.id}`,
            }}
          >
            {authDrift ? (
              <div className="px-4 max-compact:px-3">
                <Alert
                  variant="warning"
                  className="mx-auto mb-1.5 flex w-full max-w-(--chat-content-max-width) flex-wrap items-center justify-between gap-2 px-3 py-1.5 text-ui-xs"
                >
                  <AlertDescription className="text-ui-xs text-foreground">
                    Account changed ({authDrift.fromLabel} → {authDrift.toLabel}). Resume may fail under the
                    active credentials.
                  </AlertDescription>
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    onClick={() => {
                      void client
                        .createSession({
                          adapterId: activeSession.adapterId,
                          cwd: activeSession.cwd,
                          workspaceId: activeSession.workspaceId,
                        })
                        .then((created) => {
                          upsertSession(created);
                          if (onSelectSession !== undefined) onSelectSession(created.id);
                          else onFocusPane(created.id);
                          setAuthDrift(null);
                        })
                        .catch((err: unknown) => {
                          toast.push(describeError(err, 'Failed to create new session'), 'destructive');
                        });
                    }}
                  >
                    Start New Session
                  </Button>
                </Alert>
              </div>
            ) : null}
            <Composer
              key={`composer:${activeSession.id}`}
              client={client}
              sessionId={activeSession.id}
              session={activeSession}
              busy={sessionIsBusy(activeSession.state)}
              onOptimisticSubmit={(sid, text, attachments, clientRequestId, meta) => {
                const optimistic = appendOptimisticUserMessage(
                  events,
                  sid,
                  text,
                  attachments.map((a) => ({ id: a.id, name: a.name, mediaType: a.mediaType })),
                  clientRequestId,
                  meta,
                );
                return optimistic === null ? null : () => optimistic.discard();
              }}
              multiTarget={paneSummaries.length > 1}
              above={
                paneSummaries.length > 1 ? (
                  <ComposerTargetStrip
                    panes={paneSummaries}
                    activeId={activeSession.id}
                    compact={compact}
                    onSelectTarget={onFocusPane}
                  />
                ) : undefined
              }
            />
          </ScopeProvider>
        ) : null}
      </div>
    </>
  );
}
