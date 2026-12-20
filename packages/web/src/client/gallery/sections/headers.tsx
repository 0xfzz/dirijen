import type { SessionGitContext } from '@dirijen/web-sdk';
import { useState } from 'react';
import { PanelLauncher } from '../../panels/panel-launcher.tsx';
import { ConversationActionsMenu } from '../../thread/conversation-actions-menu.tsx';
import { SessionCwdContextBarView } from '../../thread/cwd-context-pill.tsx';
import { ThreadHeaderView } from '../../thread/thread-header.tsx';
import { WorkspacePaneBar } from '../../thread/workspace-pane-bar.tsx';
import {
  GALLERY_CWD,
  GALLERY_GIT_CONTEXT,
  GALLERY_SESSION,
  GALLERY_SESSION_ID,
  GALLERY_SESSIONS,
} from '../gallery-fixtures.ts';
import { GallerySection } from '../gallery-primitives.tsx';
import { GalleryViewportFrame, noAnswer } from '../gallery-workspace-shared.tsx';

export function HeadersSection() {
  const [gitContext] = useState<SessionGitContext | null>(GALLERY_GIT_CONTEXT);

  return (
    <GallerySection
      id="workspace-headers"
      title="Thread Header & Split-Pane Bar"
      description="Single-pane and focused/unfocused split headers, reconnecting badge, git context popover and the mobile pane switcher."
    >
      <GalleryViewportFrame>
        <div className="space-y-3">
          <ThreadHeaderView
            session={GALLERY_SESSION}
            title="Refactor gallery views"
            status={{ connected: true, error: null, lastSeq: 12 }}
            gitContext={gitContext}
            onRefreshGit={noAnswer}
          />
          <ThreadHeaderView
            session={GALLERY_SESSIONS[1]}
            title="Polish composer controls"
            showShellControls={false}
            isFocusedPane
            paneNumber={1}
            status={{ connected: false, error: 'Reconnecting', lastSeq: 8 }}
          />
          <ThreadHeaderView
            session={GALLERY_SESSIONS[2]}
            title="Waiting on approval"
            showShellControls={false}
            paneNumber={2}
          />
          <SessionCwdContextBarView cwd={GALLERY_CWD} gitContext={GALLERY_GIT_CONTEXT} onRefresh={noAnswer} />
          <div className="flex flex-wrap items-center gap-2">
            <PanelLauncher hasSession activePanel={null} waitingCount={2} onToggle={noAnswer} />
            <ConversationActionsMenu
              session={GALLERY_SESSION}
              renameOpen={false}
              onRenameOpenChange={noAnswer}
              splitCandidates={[]}
            />
          </div>
          <WorkspacePaneBar
            panes={GALLERY_SESSIONS.slice(0, 2).map((session) => ({
              session,
              title: session.title ?? session.id,
              waitingCount: session.pendingAttention.length,
            }))}
            activeId={GALLERY_SESSION_ID}
            template="cols-2"
            mobilePage={0}
            mobilePages={2}
            activeWaitingCount={1}
            addableSessions={[]}
            onMobilePageChange={noAnswer}
          />
        </div>
      </GalleryViewportFrame>
    </GallerySection>
  );
}
