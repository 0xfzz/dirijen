/**
 * Individual showcase sections mounted by `gallery-workspace.tsx`.
 *
 * Each section renders production components inside real providers backed by the
 * deterministic mock client in `gallery-fixtures.ts`.
 */
import type {
  AttentionRequest,
  GitPanelFileRow,
  PaneTemplateId,
  PluginSnapshot,
  PromptReference,
  SessionGitContext,
} from '@dirijen/web-sdk';
import {
  AgentAvatar,
  Badge,
  Button,
  Card,
  CardContent,
  ListFrame,
  SegmentedControl,
} from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { type ReactNode, useState } from 'react';
import { describeAcceptance } from '../attention/acceptance.ts';
import { AuthCard } from '../attention/auth-card.tsx';
import { gatesFor } from '../attention/capabilities.ts';
import { FeedbackBanner } from '../attention/feedback-banner.tsx';
import { FormCard } from '../attention/form-card.tsx';
import { GenericCard } from '../attention/generic-card.tsx';
import { LimitCard } from '../attention/limit-card.tsx';
import { PermissionCard } from '../attention/permission-card.tsx';
import { PlanCard } from '../attention/plan-card.tsx';
import { QuestionCard } from '../attention/question-card.tsx';
import { TrustCard } from '../attention/trust-card.tsx';
import { AutocompletePopover } from '../composer/autocomplete-popover.tsx';
import { createSlashCommandProvider } from '../composer/completion-providers.tsx';
import { Composer } from '../composer/composer.tsx';
import { ComposerReferencesBar } from '../composer/composer-toolbar.tsx';
import { PastPromptsDialog } from '../composer/past-prompts-popover.tsx';
import { AgentAvatarCustomizer } from '../coordination/agent-avatar-customizer.tsx';
import { DelegationBar } from '../coordination/delegation-bar.tsx';
import { CrewDock } from '../coordination/lifecycle/crew-dock.tsx';
import { CrewGlanceCard } from '../coordination/lifecycle/crew-glance-card.tsx';
import { CrewStoryStripView } from '../coordination/lifecycle/crew-story-strip.tsx';
import { CrewWorld } from '../coordination/lifecycle/crew-world.tsx';
import { buildCrewModel, buildCrewStory } from '../coordination/lifecycle/model.ts';
import { DEFAULT_CREW_PREFERENCES } from '../coordination/lifecycle/preferences.ts';
import { CoordinationTargetChips } from '../coordination/message-target-chips.tsx';
import { RunView } from '../coordination/run-view.tsx';
import { ThreadHeaderCoordinationPillView } from '../coordination/thread-header-pill.tsx';
import type { CoordinationRunHook } from '../coordination/use-coordination-run.ts';
import { FileBrowser } from '../files/file-browser.tsx';
import type { FileRef } from '../files/file-preview.tsx';
import { GitDiffView } from '../git/git-diff-view.tsx';
import { GitFileList } from '../git/git-file-list.tsx';
import { groupGitPanelFiles } from '../git/git-panel-view.ts';
import { parseGitPatches } from '../git/patch-parser.ts';
import { HarnessCard } from '../harnesses/harness-card.tsx';
import { AppProvider, SessionSyncProvider } from '../hooks/app-context.tsx';
import { HarnessBadge, HarnessGlyph } from '../lib/harness-meta.tsx';
import { DetailPanel } from '../panels/detail-panel.tsx';
import { OverviewPanel } from '../panels/overview-panel.tsx';
import { PanelLauncher } from '../panels/panel-launcher.tsx';
import { PluginCard } from '../plugins/plugin-card.tsx';
import { PaneSection } from '../sidebar/pane-section.tsx';
import { SessionRowItem } from '../sidebar/session-row.tsx';
import { SidebarActionsProvider, type SidebarScopeValue } from '../sidebar/sidebar-context.tsx';
import { WorkspaceGroupSection } from '../sidebar/workspace-group.tsx';
import { groupSessionsByWorkspace } from '../sidebar/workspace-grouping.ts';
import { assignWorkspaceTones } from '../sidebar/workspace-tone.ts';
import { ContextMeter } from '../thread/controls/context-meter.tsx';
import { ConversationActionsMenu } from '../thread/conversation-actions-menu.tsx';
import { SessionCwdContextBarView } from '../thread/cwd-context-pill.tsx';
import { AssistantModelPopover } from '../thread/new-session/assistant-model-popover.tsx';
import { ModePill } from '../thread/new-session/mode-pill.tsx';
import { NoAssistantsEmptyState } from '../thread/new-session/onboarding-subpanel.tsx';
import { TargetSelectors } from '../thread/new-session/target-selectors.tsx';
import { OnboardingState } from '../thread/onboarding-state.tsx';
import { PaneActionsProvider, type PaneScopeValue } from '../thread/pane-actions-context.tsx';
import { PaneTemplatePreview } from '../thread/pane-template-preview.tsx';
import { ThreadHeaderView } from '../thread/thread-header.tsx';
import { WorkspacePaneBar } from '../thread/workspace-pane-bar.tsx';
import {
  createGalleryEventHub,
  createGalleryMockClient,
  GALLERY_ADAPTER_INFO,
  GALLERY_ADAPTERS,
  GALLERY_ATTENTION_REQUESTS,
  GALLERY_COORDINATION_CATALOG,
  GALLERY_COORDINATION_EVENTS,
  GALLERY_COORDINATION_MESSAGES,
  GALLERY_COORDINATION_PARTICIPANTS,
  GALLERY_CWD,
  GALLERY_GIT_CONTEXT,
  GALLERY_MANAGED_ADAPTER,
  GALLERY_MESSAGES,
  GALLERY_SESSION,
  GALLERY_SESSION_ID,
  GALLERY_SESSIONS,
  GALLERY_WORKSPACE,
  GALLERY_WORKSPACE_ID,
  GALLERY_WORKSPACES,
} from './gallery-fixtures.ts';
import { GallerySection } from './gallery-primitives.tsx';

