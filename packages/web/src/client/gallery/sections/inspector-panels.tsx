/** Every inspector tab over the mock client, plus the shared no-chat, error and dialog states. */
import { Button } from '@dirijen/web-sdk/ui';
import { UsersThree } from '@phosphor-icons/react';
import { type ReactNode, useState } from 'react';
import { FilesPanel } from '../../files/files-panel.tsx';
import { GitPanel } from '../../git/git-panel.tsx';
import { AgentsPanel } from '../../panels/agents-panel.tsx';
import { AgentsCancelAllDialog, AgentsCloseRunDialog } from '../../panels/agents-panel-dialogs.tsx';
import { InspectorNoSessionState } from '../../panels/inspector-empty-state.tsx';
import { LogsPanel } from '../../panels/logs-panel.tsx';
import { PanelErrorAlert } from '../../panels/panel-error-alert.tsx';
import {
  GALLERY_COORDINATION_PARTICIPANTS,
  GALLERY_SESSION,
  GALLERY_SESSION_ID,
} from '../gallery-fixtures.ts';
import { GallerySection } from '../gallery-primitives.tsx';
import { noAnswer } from '../gallery-workspace-shared.tsx';

function PanelFrame({ children }: { readonly children: ReactNode }) {
  return (
    <div className="flex h-96 min-w-0 flex-col overflow-hidden rounded-xl border border-border bg-sidebar">
      {children}
    </div>
  );
}

export function InspectorPanelsSection() {
  const [dialog, setDialog] = useState<'cancel' | 'close' | null>(null);
  const [reason, setReason] = useState('');
  const [closeState, setCloseState] = useState<'cancelled' | 'completed'>('cancelled');
  const close = (): void => setDialog(null);

  return (
    <GallerySection
      id="workspace-inspector-panels"
      title="Inspector panels"
      description="Agents, Logs, Files and Changes as live panels, with the shared no-chat, load-error and confirmation states."
    >
      <div className="grid grid-cols-1 gap-3 @container/inspector sm:grid-cols-2">
        <PanelFrame>
          <AgentsPanel session={GALLERY_SESSION} />
        </PanelFrame>
        <PanelFrame>
          <LogsPanel sessionId={GALLERY_SESSION_ID} active={false} />
        </PanelFrame>
        <PanelFrame>
          <FilesPanel session={GALLERY_SESSION} />
        </PanelFrame>
        <PanelFrame>
          <GitPanel session={GALLERY_SESSION} active />
        </PanelFrame>
        <PanelFrame>
          <InspectorNoSessionState
            panelId="agents"
            icon={<UsersThree size={28} aria-hidden="true" />}
            hint="Select or start a conversation to see its coordination run."
          />
        </PanelFrame>
        <PanelFrame>
          <div className="p-3">
            <PanelErrorAlert
              title="Could not load details"
              description="Retry to load the chat details."
              onRetry={noAnswer}
            />
          </div>
        </PanelFrame>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" size="sm" responsiveTouch onClick={() => setDialog('cancel')}>
          Cancel all agents…
        </Button>
        <Button type="button" variant="outline" size="sm" responsiveTouch onClick={() => setDialog('close')}>
          Close run…
        </Button>
      </div>
      <AgentsCancelAllDialog
        open={dialog === 'cancel'}
        onOpenChange={close}
        activeDescendants={GALLERY_COORDINATION_PARTICIPANTS}
        reason={reason}
        onReasonChange={setReason}
        error={null}
        cancelling={false}
        onConfirm={async () => close()}
      />
      <AgentsCloseRunDialog
        open={dialog === 'close'}
        onOpenChange={close}
        state={closeState}
        onStateChange={setCloseState}
        reason={reason}
        onReasonChange={setReason}
        error={null}
        closing={false}
        onConfirm={async () => close()}
      />
    </GallerySection>
  );
}
