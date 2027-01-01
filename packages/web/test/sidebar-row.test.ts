/**
 * Session row view-model, compact/full menu parity, workspace tone styling,
 * row focus registry, and sidebar DOM-contract checks.
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import type { Pane, Session, Workspace } from '@dirijen/web-sdk';
import { createClientRuntime } from '@dirijen/web-sdk/client';
import { ClientRuntimeProvider } from '@dirijen/web-sdk/client/plugins/react';
import { Window } from 'happy-dom';
import { act, createElement as h } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { buildSessionRowMenuModel } from '../src/client/sidebar/session-row-menu-model.ts';
import {
  buildSessionRowViewModel,
  delegationRowLabels,
  sessionDragPayload,
} from '../src/client/sidebar/session-row-model.ts';
import { SidebarActionsProvider } from '../src/client/sidebar/sidebar-context.tsx';
import {
  SidebarRowFocusProvider,
  useRegisterSidebarRow,
  useSidebarRowFocus,
} from '../src/client/sidebar/sidebar-row-focus.tsx';
import { WorkspaceGroupSection } from '../src/client/sidebar/workspace-group.tsx';
import { groupSessionsByWorkspace } from '../src/client/sidebar/workspace-grouping.ts';
import { workspaceToneByIndex } from '../src/client/sidebar/workspace-tone.ts';

function makeSession(id: string, workspaceId: string, overrides: Partial<Session> = {}): Session {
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
    ...overrides,
  };
}

function makeWorkspace(id: string, name = id): Workspace {
  return { id, name, createdAt: 1 };
}

function makePane(id: string, sessionIds: string[]): Pane {
  return { id, name: id, sessionIds, createdAt: 1 };
}

type WindowKey =
  | 'window'
  | 'document'
  | 'navigator'
  | 'localStorage'
  | 'HTMLElement'
  | 'Element'
  | 'Node'
  | 'Event'
  | 'MouseEvent'
  | 'PointerEvent'
  | 'KeyboardEvent'
  | 'ResizeObserver'
  | 'MutationObserver'
  | 'getComputedStyle'
  | 'CSS'
  | 'requestAnimationFrame'
  | 'cancelAnimationFrame'
  | 'IS_REACT_ACT_ENVIRONMENT';

const GLOBAL_KEYS: readonly WindowKey[] = [
  'window',
  'document',
  'navigator',
  'localStorage',
  'HTMLElement',
  'Element',
  'Node',
  'Event',
  'MouseEvent',
  'PointerEvent',
  'KeyboardEvent',
  'ResizeObserver',
  'MutationObserver',
  'getComputedStyle',
  'CSS',
  'requestAnimationFrame',
  'cancelAnimationFrame',
  'IS_REACT_ACT_ENVIRONMENT',
];

async function withDom(fn: (win: Window) => Promise<void> | void): Promise<void> {
  const prev: Record<string, PropertyDescriptor | undefined> = {};
  for (const key of GLOBAL_KEYS) prev[key] = Object.getOwnPropertyDescriptor(globalThis, key);
  const win = new Window({ url: 'http://example.com/', width: 1280, height: 800 });
  const proto = win.HTMLElement.prototype as unknown as {
    hasPointerCapture?: () => boolean;
    setPointerCapture?: () => void;
    releasePointerCapture?: () => void;
  };
  proto.hasPointerCapture ??= () => false;
  proto.setPointerCapture ??= () => {};
  proto.releasePointerCapture ??= () => {};
  Object.assign(globalThis, {
    window: win,
    document: win.document,
    navigator: win.navigator,
    localStorage: win.localStorage,
    HTMLElement: win.HTMLElement,
    Element: win.Element,
    Node: win.Node,
    Event: win.Event,
    MouseEvent: win.MouseEvent,
    PointerEvent: win.PointerEvent ?? win.MouseEvent,
    KeyboardEvent: win.KeyboardEvent,
    ResizeObserver: win.ResizeObserver,
    MutationObserver: win.MutationObserver,
    getComputedStyle: win.getComputedStyle.bind(win),
    CSS: win.CSS,
    requestAnimationFrame: win.requestAnimationFrame.bind(win),
    cancelAnimationFrame: win.cancelAnimationFrame.bind(win),
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  try {
    await fn(win);
  } finally {
    await win.close();
    for (const key of GLOBAL_KEYS) {
      const desc = prev[key];
      if (desc === undefined) delete (globalThis as Record<string, unknown>)[key];
      else Object.defineProperty(globalThis, key, desc);
    }
  }
}

test('session row view-model derives title, time, subtitle, menu capabilities, and drag payload', () => {
  const session = makeSession('s1', 'w1', {
    title: '  Fix login  ',
    cwd: '/workspace/app/sub',
    state: 'working',
    updatedAt: 2_000,
  });
  const workspace = makeWorkspace('w1', 'Main');
  const other = makeWorkspace('w2', 'Other');
  const model = buildSessionRowViewModel({
    session,
    workspace,
    harnessLabel: 'Demo',
    workspaces: [workspace, other],
    canMove: true,
    canAssignToPane: true,
    canCreatePane: false,
    now: 62_000,
  });
  assert.equal(model.title, 'Fix login');
  assert.equal(model.time, '1m');
  assert.equal(model.subLabel, 'sub');
  assert.equal(model.stateWord, 'working');
  assert.match(model.tooltipSummary, /Fix login · Demo · working · \/workspace\/app\/sub/);
  assert.deepEqual(
    model.otherWorkspaces.map((item) => item.id),
    ['w2'],
  );
  assert.equal(model.canDrag, true);
  assert.equal(model.canGroupToPane, true);

  assert.deepEqual(sessionDragPayload(session, workspace), {
    sessionId: 's1',
    sourceWorkspaceId: 'w1',
    adapterId: 'demo',
    cwd: session.cwd,
    title: 'Fix login',
  });
});

test('WorkspaceGroupSection consumes its workspace tone tokens', () => {
  const workspace = makeWorkspace('w1', 'Main');
  const group = groupSessionsByWorkspace([makeSession('s1', 'w1')], [workspace], '', true)[0];
  assert.ok(group !== undefined);
  const tone = workspaceToneByIndex(2);
  const runtime = createClientRuntime();
  const html = renderToStaticMarkup(
    h(
      ClientRuntimeProvider,
      { runtime },
      h(
        SidebarActionsProvider,
        {
          value: {
            onSelect: () => {},
            onRefresh: () => {},
            workspaces: [workspace],
            panes: [],
            draggingSession: null,
            onSessionDragStart: () => {},
            onSessionDragEnd: () => {},
          },
        },
        h(WorkspaceGroupSection, {
          group,
          tone,
          view: 'active',
          selectedId: null,
          attentionBySession: new Map(),
        }),
      ),
    ),
  );
  assert.match(html, /data-tone="2"/);
  assert.match(html, /--workspace-tone-accent:\s*var\(--ws-2-accent\)/);
  assert.match(html, /--workspace-tone-bg:\s*var\(--ws-2-bg\)/);
  assert.match(html, /--workspace-tone-border:\s*var\(--ws-2-border\)/);
  assert.match(html, /--workspace-tone-active:\s*var\(--ws-2-active\)/);
});

function RegisteredRowButton({ id, label }: { readonly id: string; readonly label: string }) {
  const register = useRegisterSidebarRow();
  return h('button', { type: 'button', ref: register, id }, label);
}

function RowFocusHarness({
  exposes,
}: {
  readonly exposes: { focus?: ReturnType<typeof useSidebarRowFocus> };
}) {
  const focus = useSidebarRowFocus();
  exposes.focus = focus;
  return h(
    'div',
    null,
    h(RegisteredRowButton, { id: 'row-1', label: 'one' }),
    h(RegisteredRowButton, { id: 'row-2', label: 'two' }),
  );
}

test('sidebar row focus registry focuses rows by ref registry order without document scraping', async () => {
  await withDom(async (win) => {
    const host = win.document.createElement('div');
    win.document.body.appendChild(host as never);
    const root = createRoot(host as unknown as Parameters<typeof createRoot>[0]);
    const exposes: { focus?: ReturnType<typeof useSidebarRowFocus> } = {};
    try {
      await act(async () => {
        root.render(h(SidebarRowFocusProvider, null, h(RowFocusHarness, { exposes })));
      });
      const first = win.document.getElementById('row-1');
      const last = win.document.getElementById('row-2');
      assert.ok(first !== null && last !== null);
      await act(async () => {
        assert.equal(exposes.focus?.focusEdge('first'), true);
      });
      assert.equal((win.document.activeElement as unknown as HTMLElement | null)?.id, first.id);
      await act(async () => {
        assert.equal(exposes.focus?.focusEdge('last'), true);
      });
      assert.equal((win.document.activeElement as unknown as HTMLElement | null)?.id, last.id);
    } finally {
      await act(async () => {
        root.unmount();
      });
      host.remove();
    }
  });
});

test('session row compact and full menu models expose identical move and pane targets', () => {
  const panes = [makePane('p1', ['s1']), makePane('p2', ['s2'])];
  const otherWorkspaces = [makeWorkspace('w2', 'Other'), makeWorkspace('w3', 'Third')];
  const input = {
    sessionId: 's1',
    otherWorkspaces,
    panes,
    canGroupToPane: true,
    canCreatePane: true,
    canAssignToPane: true,
  } as const;
  const compact = buildSessionRowMenuModel({ ...input, compact: true });
  const full = buildSessionRowMenuModel({ ...input, compact: false });
  assert.equal(compact.flatten, true);
  assert.equal(full.flatten, false);
  assert.equal(compact.moveLabel, full.moveLabel);
  assert.equal(compact.groupLabel, full.groupLabel);
  assert.equal(compact.showMove, full.showMove);
  assert.equal(compact.showGroup, full.showGroup);
  assert.equal(compact.showNewPane, full.showNewPane);
  assert.deepEqual(compact.moveTargets, full.moveTargets);
  assert.deepEqual(compact.paneTargets, full.paneTargets);
  assert.deepEqual(
    compact.moveTargets.map((target) => target.name),
    ['Other', 'Third'],
  );
  assert.deepEqual(
    compact.paneTargets.map((target) => [target.id, target.count, target.disabled]),
    [
      ['p1', 1, true],
      ['p2', 1, false],
    ],
  );

  const noCallbacks = buildSessionRowMenuModel({
    compact: true,
    sessionId: 's1',
    otherWorkspaces: [],
    panes: [],
    canGroupToPane: false,
    canCreatePane: false,
    canAssignToPane: false,
  });
  assert.equal(noCallbacks.showMove, false);
  assert.equal(noCallbacks.showGroup, false);
  assert.equal(noCallbacks.showNewPane, false);
  assert.deepEqual(noCallbacks.paneTargets, []);
});

test('sidebar view avoids direct document scraping and hoists the always-true menu flag', async () => {
  const [viewBody, sessionRow, workspaceGroup, menu] = await Promise.all([
    readFile(new URL('../src/client/sidebar/sidebar-view-body.tsx', import.meta.url), 'utf8'),
    readFile(new URL('../src/client/sidebar/session-row.tsx', import.meta.url), 'utf8'),
    readFile(new URL('../src/client/sidebar/workspace-group.tsx', import.meta.url), 'utf8'),
    readFile(new URL('../src/client/sidebar/session-row-menu.tsx', import.meta.url), 'utf8'),
  ]);
  assert.ok(!viewBody.includes('document.querySelector'));
  assert.ok(viewBody.includes('useSidebarRowFocus'));
  assert.ok(!sessionRow.includes('hasMenu'));
  assert.ok(sessionRow.includes('useRegisterSidebarRow'));
  assert.ok(workspaceGroup.includes('workspace-tone-bg'));
  // Compact and desktop branches both delegate to the shared item components.
  assert.equal(menu.match(/<MoveToWorkspaceItems/g)?.length, 2);
  assert.equal(menu.match(/<AddToPaneItems/g)?.length, 2);
});

test('spawned chats hang from their parent by elbows, and the rail stops at the last one', () => {
  const workspace = makeWorkspace('w1', 'Main');
  const sessions = [
    makeSession('parent', 'w1', { updatedAt: 3 }),
    makeSession('first', 'w1', { parentSessionId: 'parent', updatedAt: 2 }),
    makeSession('last', 'w1', { parentSessionId: 'parent', updatedAt: 1 }),
  ];
  const group = groupSessionsByWorkspace(sessions, [workspace], '', true)[0];
  assert.ok(group !== undefined);
  const html = renderToStaticMarkup(
    h(
      ClientRuntimeProvider,
      { runtime: createClientRuntime() },
      h(
        SidebarActionsProvider,
        {
          value: {
            onSelect: () => {},
            onRefresh: () => {},
            workspaces: [workspace],
            panes: [],
            draggingSession: null,
            onSessionDragStart: () => {},
            onSessionDragEnd: () => {},
          },
        },
        h(WorkspaceGroupSection, {
          group,
          view: 'active',
          selectedId: null,
          attentionBySession: new Map(),
          forceExpanded: true,
        }),
      ),
    ),
  );
  assert.equal(html.match(/data-ui="session-tree-elbow"/g)?.length, 2);
  assert.equal(html.match(/data-ui="session-tree-rail"/g)?.length, 1);
  for (const line of html.match(/<span[^>]*data-ui="session-tree-[a-z]+"[^>]*>/g) ?? []) {
    assert.match(line, /aria-hidden="true"/);
  }
});

test('a row names its pending delegations in words', () => {
  assert.deepEqual(delegationRowLabels(1, null), { sent: '1 delegated', from: null });
  assert.deepEqual(delegationRowLabels(0, 'Optimization plan'), {
    sent: null,
    from: 'from Optimization plan',
  });
  assert.deepEqual(delegationRowLabels(0, null), { sent: null, from: null });
});