const client = createGalleryMockClient();
const events = createGalleryEventHub();
const gates = gatesFor(undefined);
const noAnswer = () => {};

const VIEWPORTS = [
  { value: 'desktop', label: 'Desktop (100%)' },
  { value: 'tablet', label: 'Tablet (720px)' },
  { value: 'mobile', label: 'Mobile (390px)' },
] as const;

type ViewportMode = (typeof VIEWPORTS)[number]['value'];

/** Constrain a preview to a real container query width without resizing the browser. */
export function GalleryViewportFrame({ children }: { children: ReactNode }) {
  const [mode, setMode] = useState<ViewportMode>('desktop');
  const width = mode === 'tablet' ? 'max-w-180' : mode === 'mobile' ? 'max-w-97.5' : 'max-w-none';

  return (
    <div className="space-y-3">
      <SegmentedControl
        aria-label="Preview viewport"
        value={mode}
        onValueChange={setMode}
        options={VIEWPORTS}
        className="hidden flex-nowrap overflow-x-auto scrollbar-none compact:inline-flex"
      />
      <div className="isolate w-full overflow-x-auto rounded-xl border border-border bg-background p-3">
        <div
          data-thread-container=""
          className={cn('@container/thread @container/gallery-viewport mx-auto w-full', width)}
        >
          {children}
        </div>
      </div>
    </div>
  );
}

const REFERENCES: readonly PromptReference[] = [
  {
    id: 'ref_gallery_file',
    kind: 'file',
    name: 'index.ts',
    detail: '/workspace/dirijen/src/index.ts',
    token: '@index.ts',
    path: '/workspace/dirijen/src/index.ts',
    serialized: '/workspace/dirijen/src/index.ts',
    snippet: 'export const gallery = true;',
  },
  {
    id: 'ref_gallery_diff',
    kind: 'git-diff',
    name: 'index.ts:4-9',
    detail: '/workspace/dirijen/src/index.ts in commit d9d6391',
    token: '@index.ts:4-9',
    path: '/workspace/dirijen/src/index.ts',
    range: { start: 4, end: 9 },
    context: 'commit d9d6391',
    serialized: '/workspace/dirijen/src/index.ts:4-9 in commit d9d6391',
    snippet: '+  return renderWorkspaceGallery();',
  },
];

