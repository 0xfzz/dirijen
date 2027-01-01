import { APP_NAME } from '@dirijen/web-sdk';
import { defineSurface, Slot } from '@dirijen/web-sdk/ui';
import { GlobeHorizonBackdrop } from './new-session/globe-horizon-backdrop.tsx';
import type { OnboardingProps } from './onboarding-state.tsx';
import { OnboardingState } from './onboarding-state.tsx';
import { PaneActionsProvider } from './pane-actions-context.tsx';
import { ThreadHeaderSurface } from './thread-header-surface.tsx';

import type { ThreadPaneModel } from './use-thread-pane-state.ts';

const OnboardingSurface = defineSurface('app.onboarding', OnboardingState);

export const ThreadPaneEmpty = defineSurface('thread.emptyPane', ThreadPaneEmptyView);

/** Empty-workspace pane: header, empty slot, and onboarding surface. */
function ThreadPaneEmptyView({
  model,
  onboarding,
}: {
  readonly model: ThreadPaneModel;
  readonly onboarding: OnboardingProps;
}) {
  const { paneScopeValue, compact, hasSessions } = model;
  return (
    <PaneActionsProvider value={paneScopeValue}>
      <main
        id="main-content"
        tabIndex={-1}
        aria-label="Workspace"
        className="@container/workspace flex h-full min-h-0 flex-col bg-background outline-none"
      >
        <div data-thread-container="" className="@container/thread flex min-h-0 flex-1 flex-col">
          <ThreadHeaderSurface
            session={undefined}
            title={hasSessions ? APP_NAME : 'Welcome'}
            compact={compact}
          />
          <Slot id="thread.empty" context={{ hasSessions }} />
          <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
            <GlobeHorizonBackdrop />
            {/* Compact hands scrolling to the home itself, which keeps its composer docked. */}
            <div className="relative z-10 flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain max-compact:overflow-hidden">
              <div className="my-auto w-full max-compact:my-0 max-compact:flex max-compact:h-full max-compact:min-h-0 max-compact:flex-col">
                <OnboardingSurface {...onboarding} />
              </div>
            </div>
          </div>
        </div>
      </main>
    </PaneActionsProvider>
  );
}
