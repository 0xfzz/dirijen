import type { PaneTemplateId } from '@dirijen/web-sdk';
import { PaneSection } from '../../sidebar/pane-section.tsx';
import { SessionRowItem } from '../../sidebar/session-row.tsx';
import { WorkspaceGroupSection } from '../../sidebar/workspace-group.tsx';
import { groupSessionsByWorkspace } from '../../sidebar/workspace-grouping.ts';
import { assignWorkspaceTones } from '../../sidebar/workspace-tone.ts';
import { PaneTemplatePreview } from '../../thread/pane-template-preview.tsx';
import {
  GALLERY_SESSION_ID,
  GALLERY_SESSIONS,
  GALLERY_WORKSPACE,
  GALLERY_WORKSPACE_ID,
  GALLERY_WORKSPACES,
} from '../gallery-fixtures.ts';
import { GallerySection } from '../gallery-primitives.tsx';
import { GalleryViewportFrame, noAnswer, SIDEBAR_ACTIONS } from '../gallery-workspace-shared.tsx';

export function SidebarSection() {
  const group = groupSessionsByWorkspace(GALLERY_SESSIONS, GALLERY_WORKSPACES, '', true)[0];
  const tone = assignWorkspaceTones(GALLERY_WORKSPACES).get(GALLERY_WORKSPACE_ID);
  const templates: readonly PaneTemplateId[] = [
    'single',
    'cols-2',
    'rows-2',
    'top-2-bottom-1',
    'top-1-bottom-2',
  ];

  return (
    <GallerySection
      id="workspace-sidebar"
      title="Sidebar, Workspaces & Panes"
      description="OKLab workspace tints, session rows in every state, drag targets and the data-driven grid template previews."
    >
      <GalleryViewportFrame>
        <div className="space-y-3">
          {group !== undefined && tone !== undefined ? (
            <WorkspaceGroupSection
              group={group}
              tone={tone}
              view="active"
              selectedId={GALLERY_SESSION_ID}
              attentionBySession={new Map([[GALLERY_SESSION_ID, 2]])}
            />
          ) : null}
          <ul className="space-y-1">
            {GALLERY_SESSIONS.map((session) => (
              <SessionRowItem
                key={session.id}
                session={session}
                workspace={GALLERY_WORKSPACE}
                attentionCount={session.pendingAttention.length}
                selected={session.id === GALLERY_SESSION_ID}
                showSubBadge
              />
            ))}
          </ul>
          <PaneSection
            entries={[
              {
                pane: SIDEBAR_ACTIONS.panes[0] as NonNullable<typeof SIDEBAR_ACTIONS.panes>[number],
                sessions: GALLERY_SESSIONS.slice(0, 2).map((session) => ({
                  session,
                  workspace: GALLERY_WORKSPACE,
                  workspaceName: GALLERY_WORKSPACE.name,
                })),
              },
            ]}
            activePaneId="pane_gallery"
            onOpenPane={noAnswer}
            onEditPane={noAnswer}
            onDeletePane={noAnswer}
            onAssignSessionToPane={noAnswer}
            onRemoveSessionFromPane={noAnswer}
            onNavigated={noAnswer}
          />
          <div className="flex flex-wrap items-center gap-3 pt-2 pb-1">
            {templates.map((template) => (
              <div key={template} className="flex items-center gap-1.5">
                <PaneTemplatePreview template={template} size="md" />
                <span className="type-caption text-muted-foreground">{template}</span>
              </div>
            ))}
          </div>
        </div>
      </GalleryViewportFrame>
    </GallerySection>
  );
}