const ATTENTION_REQUESTS: readonly AttentionRequest[] = [
  ...GALLERY_ATTENTION_REQUESTS,
  {
    id: 'att_gallery_plan',
    sessionId: GALLERY_SESSION_ID,
    generation: 1,
    kind: 'plan',
    title: 'Apply gallery refactor plan',
    detail: '1. Extract the shared shell\n2. Rewire the eight cards\n3. Verify in the gallery',
    canDefer: true,
    createdAt: 1_700_000_002_000,
  },
  {
    id: 'att_gallery_form',
    sessionId: GALLERY_SESSION_ID,
    generation: 1,
    kind: 'form',
    title: 'Configure export',
    canDefer: true,
    schema: {
      type: 'object',
      properties: {
        format: { type: 'string', enum: ['json', 'markdown'], title: 'Format' },
        includeDiffs: { type: 'boolean', title: 'Include diffs' },
      },
      required: ['format'],
    },
    createdAt: 1_700_000_003_000,
  },
  {
    id: 'att_gallery_form_raw',
    sessionId: GALLERY_SESSION_ID,
    generation: 1,
    kind: 'form',
    title: 'Raw JSON fallback',
    detail: 'Unrecognised schema shape still offers a JSON field.',
    canDefer: true,
    schema: { unsupported: true },
    createdAt: 1_700_000_004_000,
  },
  {
    id: 'att_gallery_auth',
    sessionId: GALLERY_SESSION_ID,
    generation: 1,
    kind: 'auth',
    title: 'Sign in to continue',
    detail: 'Authenticate with the example identity provider.',
    url: 'https://example.com/sign-in',
    canDefer: true,
    createdAt: 1_700_000_005_000,
  },
  {
    id: 'att_gallery_trust',
    sessionId: GALLERY_SESSION_ID,
    generation: 1,
    kind: 'trust',
    title: 'Trust this folder?',
    detail: '/workspace/dirijen',
    canDefer: true,
    options: [
      { id: 'trust_once', label: 'Trust once', kind: 'allow_once' },
      { id: 'trust_always', label: 'Trust this project', kind: 'allow_always' },
    ],
    createdAt: 1_700_000_006_000,
  },
  {
    id: 'att_gallery_limit',
    sessionId: GALLERY_SESSION_ID,
    generation: 1,
    kind: 'limit',
    title: 'Rate limit reached',
    detail: 'Continue past the limit or stop here?',
    canDefer: true,
    createdAt: 1_700_000_007_000,
  },
  {
    id: 'att_gallery_generic',
    sessionId: GALLERY_SESSION_ID,
    generation: 1,
    // A forward-compatible synthetic kind this build does not know: the
    // generic card must preview an unknown kind, not duplicate Permission.
    kind: 'checkpoint' as AttentionRequest['kind'],
    title: 'Save checkpoint before migration?',
    detail: 'The generic card covers kinds this build does not know yet.',
    canDefer: true,
    createdAt: 1_700_000_008_000,
  },
];

function requestOf(kind: AttentionRequest['kind']): AttentionRequest {
  const request = ATTENTION_REQUESTS.find((candidate) => candidate.kind === kind);
  if (request === undefined) throw new Error(`Missing gallery attention fixture: ${kind}`);
  return request;
}

const PANE_ACTIONS: PaneScopeValue = {
  status: events.status(),
  compact: false,
  sessionsOpen: false,
  activePanel: null,
  onFocusPane: noAnswer,
  onClosePane: noAnswer,
  onOpenInPane: noAnswer,
  onCollapsePanes: noAnswer,
  onCreateNamedPane: noAnswer,
  onEditPaneSetup: noAnswer,
  onToggleSessions: noAnswer,
  onTogglePanel: noAnswer,
};

const SIDEBAR_ACTIONS: SidebarScopeValue = {
  workspaces: [...GALLERY_WORKSPACES],
  panes: [
    {
      id: 'pane_gallery',
      name: 'Gallery grid',
      sessionIds: [GALLERY_SESSION_ID, 'ses_gallery_working'],
      createdAt: 1_700_000_000_000,
    },
  ],
  draggingSession: null,
  onSessionDragStart: noAnswer,
  onSessionDragEnd: noAnswer,
  onSelect: noAnswer,
  onOpenInPane: noAnswer,
  onOpenPane: noAnswer,
  onCreatePane: noAnswer,
  onEditPane: noAnswer,
  onDeletePane: noAnswer,
  onAssignSessionToPane: noAnswer,
  onRemoveSessionFromPane: noAnswer,
  onRefresh: noAnswer,
  onCreate: noAnswer,
  onCreateInWorkspace: noAnswer,
  onCreateWorkspace: noAnswer,
  onEditWorkspace: noAnswer,
  onCreateWorktree: noAnswer,
  onOpenSettings: noAnswer,
  onOpenPolicy: noAnswer,
  onOpenPlugins: noAnswer,
  onRenameSession: noAnswer,
  onArchiveSession: noAnswer,
  onDeleteSession: noAnswer,
  onMoveSessionToWorkspace: noAnswer,
  onNavigated: noAnswer,
};

