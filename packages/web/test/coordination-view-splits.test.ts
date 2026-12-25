/**
 * Coordination view split tests: pure participant-detail model, extracted
 * participant detail parts, agents panel header/dialogs, and icon fallbacks.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CoordJournalEventDto, CoordMessageDto, CoordParticipantDto } from '@dirijen/web-sdk/client';
import { TooltipProvider } from '@dirijen/web-sdk/ui';
import { Window } from 'happy-dom';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ParticipantDetail } from '../src/client/coordination/participant-detail.tsx';
import { buildParticipantDetailModel } from '../src/client/coordination/participant-detail-model.ts';
import { coordinationEventFormatterFor, participantStateIcon } from '../src/client/coordination/registry.ts';
import type { CoordinationRunHook } from '../src/client/coordination/use-coordination-run.ts';
import { AgentsCancelAllDialog, AgentsCloseRunDialog } from '../src/client/panels/agents-panel-dialogs.tsx';
import { AgentsPanelHeader } from '../src/client/panels/agents-panel-header.tsx';

const ROOT = 'p_root';

const GLOBAL_KEYS = [
  'window',
  'document',
  'navigator',
  'IS_REACT_ACT_ENVIRONMENT',
  'HTMLElement',
  'Element',
  'Node',
  'Event',
  'MouseEvent',
  'PointerEvent',
  'requestAnimationFrame',
  'cancelAnimationFrame',
] as const;

async function withDom(fn: (win: Window) => Promise<void> | void): Promise<void> {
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
    Event: win.Event,
    MouseEvent: win.MouseEvent,
    PointerEvent: win.PointerEvent ?? win.MouseEvent,
    requestAnimationFrame: win.requestAnimationFrame.bind(win),
    cancelAnimationFrame: win.cancelAnimationFrame.bind(win),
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

function participant(overrides: Partial<CoordParticipantDto> = {}): CoordParticipantDto {
  return {
    id: ROOT,
    address: 'agent:p_root',
    rootId: ROOT,
    parentId: null,
    depth: 0,
    role: 'coordinator',
    name: 'coord',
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
    adapterId: 'alpha',
    model: 'coder-model',
    state: 'running',
    turnCount: 2,
    ...overrides,
  });
}

function message(overrides: Partial<CoordMessageDto> = {}): CoordMessageDto {
  return {
    id: 'msg_1',
    seq: 1,
    rootId: ROOT,
    from: 'agent:p_child',
    to: 'agent:p_root',
    kind: 'question',
    status: 'pending',
    body: 'Which database?',
    createdAt: 100,
    resolvedAt: null,
    ...overrides,
  };
}

function event(seq: number, type: string, data: Record<string, unknown> = {}): CoordJournalEventDto {
  return {
    seq,
    type,
    rootId: ROOT,
    subjectId: 'p_child',
    data,
    ts: 1_000 + seq,
  } as CoordJournalEventDto;
}

test('participant detail model derives label, workspace, message slices, facts, and peer rows', () => {
  const root = participant();
  const worker = child({
    dependsOn: [ROOT],
    inspectParticipantIds: [ROOT],
    onDepFailure: 'cancel',
    profileId: 'backend-coder',
    workspace: {
      id: 'ws_child',
      participantId: 'p_child',
      rootCwd: '/workspace/repo',
      worktreePath: '/workspace/repo/.worktrees/backend',
      branch: 'dirijen/coord/p_root/backend',
      baseCommit: 'abc',
      createdAt: 1,
      integratedAt: null,
    },
  });
  const trailingWorker = child({ id: 'p_other', name: 'docs' });
  const messages: CoordMessageDto[] = [
    message({ id: 'pending', kind: 'question', status: 'pending', body: 'Need input', createdAt: 300 }),
    message({ id: 'report', kind: 'report', status: 'delivered', body: 'Done', createdAt: 200 }),
    message({
      id: 'note',
      kind: 'notice',
      status: 'delivered',
      body: 'Progress note',
      from: 'agent:p_child',
      to: 'agent:p_root',
      createdAt: 100,
    }),
    message({
      id: 'unrelated',
      kind: 'notice',
      status: 'delivered',
      from: 'agent:p_other',
      to: 'agent:p_root',
      body: 'Other',
      createdAt: 400,
    }),
  ];
  const events = [event(1, 'participant.spawned', { role: 'implementer' })];

  const model = buildParticipantDetailModel({
    participant: worker,
    workspace: null,
    participants: [root, worker, trailingWorker],
    messages,
    events,
    formatterFor: (type) => coordinationEventFormatterFor(type),
  });

  assert.equal(model.label, 'backend');
  assert.equal(model.cancellable, true);
  assert.equal(model.isTerminal, false);
  assert.equal(model.workspaceResolved?.id, 'ws_child');
  assert.deepEqual(
    model.needsReplyMessages.map((entry) => entry.id),
    ['pending'],
  );
  assert.deepEqual(
    model.conversationMessages.map((entry) => entry.id),
    ['note'],
  );
  assert.equal(model.timelineCount, 1);
  assert.equal(model.descendants, 0);
  assert.match(model.metadata, /implementer · coder-model · 2 turns · Isolated worktree/);
  assert.ok(
    model.configurationFacts.some((fact) => fact.label === 'Profile' && fact.value === 'backend-coder'),
  );
  assert.ok(model.configurationFacts.some((fact) => fact.label === 'Worktree'));
  assert.ok(
    model.identifierFacts.some((fact) => fact.label === 'Auto-settle' && fact.value === 'on_turn_end'),
  );
  assert.equal(model.dependencyPeers[0]?.peer?.id, ROOT);
  assert.equal(model.inspectPeers[0]?.peer?.id, ROOT);
});

test('ParticipantDetail renders extracted header, dependency bar, report, tabs, and composer via injected callbacks', async () => {
  await withDom(() => {
    const root = participant();
    const worker = child({
      dependsOn: [ROOT],
      onDepFailure: 'cancel',
      inspectParticipantIds: [ROOT],
      report: {
        outcome: 'succeeded',
        summary: 'Shipped API',
        artifacts: [{ label: 'patch', path: '/tmp/api.patch' }],
      },
      reportSource: 'explicit_cli',
      state: 'completed',
    });
    const html = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(ParticipantDetail, {
          participant: worker,
          workspace: null,
          participants: [root, worker],
          messages: [
            message({ id: 'msg_answered', status: 'answered', body: 'Already answered' }),
            message({ id: 'msg_pending', status: 'pending', body: 'Needs reply' }),
          ],
          events: [event(1, 'participant.spawned', { role: 'implementer' })],
          formatterFor: (type) => coordinationEventFormatterFor(type),
          onSendInstruction: async () => {},
          onReply: async () => {},
          onCancel: async () => {},
          onIntegrate: async () => ({ status: 'integrated' as const }),
          onOpenSession: () => {},
          onOpenInbox: () => {},
        }),
      ),
    );
    assert.match(html, /data-ui="coordination-participant-detail"/);
    assert.match(html, /backend/);
    assert.match(html, /Completed/);
    assert.match(html, /Depends on/);
    assert.match(html, /Can inspect/);
    assert.match(html, /Shipped API/);
    assert.match(html, /succeeded/i);
    assert.match(html, /Needs reply \(1\)/);
    assert.match(html, /Timeline \(1\)/);
    assert.match(html, /Messages \(1\)/);
    assert.match(html, /data-ui="coordination-instruction-dock"/);
    assert.match(html, /Message backend/);
  });
});

test('AgentsPanelHeader renders tab counts, connection status, and refresh error banner', async () => {
  await withDom(() => {
    const session = {
      id: 'ses_origin',
      adapterId: 'alpha',
      title: 'Auth refactor',
      cwd: '/workspace/repo',
      workspaceId: 'ws_1',
      state: 'working',
      createdAt: 0,
      updatedAt: 0,
    } as never;
    const run = {
      participants: [participant(), child()],
      stateEntries: [{ key: 'phase' }],
      events: [],
      messages: [],
      refreshing: false,
      hasLoaded: true,
      error: 'refresh failed',
      rootId: ROOT,
      run: null,
      refresh: async () => {},
    } as unknown as CoordinationRunHook;
    const html = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(AgentsPanelHeader, {
          session,
          run,
          connected: false,
          tab: 'inbox',
          onTabChange: () => {},
          needsYouCount: 2,
          childSessionIds: ['ses_child'],
          canOpenAllPanes: true,
          onOpenAllPanes: () => {},
          onOpenSettings: () => {},
          onSpawnAgent: () => {},
          onDelegateSession: () => {},
          activeDescendantCount: 1,
          onRequestCancelAll: () => {},
          onRequestCloseRun: () => {},
          showRefreshBanner: true,
        }),
      ),
    );
    assert.match(html, /Run \(2\)/);
    assert.match(html, /Inbox \(2\)/);
    assert.match(html, /State \(1\)/);
    assert.match(html, /Activity/);
    assert.match(html, /Reconnecting/);
    assert.match(html, /refresh failed/);
  });
});

test('Agents dialog parts render cancel-all and close-run forms with their labels', () => {
  const cancelHtml = renderToStaticMarkup(
    React.createElement(AgentsCancelAllDialog, {
      open: true,
      onOpenChange: () => {},
      activeDescendants: [
        child({ id: 'p_1', name: 'one', state: 'running' }),
        child({ id: 'p_2', name: 'two', state: 'blocked' }),
      ],
      reason: 'stop',
      onReasonChange: () => {},
      error: 'one failed',
      cancelling: false,
      onConfirm: async () => {},
    }),
  );
  assert.match(cancelHtml, /Cancel 2 active agents\?/);
  assert.match(cancelHtml, /one/);
  assert.match(cancelHtml, /two/);
  assert.match(cancelHtml, /one failed/);
  assert.match(cancelHtml, /Cancel all/);

  const closeHtml = renderToStaticMarkup(
    React.createElement(AgentsCloseRunDialog, {
      open: true,
      onOpenChange: () => {},
      state: 'completed',
      onStateChange: () => {},
      reason: 'done',
      onReasonChange: () => {},
      error: null,
      closing: false,
      onConfirm: async () => {},
    }),
  );
  assert.match(closeHtml, /Close coordination run\?/);
  assert.match(closeHtml, /Complete run/);
});

test('coordination registry gives unknown states/kinds/formatters explicit fallback icons', () => {
  assert.ok(participantStateIcon('unknown.state') !== undefined);
  assert.ok(participantStateIcon('') !== undefined);
  const fallback = coordinationEventFormatterFor('generic.unknown');
  assert.ok(fallback.icon !== undefined);
  const recipe = coordinationEventFormatterFor('recipe.workflow.step.started');
  assert.ok(recipe.icon !== undefined);
  // A plugin-contributed formatter that somehow lacks an icon receives a fallback.
  const custom = coordinationEventFormatterFor('custom.event', [
    {
      id: 'custom-missing-icon',
      category: 'recipes',
      match: (type: string) => type === 'custom.event',
      title: () => 'Custom',
      tone: 'neutral',
    } as never,
  ]);
  assert.ok(custom.icon !== undefined);
  assert.equal(custom.title({ type: 'custom.event', data: {} }), 'Custom');
});
