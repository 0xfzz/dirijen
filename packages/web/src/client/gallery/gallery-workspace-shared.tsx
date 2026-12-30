/**
 * Individual showcase sections mounted by `gallery-workspace.tsx`.
 *
 * Each section renders production components inside real providers backed by the
 * deterministic mock client in `gallery-fixtures.ts`.
 */
import type { AttentionRequest, GitPanelFileRow, PluginSnapshot, PromptReference } from '@dirijen/web-sdk';
import { SegmentedControl } from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { type ReactNode, useState } from 'react';
import { gatesFor } from '../attention/capabilities.ts';
import { parseGitPatches } from '../git/patch-parser.ts';
import type { AnchorState, PlacedComment } from '../git/review/anchor.ts';
import { AppProvider, SessionSyncProvider } from '../hooks/app-context.tsx';
import { SidebarActionsProvider, type SidebarScopeValue } from '../sidebar/sidebar-context.tsx';
import { PaneActionsProvider, type PaneScopeValue } from '../thread/pane-actions-context.tsx';
import {
  createGalleryEventHub,
  createGalleryMockClient,
  GALLERY_ATTENTION_REQUESTS,
  GALLERY_SESSION_ID,
  GALLERY_WORKSPACES,
} from './gallery-fixtures.ts';

export const client = createGalleryMockClient();
export const events = createGalleryEventHub();
export const gates = gatesFor(undefined);
export const noAnswer = () => {};

export const VIEWPORTS = [
  { value: 'desktop', label: 'Desktop (100%)' },
  { value: 'tablet', label: 'Tablet (720px)' },
  { value: 'mobile', label: 'Mobile (390px)' },
] as const;

export type ViewportMode = (typeof VIEWPORTS)[number]['value'];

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

export const REFERENCES: readonly PromptReference[] = [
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

export const ATTENTION_REQUESTS: readonly AttentionRequest[] = [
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

export function requestOf(kind: AttentionRequest['kind']): AttentionRequest {
  const request = ATTENTION_REQUESTS.find((candidate) => candidate.kind === kind);
  if (request === undefined) throw new Error(`Missing gallery attention fixture: ${kind}`);
  return request;
}

export const PANE_ACTIONS: PaneScopeValue = {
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

export const SIDEBAR_ACTIONS: SidebarScopeValue = {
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

export const pluginSnapshot = {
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

export const GIT_FILE: GitPanelFileRow = {
  path: 'src/index.ts',
  status: 'M',
  additions: 4,
  deletions: 2,
  binary: false,
  untracked: false,
};

export const GIT_FILES: readonly GitPanelFileRow[] = [GIT_FILE];

export const GIT_PATCH_TEXT = `diff --git a/src/index.ts b/src/index.ts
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

export const GIT_PARSED_PATCH = parseGitPatches(GIT_PATCH_TEXT)[0];

export const GIT_REVIEW_COMMENTS: readonly PlacedComment[] = (
  ['anchored', 'moved', 'stale', 'unchecked'] as const
).map((state: AnchorState, index) => ({
  comment: {
    id: `gallery-review-${state}`,
    path: GIT_FILE.path,
    side: 'new',
    startLine: index + 2,
    endLine: index + 2,
    quote: [{ marker: '+', text: 'const retries = 3;' }],
    body: 'Read this from the configuration instead.',
    anchor: { before: [], after: [], digest: '' },
    createdAt: 0,
  },
  location: { state, startLine: index + 2, endLine: index + 2 },
}));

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