const pluginSnapshot = {
  id: 'gallery-plugin',
  displayName: 'Gallery Plugin',
  version: '1.0.0',
  sourceType: 'user',
  sourcePath: '/workspace/dirijen/plugins/gallery',
  layer: 'user',
  priority: 100,
  loadOrder: 1,
  enabled: true,
  status: 'active',
  lastError: null,
  capabilities: [],
  requires: [],
  after: [],
  before: [],
  settingsSchema: {
    type: 'object',
    properties: { density: { type: 'string', enum: ['compact', 'comfortable'] } },
  },
  settings: { density: 'compact' },
  grantedCaps: [],
} as PluginSnapshot;

const GIT_FILE: GitPanelFileRow = {
  path: 'src/index.ts',
  status: 'M',
  additions: 4,
  deletions: 2,
  binary: false,
  untracked: false,
};

const GIT_FILES: readonly GitPanelFileRow[] = [GIT_FILE];

const GIT_PATCH_TEXT = `diff --git a/src/index.ts b/src/index.ts
index 1111111..2222222 100644
--- a/src/index.ts
+++ b/src/index.ts
@@ -1,6 +1,8 @@
 import { createApp } from './app.ts';
 
-export function start() {
-  return createApp();
+export function start(port = 8787) {
+  const app = createApp();
+  app.listen(port);
+  return app;
 }
`;

const GIT_PARSED_PATCH = parseGitPatches(GIT_PATCH_TEXT)[0];

/** One provider stack for every live workspace preview. */
export function GalleryProviders({ children }: { children: ReactNode }) {
  return (
    <AppProvider services={{ client, events }}>
      <SessionSyncProvider
        sync={{ upsertSession: noAnswer, removeSession: noAnswer, upsertWorkspace: noAnswer }}
      >
        <PaneActionsProvider value={PANE_ACTIONS}>
          <SidebarActionsProvider value={SIDEBAR_ACTIONS}>{children}</SidebarActionsProvider>
        </PaneActionsProvider>
      </SessionSyncProvider>
    </AppProvider>
  );
}

/** Harness brand marks: one registry, rendered at three sizes on both surfaces. */
export function HarnessMarksSection() {
  return (
    <GallerySection
      id="foundations-harness-marks"
      title="Harness Brand Marks"
      description="One registry of real brand SVGs and resolved labels, shared by session rows, inspector, model chips and this gallery."
    >
      <div className="grid gap-3 sm:grid-cols-2">
        {['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'agent'].map((id) => (
          <Card key={id} className="min-w-0 overflow-hidden">
            <CardContent className="flex min-w-0 flex-col gap-2 p-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <HarnessGlyph adapterId={id} size={22} />
                {[13, 16, 22].map((size) => (
                  <HarnessBadge
                    key={size}
                    adapterId={id}
                    size={size === 22 ? 'md' : 'sm'}
                    showId={size === 22}
                  />
                ))}
              </div>
              <Badge variant="outline" className="self-start sm:self-auto">
                {id}
              </Badge>
            </CardContent>
          </Card>
        ))}
      </div>
    </GallerySection>
  );
}

export function ComposerSection() {
  const [busy, setBusy] = useState(false);
  const [pastPromptsOpen, setPastPromptsOpen] = useState(false);
  const slashProvider = createSlashCommandProvider(GALLERY_SESSION.commands ?? []);

  return (
    <GallerySection
      id="workspace-composer"
      title="Composer & Context Meter"
      description="The production unified composer: references, slash/autocomplete, model/mode chips, context meter, and Send / Queue / Steer / Stop."
    >
      <GalleryViewportFrame>
        <div className="space-y-3">
          <Button type="button" variant="outline" size="sm" onClick={() => setBusy((value) => !value)}>
            {busy ? 'Switch to idle composer' : 'Switch to busy composer'}
          </Button>
          <Composer
            client={client}
            messages={GALLERY_MESSAGES}
            session={GALLERY_SESSION}
            sessionId={GALLERY_SESSION_ID}
            busy={busy}
            adapter={GALLERY_ADAPTER_INFO}
            topTray={<Badge variant="info-subtle">Quick prompt: /review</Badge>}
          />
          <ComposerReferencesBar references={REFERENCES} onRemove={noAnswer} />
          <div className="flex flex-wrap items-center gap-3">
            <ContextMeter
              messages={GALLERY_MESSAGES}
              busy={false}
              usage={{ contextTokens: 2_200, contextWindow: 10_000 }}
            />
            <ContextMeter
              messages={GALLERY_MESSAGES}
              busy={false}
              usage={{ contextTokens: 8_400, contextWindow: 10_000 }}
            />
            <ContextMeter
              messages={GALLERY_MESSAGES}
              busy={false}
              usage={{ contextTokens: 9_700, contextWindow: 10_000 }}
              hasIssue
            />
            <Button type="button" variant="ghost" size="sm" onClick={() => setPastPromptsOpen(true)}>
              Past prompts
            </Button>
          </div>
          <AutocompletePopover
            provider={slashProvider}
            items={GALLERY_SESSION.commands ?? []}
            activeIndex={0}
            loading={false}
            onHoverIndex={noAnswer}
            onSelect={noAnswer}
          />
          <PastPromptsDialog
            open={pastPromptsOpen}
            onOpenChange={setPastPromptsOpen}
            client={client}
            session={GALLERY_SESSION}
            onSelectPrompt={noAnswer}
          />
        </div>
      </GalleryViewportFrame>
    </GallerySection>
  );
}

