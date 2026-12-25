import { APP_NAME } from '@dirijen/web-sdk';
import { Overridable, Slot } from '@dirijen/web-sdk/ui';
import type { OnboardingProps } from './onboarding-state.tsx';
import { OnboardingState } from './onboarding-state.tsx';
import { PaneActionsProvider } from './pane-actions-context.tsx';
import { ThreadHeader } from './thread-header.tsx';
import type { ThreadPaneModel } from './use-thread-pane-state.ts';

/** Empty-workspace pane: header, empty slot, and onboarding surface. */
export function ThreadPaneEmpty({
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
          <Overridable
            id="thread.header"
            props={{ session: undefined, title: hasSessions ? APP_NAME : 'Welcome', compact }}
            fallback={() => <ThreadHeader session={undefined} title={hasSessions ? APP_NAME : 'Welcome'} />}
          />
          <Slot id="thread.empty" context={{ hasSessions }} />
          <div className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain">
            <div className="my-auto w-full">
              <Overridable id="app.onboarding" fallback={() => <OnboardingState {...onboarding} />} />
            </div>
          </div>
        </div>
      </main>
    </PaneActionsProvider>
  );
}
