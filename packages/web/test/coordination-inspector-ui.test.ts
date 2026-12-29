/**
 * Inspector UI rendering tests: declarative registries, humanized journal,
 * message cards, roster tree, workspace section, and Agents panel tabs.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { COORD_CORE_EVENTS } from '@dirijen/coordination';
import type { DecoratedAdapterInfo, Session } from '@dirijen/web-sdk';
import type {
  CoordCapsDto,
  CoordinationRunSnapshot,
  CoordMessageDto,
  CoordParticipantDto,
  CoordRunDto,
  CoordWorkspaceDto,
} from '@dirijen/web-sdk/client';
import { recipeRunViewExtensionPoint } from '@dirijen/web-sdk/client';
import { TooltipProvider } from '@dirijen/web-sdk/ui';
import { Window } from 'happy-dom';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { ActivityView } from '../src/client/coordination/activity-view.tsx';
import { coordinationErrorCopy } from '../src/client/coordination/coordination-target-errors.ts';
import { InboxView } from '../src/client/coordination/inbox-view.tsx';
import { derivePhaseLabel, deriveRunLabel } from '../src/client/coordination/lifecycle/model-core.ts';
import { CoordMessageCard } from '../src/client/coordination/message-card.tsx';
import { ParticipantDetail } from '../src/client/coordination/participant-detail.tsx';
import { ParticipantTree } from '../src/client/coordination/participant-tree.tsx';
import {
  COORD_JOURNAL_FORMATTERS,
  coordinationEventFormatterFor,
  messageKindMeta,
  participantStateMeta,
} from '../src/client/coordination/registry.ts';
import { RunView } from '../src/client/coordination/run-view.tsx';

function renderWithProviders(node: React.ReactNode): string {
  return renderToStaticMarkup(React.createElement(TooltipProvider, null, node));
}

import { StateView } from '../src/client/coordination/state-view.tsx';
import type { CoordinationRunHook } from '../src/client/coordination/use-coordination-run.ts';
import {
  CoordinationWakeupNotice,
  parseCoordinationWakeup,
} from '../src/client/coordination/wakeup-notice.tsx';
import { WorkspaceSection } from '../src/client/coordination/workspace-section.tsx';
import { AppProvider } from '../src/client/hooks/app-context.tsx';
import type { EventHub } from '../src/client/hooks/event-hub.ts';
import { AgentsPanel } from '../src/client/panels/agents-panel.tsx';
import { MessageRow } from '../src/client/thread/transcript-message-row.tsx';

const ROOT = 'p_root';
const WORKSPACE: CoordWorkspaceDto = {
  id: 'ws_1',
  participantId: 'p_child',
  rootCwd: '/workspace/repo',
  worktreePath: '/workspace/repo/.ansambel/worktrees/p_root/backend',
  branch: 'dirijen/coord/p_root/backend',
  baseCommit: 'abcdef1234567890',
  createdAt: 1,
  integratedAt: null,
};

function participant(overrides: Partial<CoordParticipantDto> = {}): CoordParticipantDto {
  return {
    id: ROOT,
    address: 'agent:p_root',
    rootId: ROOT,
    parentId: null,
    depth: 0,
    role: 'coordinator',
    sessionId: 'ses_origin',
    adapterId: null,
    model: null,
    state: 'running',
    turnCount: 0,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

function child(overrides: Partial<CoordParticipantDto> = {}): CoordParticipantDto {
  return participant({
    id: 'p_child',
    address: 'agent:p_child',
    parentId: ROOT,
    depth: 1,
    role: 'implementer',
    name: 'backend',
    sessionId: 'ses_child',
    adapterId: 'adapter-a',
    model: 'coder-model',
    costTier: 'standard',
    state: 'running',
    turnCount: 2,
    report: { outcome: 'succeeded', summary: 'Implemented the API' },
    reportSource: 'explicit_cli',
    workspace: WORKSPACE,
    ...overrides,
  });
}

function question(overrides: Partial<CoordMessageDto> = {}): CoordMessageDto {
  return {
    id: 'msg_q',
    seq: 8,
    rootId: ROOT,
    from: 'agent:p_child',
    to: 'agent:p_root',
    kind: 'question',
    status: 'pending',
    body: 'Which database should I target?',
    options: ['Postgres', 'SQLite'],
    createdAt: 1_700_000_000_000,
    resolvedAt: null,
    ...overrides,
  };
}

const CAPS: CoordCapsDto = {
  maxDepth: 2,
  maxConcurrent: 4,
  maxParticipants: 24,
  maxTurnsPerParticipant: 12,
  maxMessagesPerRoot: 200,
  turnTimeoutMs: 600_000,
  maxCostTier: 'standard',
  allowUncatalogedModels: false,
  maxTotalTurns: 20,
};

function runHook(overrides: Partial<CoordinationRunHook> = {}): CoordinationRunHook {
  return {
    sessionId: 'ses_origin',
    rootId: ROOT,
    run: null,
    selfParticipant: null,
    participants: [],
    messages: [],
    stateEntries: [],
    events: [],
    headSeq: 0,
    truncated: false,
    pendingAnswerCount: 0,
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
    ...overrides,
  };
}

function adapterInfo(): DecoratedAdapterInfo {
  return {
    id: 'alpha',
    name: 'Alpha',
    description: 'Synthetic',
    tier: 'T1',
    source: 'user',
    capabilities: {
      streaming: true,
      resume: true,
      mcp: false,
      images: false,
      selectModel: true,
      commands: false,
      fork: false,
      modes: false,
      cancel: true,
      structuredOutput: false,
      effort: false,
      compact: false,
      rollback: false,
      config: false,
    },
    auth: {
      allowed: ['none'],
      orchestratorConsumerOAuth: 'allowed',
      requiresUnmodifiedBinary: false,
    },
    attention: {
      structured: false,
      kinds: [],
      outcomes: [],
      persistence: 'none',
      policyBinding: false,
      policyIntercept: false,
    },
    models: { selectable: true, listable: true },
    quota: { reportable: false },
    session: { longLived: true, importable: false, history: false },
    permissions: { modes: [] },
    effort: { levels: [] },
    probe: null,
    iconUrls: null,
  };
}

test('registries cover every participant state and message kind with formatter fallback', () => {
  for (const state of ['queued', 'running', 'waiting', 'blocked', 'completed', 'failed', 'cancelled']) {
    const meta = participantStateMeta(state);
    assert.ok(meta.label.length > 0);
    assert.ok(meta.description.length > 0);
  }
  assert.equal(participantStateMeta('unknown.state').label, 'unknown.state');
  assert.equal(messageKindMeta('escalation').tone, 'danger');
  assert.equal(messageKindMeta('custom.kind').label, 'custom.kind');

  const deferred = coordinationEventFormatterFor('participant.spawned');
  assert.equal(
    deferred.title({ type: 'participant.spawned', data: { deferred: true } }),
    'Deferred agent created',
  );
  assert.equal(deferred.category, 'lifecycle');
  const recipe = coordinationEventFormatterFor('recipe.workflow.step.started');
  assert.equal(recipe.category, 'recipes');
  assert.match(recipe.title({ type: 'recipe.workflow.step.started', data: {} }), /step · started/i);
  const custom = coordinationEventFormatterFor('custom.event', [
    {
      id: 'custom',
      category: 'recipes',
      match: (type) => type === 'custom.event',
      title: () => 'Custom event',
      icon: deferred.icon,
      tone: 'info',
    },
  ]);
  assert.equal(custom.title({ type: 'custom.event', data: {} }), 'Custom event');
  assert.ok(COORD_JOURNAL_FORMATTERS.some((formatter) => formatter.id === 'message.question'));
});

test('roster tree, message card, inbox, activity, and workspace section render humanized UI', () => {
  const root = participant();
  const {
    workspace: _queuedWorkspace,
    report: _queuedReport,
    reportSource: _queuedReportSource,
    ...queuedBase
  } = child({
    id: 'p_queued',
    address: 'agent:p_queued',
    name: 'scout',
    role: 'scout',
    state: 'queued',
    turnCount: 0,
    createdAt: 2,
  });
  const queued = queuedBase;
  const blocked = child({
    id: 'p_blocked',
    address: 'agent:p_blocked',
    name: 'reviewer',
    role: 'reviewer',
    state: 'blocked',
    createdAt: 3,
  });
  const pending = question({ from: 'agent:p_blocked' });
  const treeHtml = renderWithProviders(
    React.createElement(ParticipantTree, {
      participants: [root, queued, blocked],
      messages: [pending],
      selfParticipant: root,
      selectedId: queued.id,
      onSelect: () => {},
    }),
  );
  assert.match(treeHtml, /role="tree"/);
  assert.match(treeHtml, /role="treeitem"/);
  assert.match(treeHtml, /aria-level="2"/);
  assert.match(treeHtml, /Queued #1/);
  assert.match(treeHtml, /1 ask/);
  assert.match(treeHtml, /standard/);
  assert.match(treeHtml, /Isolated worktree/);

  const cardHtml = renderWithProviders(
    React.createElement(CoordMessageCard, {
      message: pending,
      byAddress: new Map([
        [root.address, root],
        [blocked.address, blocked],
      ]),
      onReply: async () => {},
      highlightPending: true,
    }),
  );
  assert.match(cardHtml, /Which database should I target\?/);
  assert.match(cardHtml, /Postgres/);

  const inboxHtml = renderWithProviders(
    React.createElement(InboxView, {
      messages: [pending],
      participants: [root, blocked],
      onReply: async () => {},
    }),
  );
  assert.match(inboxHtml, /Waiting for you/);
  assert.match(inboxHtml, /1 pending/);
  assert.match(inboxHtml, /Replies unblock agents live/);
  assert.match(inboxHtml, /Which database should I target\?/);

  const activityHtml = renderWithProviders(
    React.createElement(ActivityView, {
      events: [
        {
          seq: 1,
          type: 'participant.spawned',
          rootId: ROOT,
          subjectId: 'p_child',
          data: { role: 'implementer', deferred: true },
          ts: 1_700_000_000_000,
        },
        {
          seq: 2,
          type: 'recipe.workflow.step.started',
          rootId: ROOT,
          subjectId: 'p_child',
          data: { step: 'build' },
          ts: 1_700_000_001_000,
        },
      ],
      participants: [root, child()],
      truncated: false,
    }),
  );
  assert.match(activityHtml, /Deferred agent created/);
  assert.match(activityHtml, /step · started/i);
  assert.match(activityHtml, /backend/);
  assert.match(activityHtml, /All/);

  const workspaceHtml = renderWithProviders(
    React.createElement(WorkspaceSection, {
      participant: child(),
      workspace: WORKSPACE,
      onOpenDiff: () => {},
      onIntegrate: async () => ({ status: 'integrated' as const }),
    }),
  );
  assert.match(workspaceHtml, /Isolated worktree/);
  assert.match(workspaceHtml, /Active worktree/);
  assert.match(workspaceHtml, /dirijen\/coord\/p_root\/backend/);
  assert.match(workspaceHtml, /Integrate/);
});

const GLOBAL_KEYS = [
  'window',
  'document',
  'navigator',
  'IS_REACT_ACT_ENVIRONMENT',
  'HTMLElement',
  'Element',
  'Node',
  'SVGElement',
  'Event',
  'MouseEvent',
  'KeyboardEvent',
  'PointerEvent',
  'getComputedStyle',
  'requestAnimationFrame',
  'cancelAnimationFrame',
  'ResizeObserver',
] as const;

async function withDom(fn: (win: Window) => Promise<void>): Promise<void> {
  const prev: Record<string, PropertyDescriptor | undefined> = {};
  for (const key of GLOBAL_KEYS) prev[key] = Object.getOwnPropertyDescriptor(globalThis, key);
  const win = new Window({ url: 'http://example.com/', width: 1280, height: 800 });
  Object.assign(globalThis, {
    window: win,
    document: win.document,
    navigator: win.navigator,
    IS_REACT_ACT_ENVIRONMENT: true,
    HTMLElement: win.HTMLElement,
    Element: win.Element,
    Node: win.Node,
    SVGElement: win.SVGElement,
    Event: win.Event,
    MouseEvent: win.MouseEvent,
    KeyboardEvent: win.KeyboardEvent,
    PointerEvent: win.PointerEvent ?? win.MouseEvent,
    getComputedStyle: win.getComputedStyle.bind(win),
    requestAnimationFrame: win.requestAnimationFrame.bind(win),
    cancelAnimationFrame: win.cancelAnimationFrame.bind(win),
    ResizeObserver: win.ResizeObserver,
  });
  if (typeof win.matchMedia !== 'function') {
    Object.assign(win, {
      matchMedia: () => ({
        matches: false,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
      }),
    });
  }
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

function mockEventHub(): EventHub {
  const status = { connected: true, error: null, lastSeq: 0 };
  return {
    subscribe: () => () => {},
    observeStatus: () => () => {},
    status: () => status,
    recent: () => [],
    close: () => {},
  };
}

test('Agents panel shows run summary, tabs, inbox pending card, and mention launchers', async () => {
  await withDom(async (win) => {
    const session = {
      id: 'ses_origin',
      adapterId: 'alpha',
      title: 'Auth refactor',
      cwd: '/workspace/repo',
      workspaceId: 'ws_1',
      state: 'working',
      createdAt: 0,
      updatedAt: 0,
    } as Session;
    const root = participant();
    const running = child();
    const snapshot: CoordinationRunSnapshot = {
      sessionId: 'ses_origin',
      rootId: ROOT,
      selfParticipant: root,
      caps: {
        maxDepth: 2,
        maxConcurrent: 4,
        maxParticipants: 24,
        maxTurnsPerParticipant: 12,
        maxMessagesPerRoot: 200,
        turnTimeoutMs: 600_000,
        maxCostTier: 'standard',
        allowUncatalogedModels: false,
      },
      participants: [root, running],
      messages: [question()],
      events: [
        {
          seq: 1,
          type: 'participant.spawned',
          rootId: ROOT,
          subjectId: running.id,
          data: { role: 'implementer', profileId: 'backend-coder' },
          ts: 1_700_000_000_000,
        },
      ],
      headSeq: 1,
      truncated: false,
      pendingAnswerCount: 1,
    };
    const client = {
      baseUrl: '/test',
      adapter: async () => adapterInfo(),
      adapterModels: async () => [],
      adapterQuota: async () => [],
      sessions: async () => [session],
      coordinationRun: async () => snapshot,
      coordinationParticipants: async () => ({ participants: [root, running] }),
      coordinationCatalog: async () => ({ entries: [] }),
      coordinationMessages: async () => ({ messages: [question()] }),
      coordinationJournal: async () => ({ headSeq: 1, events: snapshot.events, truncated: false }),
    };
    const host = win.document.createElement('div');
    win.document.body.appendChild(host);
    const disposeRunView = recipeRunViewExtensionPoint.contribute({
      id: 'test-recipe-run-view',
      pluginId: 'test-plugin',
      layer: 'user',
      priority: 10,
      spec: {
        id: 'test-recipe-run-view',
        priority: 10,
        supports: (ctx) => ctx.viewerKind === 'default',
        render: () =>
          React.createElement('div', { 'data-ui': 'custom-recipe-run-view' }, 'Custom recipe run view'),
      },
    });
    const rootReact = createRoot(host as unknown as Parameters<typeof createRoot>[0]);
    try {
      await act(async () => {
        const Provider = AppProvider as unknown as React.ComponentType<{
          services: { client: never; events: EventHub };
          children?: React.ReactNode;
        }>;
        rootReact.render(
          React.createElement(
            TooltipProvider,
            null,
            React.createElement(
              Provider,
              { services: { client: client as never, events: mockEventHub() } },
              React.createElement(AgentsPanel, { session }),
            ),
          ),
        );
      });
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 30));
      });
      const text = host.textContent ?? '';
      assert.ok(host.querySelector('[data-ui="recipe-run-view-slot"]'));
      assert.match(host.innerHTML, /data-ui="custom-recipe-run-view"/);
      assert.ok(host.querySelector('[aria-label="Run (2)"]'), 'Run tab exposes participant count');
      assert.ok(host.querySelector('[aria-label="Inbox (1)"]'), 'Inbox tab exposes pending count');
      assert.match(text, /Run/);
      assert.match(text, /Inbox/);
      assert.match(text, /State/);
      assert.match(text, /Activity/);
      assert.ok(host.querySelector('[data-ui="agents-add-menu"]'));
      assert.equal(
        host.querySelector('[data-ui="agents-add-menu"]')?.getAttribute('aria-label'),
        'Mention agent or session',
      );
      assert.match(text, /AGENTS · 2/);
      assert.match(host.innerHTML, /data-ui="coordination-participant-tree"/);

      const findTab = (prefix: string) =>
        Array.from(host.querySelectorAll('button')).find((btn) =>
          (btn.textContent ?? '').trim().startsWith(prefix),
        ) as unknown as { click(): void } | undefined;

      const inboxTab = findTab('Inbox');
      assert.ok(inboxTab);
      await act(async () => {
        inboxTab.click();
      });
      assert.match(host.textContent ?? '', /Which database should I target\?/);
      assert.match(host.innerHTML, /data-ui="coordination-message-card"/);

      const activityTab = findTab('Activity');
      assert.ok(activityTab);
      await act(async () => {
        activityTab.click();
      });
      assert.match(host.textContent ?? '', /Agent spawned/);
    } finally {
      disposeRunView();
      act(() => rootReact.unmount());
    }
  });
});

test('coordination wakeup parser and notice handle <dirijen_coordination_wakeup> and legacy blocks', async () => {
  const xmlWakeup = [
    '<dirijen_coordination_wakeup note="Pending coordination request(s) require your reply." kind="ask">',
    '  <event kind="question" message-id="msg_1" from="worker-2">',
    'question msg_1 from worker-2: Which port?',
    '  </event>',
    '  <instructions>',
    'Check `dirijen agent status --json` and answer.',
    '  </instructions>',
    '</dirijen_coordination_wakeup>',
  ].join('\n');
  const parsedXml = parseCoordinationWakeup(xmlWakeup);
  assert.ok(parsedXml);
  assert.equal(parsedXml.kind, 'ask');
  assert.equal(parsedXml.events.length, 1);
  assert.equal(parsedXml.events[0]?.text, 'question msg_1 from worker-2: Which port?');
  assert.equal(parsedXml.instructions, 'Check `dirijen agent status --json` and answer.');

  const legacyWakeup = [
    '[coordination wakeup]',
    '- worker-2 (worker) completed: Hello! How can I help you today?',
    'Check `dirijen agent status --json`; inspect reports/diffs and integrate or report as needed, then finish your turn.',
  ].join('\n');
  const parsedLegacy = parseCoordinationWakeup(legacyWakeup);
  assert.ok(parsedLegacy);
  assert.equal(parsedLegacy.kind, 'lifecycle');
  assert.equal(parsedLegacy.events[0]?.text, 'worker-2 (worker) completed: Hello! How can I help you today?');

  assert.equal(parseCoordinationWakeup('worker say hello'), null);

  const html = renderWithProviders(
    React.createElement(CoordinationWakeupNotice, {
      messageId: 'msg_wakeup_1',
      wakeup: parsedXml,
      at: Date.now(),
    }),
  );
  assert.match(html, /data-ui="coordination-wakeup-notice"/);
  assert.match(html, /Coordination ask/);
  assert.match(html, /Which port\?/);
});

test('user MessageRow renders coordination target chips inside the message bubble', () => {
  const html = renderWithProviders(
    React.createElement(
      TooltipProvider,
      null,
      React.createElement(MessageRow, {
        message: {
          id: 'msg_user_target_1',
          sessionId: 'ses_parent',
          seq: 1,
          role: 'user',
          at: Date.now(),
          blocks: [{ type: 'text', text: 'worker say hello' }],
          coordinationTargets: [
            {
              referenceId: 'ref-worker',
              kind: 'agent-profile',
              label: 'worker',
              name: 'worker',
              profileId: 'worker',
              adapterId: 'opencode',
            },
          ],
        },
      }),
    ),
  );
  const bubbleStart = html.indexOf('bg-secondary');
  const stripStart = html.indexOf('data-ui="message-context-strip"');
  const targetStart = html.indexOf('data-ui="message-coordination-target"');
  const bodyStart = html.indexOf('worker say hello');
  assert.ok(bubbleStart >= 0);
  assert.ok(stripStart > bubbleStart, 'context strip should render inside the user bubble');
  assert.ok(targetStart > stripStart, 'coordination target chip should render inside context strip');
  assert.ok(bodyStart > targetStart, 'message text should follow the context strip inside the bubble');
});

test('Wave 4 inspector UI: all core coordination events formatted, StateView, channel inbox, dependsOn & readonly diff preflight render', async () => {
  for (const eventType of COORD_CORE_EVENTS) {
    const formatter = coordinationEventFormatterFor(eventType);
    assert.ok(
      !formatter.id.startsWith('generic:'),
      `Expected explicit formatter for core event '${eventType}', got '${formatter.id}'`,
    );
  }

  assert.equal(coordinationErrorCopy({ code: 'VERSION_CONFLICT' }).title, 'State version conflict');

  const root = participant({
    id: ROOT,
    name: 'coord',
    parentId: null,
    role: 'coordinator',
    depth: 0,
    state: 'running',
  });
  const worker = child({
    id: 'p_child',
    name: 'reviewer',
    state: 'queued',
    dependsOn: [ROOT],
    onDepFailure: 'cancel',
    inspectParticipantIds: [ROOT],
    meta: { pass: 1 },
  });

  const stateHtml = renderWithProviders(
    React.createElement(StateView, {
      rootId: ROOT,
      entries: [
        {
          rootId: ROOT,
          key: 'council.ballot',
          value: { vote: 'A' },
          version: 3,
          updatedBy: ROOT,
          updatedAt: 1000,
        },
      ],
      participants: [root, worker],
      onPut: async () => {},
      onDelete: async () => true,
      onRefresh: async () => undefined,
    }),
  );
  assert.match(stateHtml, /council\.ballot/);
  assert.match(stateHtml, /v3/);
  assert.equal(
    (stateHtml.match(/>council\.ballot</g) ?? []).length,
    1,
    'state key should render once per row',
  );
  assert.doesNotMatch(stateHtml, /Compare-And-Swap|blackboard|CAS/);

  const channelInboxHtml = renderWithProviders(
    React.createElement(InboxView, {
      messages: [
        {
          id: 'msg_chan_1',
          seq: 5,
          rootId: ROOT,
          from: worker.address,
          to: 'channel:council',
          kind: 'notice',
          status: 'delivered',
          body: 'Opening ballot',
          createdAt: 1_700_000_000_000,
          resolvedAt: null,
        },
      ],
      participants: [root, worker],
      onReply: async () => {},
      onSendChannel: async () => {},
    }),
  );
  assert.match(channelInboxHtml, /Shared channels/);
  assert.match(channelInboxHtml, /council/);
  assert.match(channelInboxHtml, /New post/);
  assert.doesNotMatch(channelInboxHtml, /Post to #/);

  await withDom(async () => {
    const treeQueuedHtml = renderWithProviders(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(ParticipantTree, {
          participants: [root, worker],
          messages: [],
          selfParticipant: root,
          selectedId: worker.id,
          onSelect: () => {},
        }),
      ),
    );
    assert.match(treeQueuedHtml, /Waiting on 1/);

    const detailHtml = renderWithProviders(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(ParticipantDetail, {
          participant: worker,
          workspace: { ...WORKSPACE, mode: 'readonly', fromParticipantId: ROOT, baseRef: 'main' },
          participants: [root, worker],
          messages: [],
          events: [],
          formatterFor: (t) => coordinationEventFormatterFor(t),
          onCancel: async () => {},
          onIntegrate: async () => ({ status: 'integrated' as const, dryRun: true }),
          onFetchDiff: async () => ({
            worktreePath: WORKSPACE.worktreePath,
            branch: WORKSPACE.branch,
            baseCommit: WORKSPACE.baseCommit,
            stat: '1 file',
            patch: '',
            untracked: [],
          }),
        }),
      ),
    );
    assert.match(detailHtml, /Depends on/);
    assert.match(detailHtml, /Can inspect/);
    assert.match(detailHtml, /Read-only worktree/);
    assert.match(detailHtml, /Preview diff/);
  });
});

test('Inbox channel pills are clickable and filter history (C-01 regression)', async () => {
  await withDom(async (win) => {
    const root = participant({ name: 'coord' });
    const worker = child({ id: 'p_worker', address: 'agent:p_worker', name: 'reviewer' });
    const messages: CoordMessageDto[] = [
      {
        id: 'msg_council',
        seq: 1,
        rootId: ROOT,
        from: worker.address,
        to: 'channel:council',
        kind: 'notice',
        status: 'delivered',
        body: 'Council note',
        createdAt: 100,
        resolvedAt: null,
      },
      {
        id: 'msg_design',
        seq: 2,
        rootId: ROOT,
        from: worker.address,
        to: 'channel:design',
        kind: 'notice',
        status: 'delivered',
        body: 'Design note',
        createdAt: 200,
        resolvedAt: null,
      },
      {
        id: 'msg_direct',
        seq: 3,
        rootId: ROOT,
        from: worker.address,
        to: root.address,
        kind: 'notice',
        status: 'delivered',
        body: 'Direct note',
        createdAt: 300,
        resolvedAt: null,
      },
    ];
    const host = win.document.createElement('div');
    win.document.body.appendChild(host);
    const rootReact = createRoot(host as unknown as Parameters<typeof createRoot>[0]);
    try {
      await act(async () => {
        rootReact.render(
          React.createElement(InboxView, {
            messages,
            participants: [root, worker],
            onReply: async () => {},
          }),
        );
      });
      assert.match(host.textContent ?? '', /Council note/);
      assert.match(host.textContent ?? '', /Design note/);
      const pill = Array.from(host.querySelectorAll('button')).find((button) =>
        (button.textContent ?? '').includes('council'),
      );
      assert.ok(pill, 'channel pill should render as a clickable button');
      assert.match(pill.textContent ?? '', /1/);
      await act(async () => {
        pill.click();
      });
      const text = host.textContent ?? '';
      assert.equal(pill.getAttribute('aria-pressed'), 'true');
      assert.match(text, /Council note/);
      assert.doesNotMatch(text, /Design note/);
      assert.doesNotMatch(text, /Direct note/);
    } finally {
      act(() => rootReact.unmount());
    }
  });
});

test('RunView renders compact run metadata and keeps loaded roster on refresh error', () => {
  const deadlineAt = new Date(2026, 11, 18, 18, 30, 0).getTime();
  const runDto: CoordRunDto = {
    id: ROOT,
    originSessionId: 'ses_origin',
    cwd: '/workspace/repo',
    kind: 'coordination',
    title: 'Ship auth refactor',
    state: 'active',
    deadlineAt,
    createdAt: 1,
    updatedAt: 1,
  };
  const root = participant({ name: 'coord', turnCount: 2 });
  const worker = child({ turnCount: 2 });
  const base = {
    run: runDto,
    caps: CAPS,
    participants: [root, worker],
    selfParticipant: root,
  };
  const html = renderWithProviders(
    React.createElement(RunView, {
      run: runHook(base),
      sessionId: 'ses_origin',
      sessionTitle: 'Auth refactor',
      onOpenInbox: () => {},
    }),
  );
  assert.match(html, /data-ui="coordination-run-summary"/);
  assert.match(html, /Ship auth refactor/);
  assert.match(html, /Turns 4\/20/);
  assert.match(html, /Due/);
  assert.doesNotMatch(html, /Run: p_root/);
  assert.doesNotMatch(html, /Folder: \/workspace/);

  const errorHtml = renderWithProviders(
    React.createElement(RunView, {
      run: runHook({ ...base, error: 'network hiccup' }),
      sessionId: 'ses_origin',
      sessionTitle: 'Auth refactor',
      onOpenInbox: () => {},
    }),
  );
  assert.match(errorHtml, /data-ui="coordination-participant-tree"/);
  assert.match(errorHtml, /backend/);
  assert.doesNotMatch(errorHtml, /data-ui="coordination-run-error"/);
});

test('StateView reloadLatestForEdit picks up fresh version and value after a CAS conflict', async () => {
  await withDom(async (win) => {
    const root = participant({ name: 'coord' });
    const initial = {
      rootId: ROOT,
      key: 'council.ballot',
      value: { stage: 'old' },
      version: 1,
      updatedBy: ROOT,
      updatedAt: 1000,
    };
    const refreshed = {
      ...initial,
      value: { stage: 'new' },
      version: 2,
      updatedAt: 2000,
    };
    const putCalls: Array<{ key: string; value: unknown; expectedVersion: number | undefined }> = [];
    const onPut = async (key: string, value: unknown, expectedVersion?: number): Promise<void> => {
      putCalls.push({ key, value, expectedVersion });
      if (putCalls.length === 1) {
        throw Object.assign(new Error('version conflict'), { code: 'VERSION_CONFLICT' });
      }
    };
    const host = win.document.createElement('div');
    win.document.body.appendChild(host);
    const rootReact = createRoot(host as unknown as Parameters<typeof createRoot>[0]);
    try {
      await act(async () => {
        rootReact.render(
          React.createElement(
            TooltipProvider,
            null,
            React.createElement(StateView, {
              rootId: ROOT,
              entries: [initial],
              participants: [root],
              onPut,
              onDelete: async () => true,
              onRefresh: async () => [refreshed],
            }),
          ),
        );
      });
      assert.equal((host.textContent ?? '').match(/council\.ballot/g)?.length, 1);

      const editButton = host.querySelector('button[aria-label="Edit council.ballot"]') as unknown as {
        click(): void;
      } | null;
      assert.ok(editButton);
      await act(async () => {
        editButton.click();
      });
      const saveButton = () =>
        Array.from(win.document.querySelectorAll('button')).find(
          (button) => (button.textContent ?? '').trim() === 'Save entry',
        );
      assert.ok(saveButton(), 'edit dialog should open');
      await act(async () => {
        saveButton()?.click();
        await new Promise((resolve) => setTimeout(resolve, 10));
      });
      assert.equal(putCalls.length, 1);
      const reloadButton = Array.from(win.document.querySelectorAll('button')).find((button) =>
        (button.textContent ?? '').includes('Reload latest'),
      );
      assert.ok(reloadButton, 'conflict should offer Reload latest');
      await act(async () => {
        reloadButton.click();
        await new Promise((resolve) => setTimeout(resolve, 10));
      });
      const textarea = win.document.querySelector('#state-value-input') as unknown as {
        value: string;
      } | null;
      assert.ok(textarea);
      assert.deepEqual(JSON.parse(textarea.value), { stage: 'new' });
      await act(async () => {
        saveButton()?.click();
        await new Promise((resolve) => setTimeout(resolve, 10));
      });
      assert.equal(putCalls.length, 2);
      assert.equal(putCalls[1]?.expectedVersion, 2);
      assert.deepEqual(putCalls[1]?.value, { stage: 'new' });
    } finally {
      act(() => rootReact.unmount());
    }
  });
});

test('ActivityView follows newest events on mount and resolves state updater names (C-07/m-03)', async () => {
  await withDom(async (win) => {
    const originalScrollHeight = Object.getOwnPropertyDescriptor(win.HTMLElement.prototype, 'scrollHeight');
    Object.defineProperty(win.HTMLElement.prototype, 'scrollHeight', {
      configurable: true,
      get() {
        return 640;
      },
    });
    const host = win.document.createElement('div');
    win.document.body.appendChild(host);
    const rootReact = createRoot(host as unknown as Parameters<typeof createRoot>[0]);
    try {
      const root = participant({ name: 'coord' });
      const worker = child({
        id: 'p_worker',
        address: 'agent:p_worker',
        name: 'alice',
        role: 'reviewer',
        state: 'running',
      });
      await act(async () => {
        rootReact.render(
          React.createElement(ActivityView, {
            events: [
              {
                seq: 1,
                type: 'participant.spawned',
                rootId: ROOT,
                subjectId: worker.id,
                data: { role: 'reviewer' },
                ts: 1_700_000_000_000,
              },
              {
                seq: 2,
                type: 'state.updated',
                rootId: ROOT,
                subjectId: 'plan.phase',
                data: { key: 'plan.phase', version: 3, updatedBy: worker.id },
                ts: 1_700_000_001_000,
              },
            ],
            participants: [root, worker],
            truncated: false,
          }),
        );
      });
      const scroll = host.querySelector('[data-ui="coordination-activity-scroll"]');
      assert.ok(scroll);
      assert.equal((scroll as unknown as { scrollTop: number }).scrollTop, 640);
      const text = host.textContent ?? '';
      assert.match(text, /alice/);
      assert.match(text, /plan\.phase · v3/);
      assert.doesNotMatch(text, /p_worker/);
      const stateRow = host.querySelector(
        '[data-ui="coordination-activity-item"][data-event-type="state.updated"] button[aria-label]',
      );
      assert.ok(stateRow);
      const label = stateRow.getAttribute('aria-label') ?? '';
      assert.match(label, /alice/);
      assert.match(label, /plan\.phase · v3/);
      assert.match(label, /\d{2}:\d{2}:\d{2}/);
    } finally {
      act(() => rootReact.unmount());
      if (originalScrollHeight !== undefined) {
        Object.defineProperty(win.HTMLElement.prototype, 'scrollHeight', originalScrollHeight);
      } else {
        delete (win.HTMLElement.prototype as unknown as Record<string, unknown>)['scrollHeight'];
      }
    }
  });
});

test('generic Crew recipe labels handle custom recipe ids and phases', () => {
  const events = [
    {
      seq: 1,
      type: 'recipe.security-audit.step',
      rootId: 'p_root',
      data: { phase: 'checks' },
      ts: 1,
    },
  ];
  assert.equal(derivePhaseLabel(events as never), 'checks');
  const run = {
    id: 'p_root',
    originSessionId: 'ses_origin',
    cwd: '/workspace/repo',
    kind: 'security-audit',
    title: null,
    state: 'active',
    deadlineAt: null,
    createdAt: 1,
    updatedAt: 1,
    meta: { recipe: 'security-audit', recipePhases: ['scoping', 'checks', 'closed'] },
  };
  assert.equal(deriveRunLabel(run as never), 'Security audit');
  assert.equal(deriveRunLabel({ ...run, kind: 'swarm' } as never), 'Agent swarm');
  assert.equal(deriveRunLabel({ ...run, kind: 'custom_kind' } as never), 'Custom_kind');
  assert.equal(deriveRunLabel({ ...run, kind: ' PAIR-REVIEW ' } as never), 'Pair Review');
  assert.equal(deriveRunLabel(null), null);
  const recipeEvent = (seq: number, type: string, data: Record<string, unknown> = {}) =>
    ({ seq, type, rootId: 'p_root', data, ts: seq }) as never;
  assert.equal(derivePhaseLabel([recipeEvent(1, 'recipe.workflow.step', { phase: '  build  ' })]), 'build');
  assert.equal(derivePhaseLabel([recipeEvent(1, 'recipe.workflow.step', { wave: 4 })]), 'Wave 4');
  assert.equal(derivePhaseLabel([recipeEvent(1, 'recipe.custom-step.done')]), 'Custom step done');
  assert.equal(derivePhaseLabel([recipeEvent(1, 'recipe.custom-plan.vote')]), 'Deliberating');
  assert.equal(
    derivePhaseLabel([recipeEvent(1, 'recipe.custom-plan.pass', { round: 2 })]),
    'Custom plan pass 2',
  );
  assert.equal(derivePhaseLabel([recipeEvent(1, 'recipe.custom-plan.started')]), 'Custom plan started');
  assert.equal(derivePhaseLabel([recipeEvent(1, 'other.event')]), null);
  const formatter = coordinationEventFormatterFor('recipe.security-audit.step');
  assert.equal(
    formatter.title({ type: 'recipe.security-audit.step', data: { phase: 'checks' } }),
    'Security audit · checks',
  );
  assert.doesNotMatch(
    formatter.title({ type: 'recipe.security-audit.step', data: {} }),
    /Swarm|Orchestrator/,
  );
});