export function OnboardingSection() {
  const [assistantOpen, setAssistantOpen] = useState(false);
  const [modeOpen, setModeOpen] = useState(false);

  return (
    <GallerySection
      id="workspace-onboarding"
      title="Onboarding & New Session"
      description="Folder/workspace targets, assistant/model picker, mode pill, inline resume starters and the real create-session flow."
    >
      <GalleryViewportFrame>
        <div className="space-y-3">
          <TargetSelectors
            idPrefix="gallery-target-selectors"
            branch="main"
            workspace={{
              list: [...GALLERY_WORKSPACES],
              selectedId: GALLERY_WORKSPACE_ID,
              selected: GALLERY_WORKSPACE,
              creating: false,
              newName: '',
              error: null,
              popoverOpen: false,
              onPopoverOpenChange: noAnswer,
              onChoose: noAnswer,
              onToggleCreate: noAnswer,
              onNewNameChange: noAnswer,
              onBlur: noAnswer,
              onCreateWorktree: noAnswer,
            }}
            folder={{
              choices: [GALLERY_CWD, '/workspace/dirijen/docs'],
              cwd: GALLERY_CWD,
              serverCwd: '/workspace',
              error: null,
              popoverOpen: false,
              browserOpen: false,
              loadDirs: async () => ({
                path: GALLERY_CWD,
                parent: '/workspace',
                home: '/home/user',
                entries: GALLERY_WORKSPACES.map((workspace) => ({
                  name: workspace.name,
                  path: `/workspace/${workspace.id}`,
                  isGitRepo: true,
                  isWorktree: false,
                })),
              }),
              createDir: async () => ({
                path: GALLERY_CWD,
                parent: '/workspace',
                home: '/home/user',
                entries: [],
              }),
              onPopoverOpenChange: noAnswer,
              onBrowserOpenChange: noAnswer,
              onCwdChange: noAnswer,
              onBlur: noAnswer,
            }}
          />
          <OnboardingState
            adapters={[...GALLERY_ADAPTERS]}
            sessions={[...GALLERY_SESSIONS]}
            workspaces={[...GALLERY_WORKSPACES]}
            serverCwd="/workspace"
            recentFolders={[GALLERY_CWD]}
            refreshing={false}
            onRefresh={noAnswer}
          />
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => setAssistantOpen(true)}>
              Assistant & model
            </Button>
            <Button type="button" variant="outline" size="sm" onClick={() => setModeOpen(true)}>
              Permission mode
            </Button>
          </div>
          <AssistantModelPopover
            idPrefix="gallery-assistant-model"
            open={assistantOpen}
            onOpenChange={setAssistantOpen}
            adapters={[...GALLERY_ADAPTERS]}
            adapterId="alpha"
            onAdapterChange={noAnswer}
            waitingForModels={false}
            usesFreeModel={false}
            model="alpha-model-1"
            freeModel="alpha-model-3"
            modelQuery=""
            modelChoices={[]}
            onModelChange={noAnswer}
            onFreeModelChange={noAnswer}
            onModelQueryChange={noAnswer}
          />
          <ModePill
            idPrefix="gallery-mode-pill"
            open={modeOpen}
            onOpenChange={setModeOpen}
            usesFreeMode={false}
            mode="ask"
            freeMode="default"
            modes={GALLERY_ADAPTER_INFO.permissions.modes}
            onModeChange={noAnswer}
            onFreeModeChange={noAnswer}
          />
          <NoAssistantsEmptyState refreshing={false} onRefresh={noAnswer} />
        </div>
      </GalleryViewportFrame>
    </GallerySection>
  );
}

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
                <span className="text-ui-2xs text-muted-foreground">{template}</span>
              </div>
            ))}
          </div>
        </div>
      </GalleryViewportFrame>
    </GallerySection>
  );
}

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

