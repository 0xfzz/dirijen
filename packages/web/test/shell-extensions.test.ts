import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Pane, Session, Workspace } from '@dirijen/web-sdk';
import { type ClientRuntime, createClientRuntime } from '@dirijen/web-sdk/client';
import { ClientRuntimeProvider } from '@dirijen/web-sdk/client/plugins/react';
import { type ComponentType, createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { builtinSidebarViewRenderers } from '../src/client/sidebar/builtin-view-renderers.tsx';
import { createBuiltinSidebarViewContributions, SIDEBAR_TABS } from '../src/client/sidebar/builtin-views.ts';
import { SidebarActionsProvider } from '../src/client/sidebar/sidebar-context.tsx';
import { SidebarViewBody } from '../src/client/sidebar/sidebar-view-body.tsx';
import {
  type SessionsSidebarProps,
  useSessionsSidebarModel,
} from '../src/client/sidebar/use-sessions-sidebar.ts';

function makeSession(id: string, workspaceId: string): Session {
  return {
    id,
    workspaceId,
    adapterId: 'demo',
    parentSessionId: null,
    cwd: '/workspace/app',
    state: 'idle',
    seen: true,
    title: id,
    nativeId: null,
    forkFrom: null,
    commands: [],
    availableModes: [],
    availableEfforts: [],
    createdAt: 1,
    updatedAt: 1,
    lastSeq: 0,
    pendingAttention: [],
    generation: 0,
    preAuthorized: false,
    onNoAnswer: 'defer',
    preAuthorize: null,
  };
}

function makeWorkspace(id: string): Workspace {
  return { id, name: id, createdAt: 1 };
}

function makePane(id: string, sessionIds: string[]): Pane {
  return { id, name: id, sessionIds, createdAt: 1 };
}

function sidebarProps(overrides: Partial<SessionsSidebarProps> = {}): SessionsSidebarProps {
  const workspaces = [makeWorkspace('w1'), makeWorkspace('w2')];
  const sessions = [makeSession('s1', 'w1'), makeSession('s2', 'w1'), makeSession('s3', 'w2')];
  return {
    sessions,
    archivedSessions: [],
    workspaces,
    panes: [makePane('p1', ['s1', 's2'])],
    pending: [],
    selectedId: null,
    openPaneIds: new Set<string>(),
    activePaneId: null,
    loading: false,
    error: null,
    actions: {
      onSelect: () => {},
      onRefresh: () => {},
    },
    ...overrides,
  };
}

function SidebarBodyInner({ props }: { readonly props: SessionsSidebarProps }) {
  const model = useSessionsSidebarModel(props);
  return createElement(
    SidebarActionsProvider,
    { value: model.sidebarScopeValue },
    createElement(SidebarViewBody, { model }),
  );
}

function SidebarBodyHarness({
  runtime,
  props,
}: {
  readonly runtime: ClientRuntime;
  readonly props: SessionsSidebarProps;
}) {
  return createElement(
    ClientRuntimeProvider,
    { runtime },
    createElement(SidebarBodyInner as ComponentType<{ readonly props: SessionsSidebarProps }>, { props }),
  );
}

function renderSidebarBody(runtime: ClientRuntime, props: SessionsSidebarProps): string {
  return renderToStaticMarkup(
    createElement(
      SidebarBodyHarness as ComponentType<{
        readonly runtime: ClientRuntime;
        readonly props: SessionsSidebarProps;
      }>,
      { runtime, props },
    ),
  );
}

function contributeBuiltinViews(runtime: ClientRuntime): void {
  const point = runtime.extensions.points.sidebarView;
  for (const contribution of createBuiltinSidebarViewContributions(builtinSidebarViewRenderers)) {
    point.contribute(contribution);
  }
}

test('plugin-contributed sidebar views render through the uniform shell and receive counts', () => {
  const runtime = createClientRuntime();
  contributeBuiltinViews(runtime);
  const pluginPoint = runtime.extensions.points.sidebarView;
  pluginPoint.contribute({
    id: 'custom',
    pluginId: 'demo',
    layer: 'user',
    priority: 50,
    order: 5,
    spec: {
      id: 'custom',
      dataUi: 'sidebar-view-custom',
      label: (counts) => `Custom (${counts.workspaces}/${counts.panes}/${counts.sessions})`,
      render: (ctx) =>
        createElement(
          'div',
          { 'data-ui': 'custom-view-body' },
          `filter=${ctx.filter};loading=${String(ctx.loading)};error=${ctx.error ?? 'none'}`,
        ),
    },
  });

  assert.deepEqual(
    pluginPoint.resolved().map((entry) => entry.id),
    ['custom', 'workspaces', 'panes'],
  );

  const html = renderSidebarBody(runtime, sidebarProps({ loading: true, error: 'offline' }));
  assert.ok(html.includes('Custom (2/1/3)'), 'plugin view label receives workspace/pane/session counts');
  assert.ok(html.includes('data-ui="sidebar-view-custom"'), 'plugin view tab metadata is rendered');
  assert.ok(
    html.includes('data-ui="custom-view-body"') && html.includes('filter=;loading=true;error=offline'),
    'plugin view render receives the shared filter/loading/error lifecycle context',
  );
  assert.ok(html.includes('Workspaces (2)') && html.includes('Panes (1)'));
});

test('built-in sidebar views render their panels from contribution specs', () => {
  const runtime = createClientRuntime();
  contributeBuiltinViews(runtime);

  const html = renderSidebarBody(
    runtime,
    sidebarProps({
      sessions: [],
      panes: [],
      archivedSessions: [makeSession('s_archived', 'w1')],
    }),
  );
  assert.ok(html.includes('Workspaces (2)'));
  assert.ok(html.includes('Panes (0)'));
  assert.ok(html.includes('aria-label="Conversation history"'));
  assert.ok(html.includes('No conversations yet'));
  assert.ok(html.includes('aria-label="Conversation status filter"'));
  assert.ok(html.includes('Active (0)') && html.includes('Archived (1)'));
});

test('built-in sidebar views can be replaced by id and plugins can reorder around them', () => {
  const runtime = createClientRuntime();
  contributeBuiltinViews(runtime);
  const point = runtime.extensions.points.sidebarView;

  point.contribute({
    id: 'workspaces',
    pluginId: 'demo',
    layer: 'user',
    priority: 100,
    order: 10,
    spec: {
      id: 'workspaces',
      dataUi: 'sidebar-view-plugin-workspaces',
      label: () => 'Plugin workspaces',
      render: () => createElement('div', { 'data-ui': 'plugin-workspaces-body' }, 'plugin workspace body'),
    },
  });
  point.contribute({
    id: 'early',
    pluginId: 'demo',
    layer: 'user',
    priority: 0,
    order: 1,
    spec: {
      id: 'early',
      dataUi: 'sidebar-view-early',
      label: () => 'Early',
      render: () => createElement('div', { 'data-ui': 'early-view-body' }, 'early body'),
    },
  });
  point.contribute({
    id: 'late',
    pluginId: 'demo',
    layer: 'user',
    priority: 0,
    order: 99,
    spec: {
      id: 'late',
      dataUi: 'sidebar-view-late',
      label: () => 'Late',
      render: () => createElement('div', { 'data-ui': 'late-view-body' }, 'late body'),
    },
  });

  assert.deepEqual(
    point.resolved().map((entry) => entry.id),
    ['early', 'workspaces', 'panes', 'late'],
  );
  assert.equal(point.find('workspaces')?.pluginId, 'demo');
  assert.equal(point.find('workspaces')?.spec.dataUi, 'sidebar-view-plugin-workspaces');

  const pluginOnlyRuntime = createClientRuntime();
  contributeBuiltinViews(pluginOnlyRuntime);
  pluginOnlyRuntime.extensions.points.sidebarView.contribute({
    id: 'workspaces',
    pluginId: 'demo',
    layer: 'user',
    priority: 100,
    order: 10,
    spec: {
      id: 'workspaces',
      dataUi: 'sidebar-view-plugin-workspaces',
      label: () => 'Plugin workspaces',
      render: () => createElement('div', { 'data-ui': 'plugin-workspaces-body' }, 'plugin workspace body'),
    },
  });
  const html = renderSidebarBody(pluginOnlyRuntime, sidebarProps());
  assert.ok(html.includes('Plugin workspaces'));
  assert.ok(html.includes('data-ui="plugin-workspaces-body"'));
  assert.ok(!html.includes('aria-label="Conversation history"'));
  // The built-in workspaces toolbar must not leak onto a replacing plugin view.
  assert.ok(!html.includes('aria-label="Conversation status filter"'));
});

test('SIDEBAR_TABS keeps the public built-in tab metadata', () => {
  assert.deepEqual(
    SIDEBAR_TABS.map((tab) => tab.id),
    ['workspaces', 'panes'],
  );
  assert.equal(SIDEBAR_TABS[0]?.label({ workspaces: 3, panes: 1 }), 'Workspaces (3)');
  assert.equal(SIDEBAR_TABS[1]?.label({ workspaces: 3, panes: 2 }), 'Panes (2)');
});