export function InspectorSectionPreview() {
  const [path, setPath] = useState('');
  const [hidden, setHidden] = useState(false);
  const [query, setQuery] = useState('');
  const [pluginSettings, setPluginSettings] = useState<Record<string, unknown>>({ density: 'compact' });
  const [harnessSettings, setHarnessSettings] = useState<Record<string, unknown>>(
    GALLERY_MANAGED_ADAPTER.settings,
  );
  const [touched, setTouched] = useState<Record<string, boolean>>({});

  return (
    <GallerySection
      id="workspace-inspector"
      title="Inspector, Files, Git, Plugins & Harnesses"
      description="The exact detail-panel tab strip, overview facts, interactive file browser, git file list/diff, plugin card, and managed harness card."
    >
      <GalleryViewportFrame>
        <div className="space-y-3">
          <DetailPanel
            session={GALLERY_SESSION}
            workspace={GALLERY_WORKSPACE}
            messages={[...GALLERY_MESSAGES]}
            pending={[...GALLERY_ATTENTION_REQUESTS]}
            tab="overview"
            onSelectTab={noAnswer}
          />
          <div className="rounded-lg border border-border bg-card/40">
            <OverviewPanel session={undefined} workspace={undefined} waiting={[]} />
          </div>
          <FileBrowser
            sessionId={GALLERY_SESSION_ID}
            root={GALLERY_CWD}
            path={path}
            onPathChange={setPath}
            hidden={hidden}
            onHiddenChange={setHidden}
            query={query}
            onQueryChange={setQuery}
            onOpenFile={(_file: FileRef) => {}}
          />
          <GitFileList
            mode="uncommitted"
            activeCommit={undefined}
            commitCount={1}
            snapshot={{
              files: GIT_FILES,
              patches: GIT_PATCH_TEXT,
              fragments: [],
              loading: false,
              message: null,
            }}
            summary={{ files: 1, additions: 4, deletions: 2 }}
            fileFilter=""
            onFileFilterChange={noAnswer}
            filteredFiles={GIT_FILES}
            groupedFiles={groupGitPanelFiles(GIT_FILES)}
            selectedPath={GIT_FILE.path}
            onOpenCommitChooser={noAnswer}
            onSelectFile={noAnswer}
            onMentionFile={noAnswer}
            onRefresh={noAnswer}
            onSwitchToCommits={noAnswer}
          />
          <GitDiffView
            file={GIT_FILE}
            patch={GIT_PARSED_PATCH}
            fragment={undefined}
            patchLoading={false}
            scope={{ sessionId: GALLERY_SESSION_ID, mode: 'uncommitted' }}
            cwd={GALLERY_CWD}
            commitShortSha={null}
            showBack={false}
            hasNext={false}
            hasPrev={false}
            onBack={noAnswer}
            onNext={noAnswer}
            onPrev={noAnswer}
          />
          <ListFrame className="px-4 py-1">
            <PluginCard
              plugin={pluginSnapshot}
              index={0}
              totalCount={1}
              currentSettings={pluginSettings}
              touchedSettings={touched}
              attempted={false}
              saving={false}
              saved={false}
              onMove={async () => {}}
              onUninstall={async () => {}}
              onToggle={async () => {}}
              onSaveSettings={async () => {}}
              onSettingChange={(_id, key, value) => setPluginSettings((prev) => ({ ...prev, [key]: value }))}
              onSettingTouch={(_id, key) => setTouched((prev) => ({ ...prev, [key]: true }))}
            />
            <HarnessCard
              harness={GALLERY_MANAGED_ADAPTER}
              currentSettings={harnessSettings}
              touchedSettings={touched}
              attempted={false}
              busy={false}
              saving={false}
              saved={false}
              onToggle={async () => {}}
              onReload={async () => {}}
              onProbe={async () => {}}
              onUninstall={async () => {}}
              onSaveSettings={async () => {}}
              onSettingChange={(_id, key, value) => setHarnessSettings((prev) => ({ ...prev, [key]: value }))}
              onSettingTouch={(_id, key) => setTouched((prev) => ({ ...prev, [key]: true }))}
            />
          </ListFrame>
        </div>
      </GalleryViewportFrame>
    </GallerySection>
  );
}

export function AttentionSection() {
  return (
    <GallerySection
      id="composed-attention-workspace"
      title="All Eight Attention Cards"
      description="Every built-in attention kind, plus the raw-JSON form fallback and acceptance feedback banner."
    >
      <div className="grid gap-3 lg:grid-cols-2">
        <PermissionCard request={requestOf('permission')} gates={gates} answer={noAnswer} busy={false} />
        <QuestionCard request={requestOf('question')} gates={gates} answer={noAnswer} busy={false} />
        <PlanCard request={requestOf('plan')} gates={gates} answer={noAnswer} busy={false} />
        <FormCard request={requestOf('form')} gates={gates} answer={noAnswer} busy={false} />
        <FormCard
          request={
            ATTENTION_REQUESTS.find((request) => request.id === 'att_gallery_form_raw') as AttentionRequest
          }
          gates={gates}
          answer={noAnswer}
          busy={false}
        />
        <AuthCard request={requestOf('auth')} gates={gates} answer={noAnswer} busy={false} />
        <TrustCard request={requestOf('trust')} gates={gates} answer={noAnswer} busy={false} />
        <LimitCard request={requestOf('limit')} gates={gates} answer={noAnswer} busy={false} />
        <GenericCard
          request={
            ATTENTION_REQUESTS.find((request) => request.id === 'att_gallery_generic') as AttentionRequest
          }
          gates={gates}
          answer={noAnswer}
          busy={false}
        />
        <div className="space-y-3">
          <FeedbackBanner feedback={describeAcceptance('accepted')} />
          <FeedbackBanner feedback={describeAcceptance('stale_generation')} />
        </div>
      </div>
    </GallerySection>
  );
}

export function CoordinationSection() {
  const [references, setReferences] = useState<PromptReference[]>([
    {
      id: 'ref-coord-1',
      kind: 'agent-profile',
      name: 'architect',
      detail: 'beta:beta-frontier · Deep architectural review',
      token: '@spawn:architect',
      path: 'agent-profile:architect',
      serialized: '@spawn:architect',
      profileId: 'architect',
      adapterId: 'beta',
      model: 'beta-frontier',
      costTier: 'frontier',
    },
  ]);

  const galleryRun: CoordinationRunHook = {
    sessionId: GALLERY_SESSION_ID,
    rootId: 'part_coord',
    run: null,
    selfParticipant: GALLERY_COORDINATION_PARTICIPANTS[0] ?? null,
    participants: GALLERY_COORDINATION_PARTICIPANTS,
    messages: GALLERY_COORDINATION_MESSAGES,
    stateEntries: [],
    events: GALLERY_COORDINATION_EVENTS,
    headSeq: 2,
    truncated: false,
    pendingAnswerCount: 1,
    loading: false,
    refreshing: false,
    hasLoaded: true,
    error: null,
    store: null,
    refresh: async () => {},
    replyMessage: async () => {},
    sendInstruction: async () => {},
    cancelParticipant: async () => {},
    integrateParticipant: async () => ({ status: 'integrated' }),
    closeRun: async () => {},
    putStateEntry: async () => {},
    deleteStateEntry: async () => true,
    sendChannelMessage: async () => {},
    fetchParticipantDiff: async () => null,
    loadOlder: async () => 0,
  };

  const galleryNow =
    Math.max(
      ...GALLERY_COORDINATION_PARTICIPANTS.map((participant) => participant.updatedAt),
      ...GALLERY_COORDINATION_EVENTS.map((event) => event.ts),
      ...GALLERY_COORDINATION_MESSAGES.map((message) => message.createdAt),
      GALLERY_COORDINATION_PARTICIPANTS[0]?.createdAt ?? 0,
    ) + 2_400;
  const crewModel = buildCrewModel({
    participants: GALLERY_COORDINATION_PARTICIPANTS,
    messages: GALLERY_COORDINATION_MESSAGES,
    events: GALLERY_COORDINATION_EVENTS,
    selfParticipant: GALLERY_COORDINATION_PARTICIPANTS[0] ?? null,
    now: galleryNow,
  });
  const crewStory = buildCrewStory({
    participants: GALLERY_COORDINATION_PARTICIPANTS,
    messages: GALLERY_COORDINATION_MESSAGES,
    events: GALLERY_COORDINATION_EVENTS,
    selfParticipant: GALLERY_COORDINATION_PARTICIPANTS[0] ?? null,
    now: galleryNow,
  });
  const crewInteractions = {
    onSelect: noAnswer,
    onOpenDetails: noAnswer,
    onOpenChat: noAnswer,
    onReply: async () => {},
    onResponded: noAnswer,
  };
  const crewTargets = crewModel.views.map((view) => ({
    id: view.id,
    avatarId: view.avatarId,
    label: view.name,
    roleLabel: view.roleLabel,
  }));
  const crewVisible = crewModel.views.slice(0, 3);
  const crewOverflow = crewModel.views.slice(3);
  const needsView = crewModel.views.find((view) => view.state === 'needs-you') ?? crewModel.views[0];

  return (
    <GallerySection
      id="composed-coordination"
      title="Multi-Agent Coordination"
      description="Header pill, composer delegation bar with frontier approval, transcript chips, responsive Agents inspector, and the agent strip lifecycle surfaces."
    >
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-3">
          <ThreadHeaderCoordinationPillView
            session={GALLERY_SESSION}
            count={2}
            running={1}
            blocked={1}
            pending={1}
            onOpenPanel={() => {}}
          />
          <CoordinationTargetChips
            sessionId={GALLERY_SESSION_ID}
            targets={GALLERY_COORDINATION_CATALOG.slice(0, 2).map((entry) => ({
              referenceId: `ref-${entry.id}`,
              kind: 'agent-profile',
              label: entry.title,
              name: entry.title,
              profileId: entry.id,
              adapterId: entry.adapterId,
              model: entry.model,
              costTier: entry.costTier,
            }))}
          />
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {['architect', 'reviewer', 'builder', 'helper', 'greeter'].map((agentId) => (
            <div
              key={agentId}
              className="flex items-center gap-1.5 rounded-lg border border-border bg-card/60 px-2 py-1"
            >
              <AgentAvatar id={agentId} size={18} animation="idle" />
              <AgentAvatarCustomizer id={agentId} title={agentId} size={20} />
              <span className="font-mono text-ui-xs text-muted-foreground">{agentId}</span>
            </div>
          ))}
        </div>

        <div className="overflow-hidden rounded-xl border border-border">
          <DelegationBar
            references={references}
            issues={[
              {
                referenceId: 'ref-coord-1',
                code: 'FRONTIER_NOT_AUTHORIZED',
                severity: 'warning',
                message: 'Profile “architect” uses frontier cost tier.',
                fix: 'ack-frontier',
              },
            ]}
            onUpdateReference={(id, updater) =>
              setReferences((prev) => prev.map((ref) => (ref.id === id ? updater(ref) : ref)))
            }
            onRemoveReference={(id) => setReferences((prev) => prev.filter((ref) => ref.id !== id))}
          />
        </div>

        <GalleryViewportFrame>
          <div className="flex h-104 flex-col overflow-hidden bg-sidebar">
            <RunView run={galleryRun} sessionId={GALLERY_SESSION_ID} onOpenInbox={() => {}} />
          </div>
        </GalleryViewportFrame>

        <div className="space-y-3 rounded-xl border border-border bg-background p-3">
          <div className="text-ui-xs font-semibold text-foreground">Agents · Dock</div>
          <CrewDock
            model={crewModel}
            visible={crewVisible}
            overflow={crewOverflow}
            compact={false}
            prefs={DEFAULT_CREW_PREFERENCES}
            motion="lively"
            now={galleryNow}
            connected
            thanksId={null}
            selectedId={null}
            interactions={crewInteractions}
            onExpand={noAnswer}
            mascotTargets={crewTargets}
          />
          <div className="pt-2 text-ui-xs font-semibold text-foreground">Agents · Stage</div>
          <CrewWorld
            model={crewModel}
            visible={crewVisible}
            overflow={crewOverflow}
            prefs={{ ...DEFAULT_CREW_PREFERENCES, world: 'orbit' }}
            motion="lively"
            now={galleryNow}
            connected
            thanksId={null}
            selectedId={null}
            interactions={crewInteractions}
            onMinimize={noAnswer}
            mascotTargets={crewTargets}
          />
          {crewStory !== null ? (
            <CrewStoryStripView
              model={crewStory}
              mode="rich"
              messageId="gallery_story"
              onOpenDetails={noAnswer}
              onOpenChat={noAnswer}
            />
          ) : null}
          {needsView !== undefined ? (
            <div className="max-w-sm">
              <CrewGlanceCard
                view={needsView}
                motion="lively"
                onReply={async () => {}}
                onResponded={noAnswer}
                onOpenChat={noAnswer}
                onOpenDetails={noAnswer}
              />
            </div>
          ) : null}
        </div>
      </div>
    </GallerySection>
  );
}
