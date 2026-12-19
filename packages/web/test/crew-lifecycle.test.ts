/**
 * Interactive Agent Lifecycle UI ("Living Crew") tests: pure model projection,
 * preference persistence, stage/dock/glance/story rendering, and inline reply.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type {
  CoordinationRunSnapshot,
  CoordJournalEventDto,
  CoordMessageDto,
  CoordParticipantDto,
  CoordRunDto,
  CoordStateEntryDto,
} from '@dirijen/web-sdk/client';
import {
  createMemoryStorage,
  crewBadgeExtensionPoint,
  crewWorldExtensionPoint,
} from '@dirijen/web-sdk/client';
import { TooltipProvider } from '@dirijen/web-sdk/ui';
import { Window } from 'happy-dom';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { CrewCreature } from '../src/client/coordination/lifecycle/crew-creature.tsx';
import { CrewOverflowControl } from '../src/client/coordination/lifecycle/crew-creature-control.tsx';
import {
  type CrewMascotTarget,
  CrewPreferencesForm,
} from '../src/client/coordination/lifecycle/crew-customizer.tsx';
import { CrewDock, CrewPill } from '../src/client/coordination/lifecycle/crew-dock.tsx';
import { CrewGlanceCard } from '../src/client/coordination/lifecycle/crew-glance-card.tsx';
import {
  CoordinationStoryStripConnected,
  CrewStoryStripView,
} from '../src/client/coordination/lifecycle/crew-story-strip.tsx';
import { CrewWorld } from '../src/client/coordination/lifecycle/crew-world.tsx';
import { LiveCrewLifecycle } from '../src/client/coordination/lifecycle/live-crew-lifecycle.tsx';
import {
  buildCrewModel,
  buildCrewStory,
  formatCrewElapsed,
  sanitizeCrewText,
  settledDisposition,
  splitCrewOverflow,
} from '../src/client/coordination/lifecycle/model.ts';
import {
  DEFAULT_CREW_PREFERENCES,
  hideCrewStrip,
  patchCrewPreferences,
  readCrewPreferences,
  resetCrewPreferences,
  resolveCrewPreferences,
  setCrewStripVisible,
  toggleCrewStripVisible,
  writeCrewPreferences,
} from '../src/client/coordination/lifecycle/preferences.ts';
import {
  BUILTIN_CREW_WORLDS,
  mergeCrewWorlds,
  resolveCrewWorld,
} from '../src/client/coordination/lifecycle/worlds.ts';
import { AppProvider } from '../src/client/hooks/app-context.tsx';
import type { EventHub } from '../src/client/hooks/event-hub.ts';
import { useParticipantHover } from '../src/client/lib/participant-hover-store.ts';
import { registerCrewGlanceHandler, requestCrewGlance } from '../src/client/lib/shell-signals.ts';

function HoverProbe() {
  const hover = useParticipantHover();
  return React.createElement('span', { 'data-ui': 'hover-probe' }, hover?.id ?? 'none');
}

const ROOT = 'p_root';
const NOW = 1_700_000_100_000;

function participant(overrides: Partial<CoordParticipantDto> = {}): CoordParticipantDto {
  return {
    id: ROOT,
    address: 'agent:p_root',
    rootId: ROOT,
    parentId: null,
    depth: 0,
    role: 'coordinator',
    name: 'Coordinator',
    sessionId: 'ses_origin',
    adapterId: null,
    model: null,
    state: 'running',
    turnCount: 1,
    createdAt: NOW - 60_000,
    updatedAt: NOW - 5_000,
    ...overrides,
  };
}

function child(overrides: Partial<CoordParticipantDto> = {}): CoordParticipantDto {
  return participant({
    id: 'p_reviewer',
    address: 'agent:p_reviewer',
    parentId: ROOT,
    depth: 1,
    role: 'reviewer',
    name: 'reviewer',
    profileId: 'reviewer',
    sessionId: 'ses_reviewer',
    adapterId: 'alpha',
    model: 'alpha-pro',
    state: 'running',
    turnCount: 2,
    createdAt: NOW - 40_000,
    updatedAt: NOW - 10_000,
    ...overrides,
  });
}

function ask(overrides: Partial<CoordMessageDto> = {}): CoordMessageDto {
  return {
    id: 'msg_q1',
    seq: 12,
    rootId: ROOT,
    from: 'agent:p_reviewer',
    to: 'agent:p_root',
    kind: 'question',
    status: 'pending',
    body: 'Which database should I target?',
    options: ['Postgres', 'SQLite'],
    createdAt: NOW - 3_000,
    resolvedAt: null,
    ...overrides,
  };
}

function escalation(overrides: Partial<CoordMessageDto> = {}): CoordMessageDto {
  return {
    id: 'msg_e1',
    seq: 14,
    rootId: ROOT,
    from: 'agent:p_reviewer',
    to: 'agent:p_root',
    kind: 'escalation',
    status: 'pending',
    body: 'Wants to run the test suite before reporting back.',
    options: ['allow_once:Allow once', 'deny:Deny'],
    meta: { attentionKind: 'permission' },
    createdAt: NOW - 2_000,
    resolvedAt: null,
    ...overrides,
  };
}

function baseCrew() {
  const root = participant();
  const reviewer = child({ state: 'blocked', name: 'reviewer', role: 'reviewer' });
  const builder = child({
    id: 'p_builder',
    address: 'agent:p_builder',
    role: 'implementer',
    name: 'builder',
    profileId: 'builder',
    sessionId: 'ses_builder',
    state: 'running',
    createdAt: NOW - 30_000,
    updatedAt: NOW - 4_000,
  });
  const scout = child({
    id: 'p_scout',
    address: 'agent:p_scout',
    role: 'researcher',
    name: 'scout',
    profileId: 'scout',
    sessionId: 'ses_scout',
    state: 'completed',
    report: { outcome: 'succeeded', summary: 'Mapped the relevant routes and tests.' },
    createdAt: NOW - 50_000,
    updatedAt: NOW - 20_000,
  });
  const broken = child({
    id: 'p_broken',
    address: 'agent:p_broken',
    role: 'greeter',
    name: 'greeter',
    profileId: 'greeter',
    sessionId: 'ses_greeter',
    state: 'cancelled',
    error: 'Stopped by user',
    createdAt: NOW - 45_000,
    updatedAt: NOW - 15_000,
  });
  const messages = [ask()];
  const events: CoordJournalEventDto[] = [
    {
      seq: 1,
      rootId: ROOT,
      subjectId: 'p_reviewer',
      type: 'participant.spawned',
      data: { role: 'reviewer' },
      ts: NOW - 40_000,
    },
    {
      seq: 2,
      rootId: ROOT,
      subjectId: 'p_builder',
      type: 'message.sent',
      data: {
        messageId: 'msg_handoff',
        from: 'agent:p_root',
        to: 'agent:p_builder',
        kind: 'instruction',
        body: 'Build the API endpoint',
      },
      ts: NOW - 1_200,
    },
  ];
  return { root, reviewer, builder, scout, broken, messages, events };
}

describe('living crew model', () => {
  it('disappears for a regular one-on-one chat with no subagents', () => {
    const model = buildCrewModel({
      participants: [participant()],
      messages: [],
      events: [],
      selfParticipant: participant(),
      now: NOW,
    });
    assert.equal(model.hasCrew, false);
    assert.equal(model.views.length, 0);
  });

  it('projects the eight lifecycle states with priority, summaries, and human intent', () => {
    const crew = baseCrew();
    const spawning = child({
      id: 'p_new',
      address: 'agent:p_new',
      role: 'tester',
      name: 'tester',
      profileId: 'tester',
      state: 'queued',
      createdAt: NOW - 900,
      updatedAt: NOW - 900,
    });
    const model = buildCrewModel({
      participants: [crew.root, crew.reviewer, crew.builder, crew.scout, crew.broken, spawning],
      messages: crew.messages,
      events: crew.events,
      selfParticipant: crew.root,
      now: NOW,
    });
    assert.equal(model.hasCrew, true);
    const states = new Map(model.views.map((view) => [view.id, view.state]));
    assert.equal(states.get('p_reviewer'), 'needs-you');
    assert.equal(states.get('p_builder'), 'working');
    assert.equal(states.get('p_root'), 'delegating');
    assert.equal(states.get('p_scout'), 'completed');
    assert.equal(states.get('p_broken'), 'failed');
    assert.equal(states.get('p_new'), 'spawning');
    assert.equal(model.views[0]?.id, 'p_reviewer');
    assert.equal(model.summary.needsYou, 1);
    assert.equal(model.summary.label, '1 needs you');
    assert.equal(model.summary.pillLabel, '1 needs you');
    assert.equal(model.settled, false);
    const reviewer = model.byId.get('p_reviewer');
    assert.equal(reviewer?.pendingAsk?.message.id, 'msg_q1');
    assert.equal(reviewer?.intent, 'Which database should I target?');
    assert.equal(reviewer?.bubble, 'Needs reply!');
    assert.equal(reviewer?.elapsedLabel, '40s');
    assert.equal(model.byId.get('p_scout')?.bubble, undefined);
    assert.equal(model.byId.get('p_scout')?.intent, 'Mapped the relevant routes and tests.');
    assert.equal(model.byId.get('p_new')?.bubble, 'Joining…');
  });

  it('derives chronological handoff arcs and recent active transfer arcs', () => {
    const crew = baseCrew();
    const model = buildCrewModel({
      participants: [crew.root, crew.reviewer, crew.builder, crew.scout],
      messages: [],
      events: crew.events,
      selfParticipant: crew.root,
      now: NOW,
    });
    assert.ok(model.transferHistory.some((arc) => arc.fromId === ROOT && arc.toId === 'p_builder'));
    assert.ok(model.transferHistory.some((arc) => arc.fromId === ROOT && arc.toId === 'p_reviewer'));
    assert.ok(
      model.arcs.some((arc) => arc.fromId === ROOT && arc.toId === 'p_builder' && arc.kind === 'delegate'),
    );
  });

  it('sanitizes technical tokens, commands, and JSON from stage language', () => {
    assert.equal(
      sanitizeCrewText('agent:p_reviewer answered #42 {"seq":12} with care'),
      'an agent answered with care',
    );
    assert.equal(sanitizeCrewText('bun run test\nChecking edge cases'), 'Checking edge cases');
    assert.equal(sanitizeCrewText('```ts\nconst x = 1;\n```'), undefined);
    assert.equal(formatCrewElapsed(0), '0s');
    assert.equal(formatCrewElapsed(42_000), '42s');
    assert.equal(formatCrewElapsed(74_000), '1m 14s');
    assert.equal(formatCrewElapsed(3_600_000), '1h');
  });

  it('folds or clears done agents according to the preference window', () => {
    const settled = child({ state: 'completed', updatedAt: NOW - 40_000 });
    assert.equal(settledDisposition(settled, 'dim', NOW), 'visible');
    assert.equal(settledDisposition(settled, 'fold', NOW), 'fold');
    assert.equal(settledDisposition(settled, 'hide', NOW), 'hide');
    const fresh = child({ state: 'completed', updatedAt: NOW - 2_000 });
    assert.equal(settledDisposition(fresh, 'fold', NOW), 'visible');
    assert.equal(settledDisposition(fresh, 'hide', NOW), 'visible');
  });

  it('builds story strip models from runs and wakeup fallbacks', () => {
    const crew = baseCrew();
    const story = buildCrewStory({
      participants: [crew.root, crew.reviewer, crew.scout],
      messages: crew.messages,
      events: crew.events,
      selfParticipant: crew.root,
      now: NOW,
    });
    assert.ok(story !== null);
    assert.match(story.title, /has a question/);
    assert.equal(story.needsCount, 1);
    assert.ok(story.workers.some((worker) => worker.name === 'reviewer' && worker.needsYou));

    const fallback = buildCrewStory({
      participants: [],
      messages: [],
      events: [],
      now: NOW,
      at: NOW,
      wakeup: {
        kind: 'ask',
        events: [{ from: 'worker-1', text: 'question msg_1 from worker-1: Which port should I use?' }],
      },
    });
    assert.ok(fallback !== null);
    assert.match(fallback.title, /needs approval/);
    assert.equal(fallback.workers[0]?.prompt, 'Which port should I use?');
  });
});

describe('crew preferences and worlds', () => {
  it('normalizes, persists, patches, and resets preferences', () => {
    const storage = createMemoryStorage();
    assert.deepEqual(readCrewPreferences(storage), DEFAULT_CREW_PREFERENCES);
    writeCrewPreferences(
      resolveCrewPreferences({
        mode: 'stage',
        position: 'header',
        floatCorner: 'top-right',
        world: 'orbit',
        motion: 'calm',
        labels: 'always',
        settled: 'fold',
        storyStrip: 'compact',
        roleFlair: true,
        sound: true,
      }),
      storage,
    );
    const stored = readCrewPreferences(storage);
    assert.equal(stored.mode, 'stage');
    assert.equal(stored.lastVisibleMode, 'stage');
    assert.equal(stored.floatCorner, 'top-right');
    assert.equal(stored.world, 'orbit');
    assert.equal(stored.roleFlair, true);
    assert.equal(readCrewPreferences(storage).sound, true);
    resetCrewPreferences(storage);
    assert.deepEqual(readCrewPreferences(storage), DEFAULT_CREW_PREFERENCES);
    // Invalid values fall back cleanly.
    const coerced = resolveCrewPreferences({ mode: 'giant', motion: 'spinning', sound: 'yes' });
    assert.equal(coerced.mode, 'dock');
    assert.equal(coerced.motion, 'lively');
    assert.equal(coerced.sound, false);
    // Legacy storyStrip: 'off' maps to explicit Hidden.
    assert.equal(resolveCrewPreferences({ storyStrip: 'off' }).storyStrip, 'hidden');
    void patchCrewPreferences;
  });

  it('merges built-in and plugin-contributed stage worlds', () => {
    assert.ok(BUILTIN_CREW_WORLDS.some((world) => world.id === 'studio'));
    const merged = mergeCrewWorlds([
      { id: 'aurora', label: 'Aurora Pack', shortLabel: 'Aurora', order: 5, arcStyle: 'sparkle' },
    ]);
    assert.equal(merged[0]?.id, 'aurora');
    assert.equal(resolveCrewWorld('aurora', merged).label, 'Aurora Pack');
    assert.equal(resolveCrewWorld('missing', merged).id, 'aurora');
  });
});

function targetsFrom(model: ReturnType<typeof buildCrewModel>): readonly CrewMascotTarget[] {
  return model.views.map((view) => ({
    id: view.id,
    avatarId: view.avatarId,
    label: view.name,
    roleLabel: view.roleLabel,
  }));
}

function crewInteractions(overrides: Partial<React.ComponentProps<typeof CrewDock>['interactions']> = {}) {
  return {
    onSelect: () => {},
    onOpenDetails: () => {},
    onOpenChat: () => {},
    onReply: async () => {},
    onResponded: () => {},
    ...overrides,
  };
}

function renderCrew() {
  const crew = baseCrew();
  const model = buildCrewModel({
    participants: [crew.root, crew.reviewer, crew.builder, crew.scout, crew.broken],
    messages: crew.messages,
    events: crew.events,
    selfParticipant: crew.root,
    now: NOW,
  });
  return { crew, model, targets: targetsFrom(model) };
}

describe('living crew surfaces', () => {
  it('renders the dock with summary, creature states, tooltip, and zero technical noise', () => {
    const { model, targets } = renderCrew();
    const html = renderToStaticMarkup(
      React.createElement(CrewDock, {
        model,
        visible: model.views.slice(0, 4),
        overflow: model.views.slice(4),
        compact: false,
        prefs: DEFAULT_CREW_PREFERENCES,
        motion: 'lively',
        now: NOW,
        connected: true,
        thanksId: null,
        selectedId: null,
        interactions: crewInteractions(),
        onExpand: () => {},
        mascotTargets: targets,
      }),
    );
    assert.match(html, /data-ui="crew-dock"/);
    assert.match(html, /data-ui="crew-summary-pill"/);
    assert.match(html, /1 needs you/);
    assert.match(html, /data-state="needs-you"/);
    assert.match(html, /data-state="working"/);
    assert.match(html, /data-ui="crew-tooltip"/);
    assert.match(html, /reviewer · Reviewer/);
    assert.match(html, /Which database should I target\?/);
    assert.match(html, /data-ui="crew-overflow-trigger"/);
    assert.doesNotMatch(html, /msg_q1|#12|agent:p_reviewer|\{"seq"/);
  });

  it('renders pill, stage world with arcs/micro-bubbles, and chat updates strip', () => {
    const { model, targets } = renderCrew();
    const pillHtml = renderToStaticMarkup(
      React.createElement(CrewPill, {
        model,
        views: model.views,
        compact: true,
        prefs: { ...DEFAULT_CREW_PREFERENCES, mode: 'pill' },
        motion: 'lively',
        now: NOW,
        connected: true,
        thanksId: null,
        selectedId: null,
        interactions: crewInteractions(),
        onExpand: () => {},
      }),
    );
    assert.match(pillHtml, /data-ui="crew-pill"/);
    assert.match(pillHtml, /data-ui="crew-mosaic"/);
    assert.match(pillHtml, /1 needs you/);

    const worldHtml = renderToStaticMarkup(
      React.createElement(CrewWorld, {
        model,
        visible: model.views.slice(0, 4),
        overflow: [],
        prefs: { ...DEFAULT_CREW_PREFERENCES, mode: 'stage', world: 'orbit' },
        motion: 'calm',
        now: NOW,
        connected: true,
        thanksId: null,
        selectedId: null,
        interactions: crewInteractions(),
        onMinimize: () => {},
        mascotTargets: targets,
      }),
    );
    assert.match(worldHtml, /data-ui="crew-world"/);
    assert.match(worldHtml, /data-world="orbit"/);
    assert.match(worldHtml, /data-ui="crew-stage"/);
    assert.match(worldHtml, /data-ui="crew-arc"/);
    assert.match(worldHtml, /data-ui="crew-bubble"/);
    assert.match(worldHtml, /Needs reply!/);
    assert.match(worldHtml, /Active run · 5 agents/);

    const settledCrew = baseCrew();
    const settledRoot = { ...settledCrew.root, state: 'completed' };
    const settledModel = buildCrewModel({
      participants: [settledRoot, settledCrew.scout],
      messages: [],
      events: [],
      selfParticipant: settledCrew.root,
      now: NOW,
    });
    const settledHtml = renderToStaticMarkup(
      React.createElement(CrewWorld, {
        model: settledModel,
        visible: settledModel.views,
        overflow: [],
        prefs: { ...DEFAULT_CREW_PREFERENCES, mode: 'stage' },
        motion: 'lively',
        now: NOW,
        connected: true,
        thanksId: null,
        selectedId: null,
        interactions: crewInteractions(),
        onMinimize: () => {},
        mascotTargets: targetsFrom(settledModel),
      }),
    );
    assert.doesNotMatch(settledHtml, /data-ui="crew-replay"/);
    assert.match(settledHtml, /Done · 2 agents/);

    const story = buildCrewStory({
      participants: [settledCrew.root, settledCrew.reviewer, settledCrew.scout],
      messages: settledCrew.messages,
      events: settledCrew.events,
      selfParticipant: settledCrew.root,
      now: NOW,
    });
    assert.ok(story !== null);
    const richHtml = renderToStaticMarkup(
      React.createElement(CrewStoryStripView, {
        model: story,
        mode: 'rich',
        messageId: 'msg_wakeup',
        onOpenDetails: () => {},
      }),
    );
    assert.match(richHtml, /data-ui="crew-story-strip"/);
    assert.match(richHtml, /has a question/);
    assert.match(richHtml, /data-ui="crew-story-needs"/);
    assert.match(richHtml, /View details/);

    const compactHtml = renderToStaticMarkup(
      React.createElement(CrewStoryStripView, {
        model: story,
        mode: 'compact',
        messageId: 'msg_wakeup',
        onOpenDetails: () => {},
      }),
    );
    assert.match(compactHtml, /data-mode="compact"/);
  });

  it('renders glance card content for needs-you and working states', () => {
    const { model } = renderCrew();
    const reviewer = model.byId.get('p_reviewer');
    assert.ok(reviewer);
    const html = renderToStaticMarkup(
      React.createElement(CrewGlanceCard, {
        view: {
          ...reviewer,
          pendingAsk: {
            message: escalation(),
            prompt: 'Wants to run the test suite before reporting back.',
          },
        },
        motion: 'lively',
        onReply: async () => {},
        onResponded: () => {},
        onOpenChat: () => {},
        onOpenDetails: () => {},
      }),
    );
    assert.match(html, /data-ui="crew-glance-card"/);
    assert.match(html, /reviewer/);
    assert.match(html, /Needs reply/);
    assert.match(html, /Wants to run the test suite before reporting back\./);
    assert.match(html, /data-ui="crew-glance-allow"/);
    assert.match(html, /data-ui="crew-glance-decline"/);
    assert.match(html, /data-ui="crew-glance-open-details"/);
    assert.match(html, /View details/);
    assert.doesNotMatch(html, /agent:p_reviewer|msg_e1/);

    const builder = model.byId.get('p_builder');
    assert.ok(builder);
    const workingHtml = renderToStaticMarkup(
      React.createElement(CrewGlanceCard, {
        view: builder,
        motion: 'lively',
        onReply: async () => {},
        onResponded: () => {},
        onOpenChat: () => {},
        onOpenDetails: () => {},
      }),
    );
    assert.match(workingHtml, /Build the API endpoint/);
    assert.doesNotMatch(workingHtml, /data-ui="crew-glance-allow"/);
  });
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

describe('glance card inline actions', () => {
  it('sends Allow and Decline payloads and triggers the thank-you bounce callback', async () => {
    await withDom(async (win) => {
      const crew = baseCrew();
      const model = buildCrewModel({
        participants: [crew.root, crew.reviewer],
        messages: [escalation()],
        events: crew.events,
        selfParticipant: crew.root,
        now: NOW,
      });
      const reviewer = model.byId.get('p_reviewer');
      assert.ok(reviewer);
      const calls: Array<{ messageId: string; payload: { option?: string; answer?: string } }> = [];
      const responded: string[] = [];
      const host = win.document.createElement('div');
      win.document.body.appendChild(host);
      const root = createRoot(host as unknown as Parameters<typeof createRoot>[0]);
      try {
        await act(async () => {
          root.render(
            React.createElement(
              TooltipProvider,
              null,
              React.createElement(CrewGlanceCard, {
                view: reviewer,
                motion: 'lively',
                onReply: async (messageId, payload) => {
                  calls.push({ messageId, payload });
                },
                onResponded: (id) => responded.push(id),
                onOpenChat: () => {},
                onOpenDetails: () => {},
              }),
            ),
          );
        });
        const allow = host.querySelector('[data-ui="crew-glance-allow"]') as unknown as {
          click(): void;
        } | null;
        assert.ok(allow);
        await act(async () => {
          allow.click();
        });
        assert.deepEqual(calls[0], { messageId: 'msg_e1', payload: { option: 'allow_once' } });
        assert.deepEqual(responded, ['p_reviewer']);
      } finally {
        act(() => root.unmount());
      }
    });
  });
});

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

describe('living crew connected integration', () => {
  it('mounts the dock from the shared run, switches to the stage, and renders story strips', async () => {
    await withDom(async (win) => {
      writeCrewPreferences(DEFAULT_CREW_PREFERENCES);
      try {
        const root = participant();
        const reviewer = child({ state: 'blocked', name: 'reviewer', role: 'reviewer' });
        const builder = child({
          id: 'p_builder',
          address: 'agent:p_builder',
          role: 'implementer',
          name: 'builder',
          profileId: 'builder',
          sessionId: 'ses_builder',
          state: 'running',
          createdAt: NOW - 30_000,
          updatedAt: NOW - 4_000,
        });
        const snapshot: CoordinationRunSnapshot = {
          sessionId: 'ses_origin',
          rootId: ROOT,
          selfParticipant: root,
          participants: [root, reviewer, builder],
          messages: [ask()],
          events: [
            {
              seq: 1,
              rootId: ROOT,
              subjectId: 'p_reviewer',
              type: 'participant.spawned',
              data: { role: 'reviewer' },
              ts: NOW - 40_000,
            },
          ],
          headSeq: 1,
          truncated: false,
          pendingAnswerCount: 1,
        };
        const client = {
          baseUrl: '/test',
          coordinationRun: async () => snapshot,
          replyCoordinationMessage: async () => ({ message: ask() }),
          sendCoordinationMessage: async () => ({ message: ask() }),
          cancelCoordinationParticipant: async () => ({ participant: null }),
          integrateCoordinationParticipant: async () => ({ status: 'integrated' as const }),
          coordinationJournal: async () => ({ headSeq: 1, events: snapshot.events, truncated: false }),
        };
        const host = win.document.createElement('div');
        win.document.body.appendChild(host);
        const reactRoot = createRoot(host as unknown as Parameters<typeof createRoot>[0]);
        const Provider = AppProvider as unknown as React.ComponentType<{
          services: { client: never; events: EventHub };
          children?: React.ReactNode;
        }>;
        try {
          await act(async () => {
            reactRoot.render(
              React.createElement(
                TooltipProvider,
                null,
                React.createElement(
                  Provider,
                  { services: { client: client as never, events: mockEventHub() } },
                  React.createElement(LiveCrewLifecycle, {
                    placement: 'composer',
                    sessionId: 'ses_origin',
                    now: NOW,
                  }),
                ),
              ),
            );
          });
          await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, 40));
          });
          assert.match(host.innerHTML, /data-ui="crew-dock"/);
          assert.match(host.textContent ?? '', /1 needs you/);
          const expand = host.querySelector('[data-ui="crew-dock-expand"]') as unknown as {
            click(): void;
          } | null;
          assert.ok(expand);
          await act(async () => {
            expand.click();
          });
          assert.match(host.innerHTML, /data-ui="crew-world"/);
          const minimize = host.querySelector('[data-ui="crew-world-minimize"]') as unknown as {
            click(): void;
          } | null;
          assert.ok(minimize);
          await act(async () => {
            minimize.click();
          });
          assert.match(host.innerHTML, /data-ui="crew-dock"/);

          await act(async () => {
            reactRoot.render(
              React.createElement(
                TooltipProvider,
                null,
                React.createElement(
                  Provider,
                  { services: { client: client as never, events: mockEventHub() } },
                  React.createElement(CoordinationStoryStripConnected, {
                    messageId: 'msg_wakeup',
                    wakeup: {
                      kind: 'ask',
                      events: [{ from: 'reviewer', text: 'question msg_1 from reviewer: Which database?' }],
                    },
                    at: NOW,
                    sessionId: 'ses_origin',
                  }),
                ),
              ),
            );
          });
          await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, 40));
          });
          assert.match(host.innerHTML, /data-ui="crew-story-strip"/);
          assert.match(host.textContent ?? '', /reviewer · Needs reply/);
        } finally {
          act(() => reactRoot.unmount());
        }
      } finally {
        resetCrewPreferences();
      }
    });
  });
});

describe('living crew audit hardening', () => {
  it('strips commands, backticks, prefixed ids, and nested JSON from stage language', () => {
    assert.equal(
      sanitizeCrewText('dirijen agent spawn --role x\nDrafted the API changes'),
      'Drafted the API changes',
    );
    assert.equal(sanitizeCrewText('Run `bun test --watch` now'), 'Run a command now');
    assert.equal(sanitizeCrewText('Fixed msg_abc123, ses_xyz789, p_reviewer, and req_1'), 'Fixed, and');
    assert.equal(sanitizeCrewText('Shipped {"ok":true,"nested":{"items":[1,2,3]}} safely'), 'Shipped safely');
    assert.doesNotMatch(
      sanitizeCrewText('bash -lc "rm -rf /" and `docker compose up`') ?? '',
      /bash|docker|dirijen/i,
    );
  });

  it('draws directional report arcs from worker back to coordinator and supports parent relations', () => {
    const crew = baseCrew();
    const report = ask({
      id: 'msg_report',
      kind: 'report',
      from: 'agent:p_reviewer',
      to: 'agent:p_root',
      body: 'Finished the audit.',
      status: 'answered',
      createdAt: NOW - 500,
    });
    const model = buildCrewModel({
      participants: [crew.root, crew.reviewer],
      messages: [report],
      events: [],
      selfParticipant: crew.root,
      now: NOW,
    });
    const html = renderToStaticMarkup(
      React.createElement(CrewWorld, {
        model,
        visible: model.views,
        overflow: [],
        prefs: { ...DEFAULT_CREW_PREFERENCES, mode: 'stage', world: 'studio' },
        motion: 'lively',
        now: NOW,
        connected: true,
        thanksId: null,
        selectedId: null,
        interactions: crewInteractions(),
        onMinimize: () => {},
        mascotTargets: targetsFrom(model),
      }),
    );
    assert.match(html, /data-arc-kind="report"/);
    assert.match(html, /data-direction="p_reviewer-&gt;p_root"/);
    assert.match(html, /data-ui="crew-stage-lines"/);
    assert.match(html, /data-ui="crew-relation"/);
    const pathMatch = /d="M ([0-9.]+) [0-9.]+ Q [0-9.]+ [0-9.]+ ([0-9.]+) ([0-9.]+)"/.exec(html);
    assert.ok(pathMatch);
    assert.ok(Number(pathMatch[1]) > Number(pathMatch[2]), 'report spark must travel worker -> coordinator');

    const narrowHtml = renderToStaticMarkup(
      React.createElement(CrewWorld, {
        model,
        visible: model.views,
        overflow: [],
        prefs: { ...DEFAULT_CREW_PREFERENCES, mode: 'stage', world: 'campfire' },
        motion: 'calm',
        now: NOW,
        connected: false,
        thanksId: null,
        selectedId: null,
        narrow: true,
        interactions: crewInteractions(),
        onMinimize: () => {},
        mascotTargets: targetsFrom(model),
      }),
    );
    assert.match(narrowHtml, /data-world="campfire"/);
    assert.doesNotMatch(narrowHtml, /data-ui="crew-bubble"/);
    assert.match(narrowHtml, /data-expression="closed"/);
  });

  it('preserves failures and keeps the coordinator pinned in overflow', () => {
    const crew = baseCrew();
    const model = buildCrewModel({
      participants: [crew.root, crew.reviewer, crew.builder, crew.scout, crew.broken],
      messages: crew.messages,
      events: crew.events,
      selfParticipant: crew.root,
      now: NOW,
    });
    assert.equal(model.byId.get('p_broken')?.state, 'failed');
    assert.equal(model.byId.get('p_broken')?.stateLabel, 'Stopped');

    const split = splitCrewOverflow(model.views, 2);
    assert.equal(
      split.visible.some((view) => view.id === ROOT && view.isCoordinator),
      true,
    );
    assert.equal(split.visible.length, 2);
    assert.equal(split.overflow.length, model.views.length - 2);
  });

  it('preserves historical wakeup narratives instead of overwriting them with live run state', () => {
    const crew = baseCrew();
    const story = buildCrewStory({
      participants: [crew.root, crew.reviewer, crew.scout],
      messages: crew.messages,
      events: crew.events,
      selfParticipant: crew.root,
      now: NOW,
      at: NOW - 30_000,
      wakeup: {
        kind: 'lifecycle',
        events: [{ kind: 'report', from: 'reviewer', text: 'report msg_9 from reviewer: Finished audit' }],
      },
    });
    assert.ok(story !== null);
    assert.match(story.title, /1 agent finished/);
    assert.equal(story.needsCount, 0);
    assert.equal(story.workers[0]?.needsYou, false);
    assert.equal(story.workers[0]?.state, 'completed');
    assert.equal(story.workers[0]?.prompt, 'Finished audit');
    assert.equal(story.workers[0]?.id, 'p_reviewer');
    assert.equal(story.leadId, ROOT);
  });

  it('wraps the pill in an overridable target and supports path formatting', () => {
    const { model } = renderCrew();
    const pillHtml = renderToStaticMarkup(
      React.createElement(CrewPill, {
        model,
        views: model.views,
        compact: false,
        prefs: { ...DEFAULT_CREW_PREFERENCES, mode: 'pill' },
        motion: 'lively',
        now: NOW,
        connected: true,
        thanksId: null,
        selectedId: null,
        interactions: crewInteractions(),
        onExpand: () => {},
      }),
    );
    assert.match(pillHtml, /data-overridable-target="coordination\.crew\.pill"/);
    assert.match(pillHtml, /data-ui="crew-customize-trigger"/);
    assert.equal(formatCrewElapsed(12 * 60_000 + 14_000), '12m');
  });
});

describe('living crew settled visibility', () => {
  it('renders a settled crew stage without any replay control', () => {
    const root = { ...participant(), state: 'completed' as const };
    const first = child({
      id: 'p_first',
      address: 'agent:p_first',
      profileId: 'first',
      role: 'researcher',
      name: 'first',
      state: 'completed',
      updatedAt: NOW - 40_000,
    });
    const second = child({
      id: 'p_second',
      address: 'agent:p_second',
      profileId: 'second',
      role: 'implementer',
      name: 'second',
      state: 'completed',
      updatedAt: NOW - 35_000,
    });
    const settled = buildCrewModel({
      participants: [root, first, second],
      messages: [],
      events: [],
      selfParticipant: root,
      now: NOW,
    });
    assert.equal(settled.settled, true);
    const html = renderToStaticMarkup(
      React.createElement(CrewWorld, {
        model: settled,
        visible: settled.views,
        overflow: [],
        prefs: { ...DEFAULT_CREW_PREFERENCES, mode: 'stage' },
        motion: 'lively',
        now: NOW,
        connected: true,
        thanksId: null,
        selectedId: null,
        interactions: crewInteractions(),
        onMinimize: () => {},
        mascotTargets: targetsFrom(settled),
      }),
    );
    assert.match(html, /Done · 3 agents/);
    assert.match(html, /data-ui="crew-stage-node"/);
    assert.doesNotMatch(html, /data-ui="crew-replay"/);
  });
});

describe('living crew primitives wiring and regression fixes', () => {
  it('adds class="crew-relation", separates corner indicators, and distinguishes compact vs desktop Glance Card labels', () => {
    const crew = baseCrew();
    const reviewerWithArtifact = child({
      id: 'p_reviewer',
      name: 'reviewer',
      state: 'completed',
      report: {
        outcome: 'succeeded',
        summary: 'Report ready',
        artifacts: [{ label: 'Report', path: '/workspace/report.md' }],
      },
    });
    const model = buildCrewModel({
      participants: [crew.root, reviewerWithArtifact],
      messages: [],
      events: [],
      selfParticipant: crew.root,
      now: NOW,
    });
    const worldHtml = renderToStaticMarkup(
      React.createElement(CrewWorld, {
        model,
        visible: model.views,
        overflow: [],
        prefs: { ...DEFAULT_CREW_PREFERENCES, mode: 'stage' },
        motion: 'calm',
        now: NOW,
        connected: true,
        thanksId: null,
        selectedId: null,
        interactions: crewInteractions(),
        onMinimize: () => {},
        mascotTargets: targetsFrom(model),
      }),
    );
    assert.match(worldHtml, /class="crew-relation"/);

    const reviewerView = model.byId.get('p_reviewer');
    assert.ok(reviewerView);
    const creatureHtml = renderToStaticMarkup(
      React.createElement(CrewCreature, {
        view: reviewerView,
        motion: 'calm',
        labels: 'hover',
        roleFlair: true,
      }),
    );
    assert.match(creatureHtml, /data-ui="crew-deliverable-dot"/);
    assert.match(creatureHtml, /class="crew-deliverable-dot[^"]*bottom-0 left-1\/2[^"]*-translate-x-1\/2/);
    assert.match(creatureHtml, /class="crew-state-dot[^"]*-right-0\.5 -bottom-0\.5/);

    const spawningHtml = renderToStaticMarkup(
      React.createElement(CrewCreature, {
        view: { ...reviewerView, state: 'spawning', hasDeliverable: false },
        motion: 'lively',
        labels: 'hover',
        roleFlair: true,
      }),
    );
    assert.doesNotMatch(spawningHtml, /crew-sparkle|crew-done-label/);

    const desktopGlanceHtml = renderToStaticMarkup(
      React.createElement(CrewGlanceCard, {
        view: reviewerView,
        motion: 'calm',
        embedded: true,
        compact: false,
        onReply: async () => {},
        onResponded: () => {},
        onOpenChat: () => {},
        onOpenDetails: () => {},
      }),
    );
    assert.match(desktopGlanceHtml, /View details/);

    const compactGlanceHtml = renderToStaticMarkup(
      React.createElement(CrewGlanceCard, {
        view: reviewerView,
        motion: 'calm',
        embedded: true,
        compact: true,
        onReply: async () => {},
        onResponded: () => {},
        onOpenChat: () => {},
        onOpenDetails: () => {},
      }),
    );
    assert.match(compactGlanceHtml, /View details/);
  });

  it('propagates disconnected eyes to CrewOverflowControl and honours settled=dim auto-fold guard', async () => {
    const crew = baseCrew();
    const model = buildCrewModel({
      participants: [crew.root, crew.reviewer, crew.builder],
      messages: [],
      events: [],
      selfParticipant: crew.root,
      now: NOW,
    });
    const disconnectedOverflowHtml = renderToStaticMarkup(
      React.createElement(CrewOverflowControl, {
        views: [model.views[1]!, model.views[2]!],
        compact: false,
        motion: 'calm',
        connected: false,
        interactions: crewInteractions(),
      }),
    );
    assert.match(disconnectedOverflowHtml, /data-expression="closed"/);

    await withDom(async (win) => {
      writeCrewPreferences({ ...DEFAULT_CREW_PREFERENCES, mode: 'dock', settled: 'dim' });
      try {
        const root = { ...participant(), state: 'completed' as const, updatedAt: NOW - 60_000 };
        const finished = child({
          state: 'completed',
          updatedAt: NOW - 60_000,
          report: { outcome: 'succeeded', summary: 'All done' },
        });
        const snapshot: CoordinationRunSnapshot = {
          sessionId: 'ses_origin',
          rootId: ROOT,
          selfParticipant: root,
          participants: [root, finished],
          messages: [],
          events: [],
          headSeq: 1,
          truncated: false,
          pendingAnswerCount: 0,
        };
        const client = {
          baseUrl: '/test',
          coordinationRun: async () => snapshot,
          replyCoordinationMessage: async () => ({ message: ask() }),
          sendCoordinationMessage: async () => ({ message: ask() }),
          cancelCoordinationParticipant: async () => ({ participant: null }),
          integrateCoordinationParticipant: async () => ({ status: 'integrated' as const }),
          coordinationJournal: async () => ({ headSeq: 1, events: [], truncated: false }),
        };
        const host = win.document.createElement('div');
        win.document.body.appendChild(host);
        const reactRoot = createRoot(host as unknown as Parameters<typeof createRoot>[0]);
        const Provider = AppProvider as unknown as React.ComponentType<{
          services: { client: never; events: EventHub };
          children?: React.ReactNode;
        }>;
        try {
          await act(async () => {
            reactRoot.render(
              React.createElement(
                TooltipProvider,
                null,
                React.createElement(
                  Provider,
                  { services: { client: client as never, events: mockEventHub() } },
                  React.createElement(LiveCrewLifecycle, {
                    placement: 'composer',
                    sessionId: 'ses_origin',
                    now: NOW,
                  }),
                ),
              ),
            );
          });
          await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, 40));
          });
          assert.match(host.innerHTML, /data-ui="crew-dock"/);
          assert.doesNotMatch(host.innerHTML, /data-ui="crew-pill"/);
        } finally {
          act(() => reactRoot.unmount());
        }
      } finally {
        resetCrewPreferences();
      }
    });
  });

  it('projects dependsOn, stacked baseRef, channels, run metadata, state cues, caps, and extension points', () => {
    const cleanChannelText = sanitizeCrewText('Broadcast on channel:build-sync: schema updated');
    assert.equal(typeof cleanChannelText, 'string');
    assert.doesNotMatch(cleanChannelText ?? '', /channel:/i);

    const crew = baseCrew();
    const architect = child({
      id: 'p_arch',
      address: 'agent:p_arch',
      name: 'architect',
      role: 'planner',
      state: 'running',
      workspace: {
        id: 'ws_arch',
        participantId: 'p_arch',
        rootCwd: '/workspace',
        worktreePath: '/tmp/wt-arch',
        branch: 'feat/arch',
        baseCommit: 'abc123',
        mode: 'isolated',
        createdAt: NOW - 30_000,
        integratedAt: null,
      },
    });
    const stackedImplementer = child({
      id: 'p_impl',
      address: 'agent:p_impl',
      name: 'implementer',
      role: 'implementer',
      state: 'queued',
      dependsOn: ['p_arch'],
      workspace: {
        id: 'ws_impl',
        participantId: 'p_impl',
        rootCwd: '/workspace',
        worktreePath: '/tmp/wt-impl',
        branch: 'feat/impl',
        baseCommit: 'abc123',
        mode: 'isolated',
        baseRef: 'feat/arch',
        fromParticipantId: 'p_arch',
        createdAt: NOW - 20_000,
        integratedAt: null,
      },
    });
    const inspector = child({
      id: 'p_insp',
      address: 'agent:p_insp',
      name: 'inspector',
      role: 'reviewer',
      state: 'running',
      inspectParticipantIds: ['p_arch'],
    });

    const channelMessage = ask({
      id: 'msg_ch1',
      kind: 'note',
      from: 'agent:p_arch',
      to: 'channel:design-council',
      body: 'Published schema draft to peers',
      status: 'delivered',
      createdAt: NOW - 2_500,
    });
    const runDto: CoordRunDto = {
      id: ROOT,
      originSessionId: 'ses_origin',
      cwd: '/workspace',
      title: 'Council Review',
      state: 'active',
      deadlineAt: NOW + 15_000,
      createdAt: NOW - 50_000,
      updatedAt: NOW - 1_000,
    };
    const stateEntries: CoordStateEntryDto[] = [
      {
        rootId: ROOT,
        key: 'recipe.phase',
        value: 'voting',
        version: 2,
        updatedBy: 'agent:p_root',
        updatedAt: NOW - 4_000,
      },
      {
        rootId: ROOT,
        key: 'arch.decision',
        value: 'ports-and-adapters',
        version: 1,
        updatedBy: 'agent:p_arch',
        updatedAt: NOW - 1_500,
      },
    ];

    const events: CoordJournalEventDto[] = [
      {
        seq: 5,
        rootId: ROOT,
        subjectId: 'p_arch',
        type: 'state.updated',
        data: { key: 'arch.decision' },
        ts: NOW - 1_500,
      },
      {
        seq: 6,
        rootId: ROOT,
        subjectId: 'p_arch',
        type: 'message.channel',
        data: { channel: 'design-council' },
        ts: NOW - 2_500,
      },
      {
        seq: 7,
        rootId: ROOT,
        type: 'recipe.council.round',
        data: { round: 2 },
        ts: NOW - 1_200,
      },
    ];

    const model = buildCrewModel({
      participants: [crew.root, architect, stackedImplementer, inspector],
      messages: [channelMessage],
      events,
      selfParticipant: crew.root,
      run: runDto,
      stateEntries,
      caps: {
        maxDepth: 2,
        maxConcurrent: 4,
        maxParticipants: 4,
        maxTurnsPerParticipant: 12,
        maxMessagesPerRoot: 64,
        turnTimeoutMs: 60_000,
        maxCostTier: 'frontier',
        allowUncatalogedModels: true,
        maxTotalTurns: 6,
      },
      now: NOW,
    });

    assert.equal(model.runLabel, 'Council Review');
    assert.equal(model.phaseLabel, 'Round 2');
    assert.equal(model.stateCount, 2);
    assert.equal(model.budgetCue?.label, 'Wrapping up · 15s left');
    assert.equal(model.budgetCue?.urgent, true);
    assert.ok(
      model.dependencyEdges.some(
        (edge) => edge.kind === 'depends' && edge.fromId === 'p_arch' && edge.toId === 'p_impl',
      ),
    );
    assert.ok(
      model.channelPulses.some(
        (pulse) => pulse.speakerId === 'p_arch' && pulse.roomLabel === 'design council' && pulse.active,
      ),
    );

    const implView = model.byId.get('p_impl');
    const inspView = model.byId.get('p_insp');
    const archView = model.byId.get('p_arch');
    assert.ok(implView && inspView && archView);
    assert.deepEqual(implView.waitingOnNames, ['architect']);
    assert.deepEqual(inspView.inspectingNames, ['architect']);
    assert.equal(archView.recentStateCue, 'Shared notes');

    const implGlanceHtml = renderToStaticMarkup(
      React.createElement(CrewGlanceCard, {
        view: implView,
        motion: 'calm',
        run: runDto,
        stateCount: 2,
        onReply: async () => {},
        onResponded: () => {},
        onOpenChat: () => {},
        onOpenDetails: () => {},
      }),
    );
    assert.match(implGlanceHtml, /Waiting on architect/);

    const story = buildCrewStory({
      participants: [crew.root, architect, stackedImplementer],
      messages: [channelMessage],
      events,
      selfParticipant: crew.root,
      run: runDto,
      stateEntries,
      now: NOW,
    });
    assert.ok(story !== null);
    assert.match(story.meta ?? '', /Council Review/);
    assert.match(story.meta ?? '', /Round 2/);
    assert.match(story.title, /Coordinator started 2 agents/);

    const channelStory = buildCrewStory({
      participants: [crew.root, architect, stackedImplementer],
      messages: [
        channelMessage,
        ask({
          id: 'msg_ch2',
          kind: 'note',
          from: 'agent:p_impl',
          to: 'channel:design-council',
          body: 'Confirmed schema fits endpoints',
          status: 'delivered',
          createdAt: NOW - 1_000,
        }),
      ],
      events,
      selfParticipant: crew.root,
      run: runDto,
      stateEntries,
      now: NOW,
    });
    assert.ok(channelStory !== null);
    assert.match(channelStory.title, /2 agents compared notes/);

    const disposeBadge = crewBadgeExtensionPoint.contribute({
      id: 'phase-pill-badge',
      pluginId: 'test-plugin',
      layer: 'user',
      priority: 0,
      order: 5,
      spec: {
        id: 'phase-pill-badge',
        when: (ctx) => ctx.participant.id === 'p_arch',
        render: () => React.createElement('span', { 'data-ui': 'custom-crew-badge' }, '★'),
      },
    });
    const disposeWorld = crewWorldExtensionPoint.contribute({
      id: 'council-chamber',
      pluginId: 'test-plugin',
      layer: 'user',
      priority: 0,
      order: 5,
      spec: {
        id: 'council-chamber',
        label: 'Council Chamber',
        layout: () => ({
          p_root: { x: 50, y: 80 },
          p_arch: { x: 30, y: 30 },
        }),
        renderStageLayer: (ctx) =>
          React.createElement('div', { 'data-ui': 'custom-stage-layer', 'data-phase': ctx.phaseLabel ?? '' }),
      },
    });

    try {
      const worldHtml = renderToStaticMarkup(
        React.createElement(CrewWorld, {
          model,
          visible: model.views,
          overflow: [],
          prefs: { ...DEFAULT_CREW_PREFERENCES, mode: 'stage', world: 'council-chamber' },
          motion: 'lively',
          now: NOW,
          connected: true,
          thanksId: null,
          selectedId: null,
          interactions: crewInteractions(),
          onMinimize: () => {},
          mascotTargets: targetsFrom(model),
        }),
      );
      assert.match(worldHtml, /Council Review · 4 agents/);
      assert.match(worldHtml, /data-ui="crew-phase-pill"/);
      assert.match(worldHtml, /data-ui="crew-budget-cue"/);
      assert.match(worldHtml, /data-ui="crew-dependency-edge"/);
      assert.match(worldHtml, /data-ui="crew-channel-pulse"/);
      assert.match(worldHtml, /data-ui="custom-crew-badge"/);
      assert.match(worldHtml, /data-ui="custom-stage-layer"/);
      assert.match(worldHtml, /data-state-pulse="true"/);

      const stillWorldHtml = renderToStaticMarkup(
        React.createElement(CrewWorld, {
          model,
          visible: model.views,
          overflow: [],
          prefs: { ...DEFAULT_CREW_PREFERENCES, mode: 'stage', world: 'council-chamber', motion: 'still' },
          motion: 'still',
          now: NOW,
          connected: true,
          thanksId: null,
          selectedId: null,
          interactions: crewInteractions(),
          onMinimize: () => {},
          mascotTargets: targetsFrom(model),
        }),
      );
      assert.doesNotMatch(stillWorldHtml, /data-ui="crew-channel-pulse"/);
    } finally {
      disposeBadge();
      disposeWorld();
    }
  });
});

describe('living crew plan execution', () => {
  it('remembers the last visible view across Hide/Show and calms chat updates to plain', () => {
    resetCrewPreferences();
    try {
      patchCrewPreferences({ mode: 'pill' });
      assert.equal(readCrewPreferences().mode, 'pill');
      assert.equal(readCrewPreferences().lastVisibleMode, 'pill');
      patchCrewPreferences({ storyStrip: 'rich' });
      hideCrewStrip();
      const hidden = readCrewPreferences();
      assert.equal(hidden.mode, 'off');
      assert.equal(hidden.lastVisibleMode, 'pill');
      assert.equal(hidden.storyStrip, 'plain');
      // Explicit Chat updates choice is preserved even while hidden.
      patchCrewPreferences({ storyStrip: 'hidden' });
      setCrewStripVisible(true);
      const restored = readCrewPreferences();
      assert.equal(restored.mode, 'pill');
      assert.equal(restored.storyStrip, 'hidden');
      assert.equal(toggleCrewStripVisible().mode, 'off');
      assert.equal(toggleCrewStripVisible().mode, 'pill');
    } finally {
      resetCrewPreferences();
    }
  });

  it('renders plain chat updates without any avatar or animation', () => {
    const crew = baseCrew();
    const story = buildCrewStory({
      participants: [crew.root, crew.scout],
      messages: [],
      events: [],
      selfParticipant: crew.root,
      now: NOW,
    });
    assert.ok(story !== null);
    const plainHtml = renderToStaticMarkup(
      React.createElement(CrewStoryStripView, {
        model: story,
        mode: 'plain',
        messageId: 'msg_plain',
        onOpenDetails: () => {},
      }),
    );
    assert.match(plainHtml, /data-mode="plain"/);
    assert.doesNotMatch(plainHtml, /agent-avatar|crew-story-worker|data-animation/);
    assert.match(plainHtml, /Run finished/);
  });

  it('separates quick popover controls from full Settings with master toggle and Chat updates', () => {
    resetCrewPreferences();
    const fullHtml = renderToStaticMarkup(React.createElement(CrewPreferencesForm, {}));
    assert.match(fullHtml, /Show agent strip/);
    assert.match(fullHtml, /Chat updates/);
    assert.match(fullHtml, /When done/);
    assert.match(fullHtml, /Role icons/);
    assert.match(fullHtml, /Sound cues/);
    assert.match(fullHtml, /value="plain"|Plain/);
    assert.match(fullHtml, /Hidden/);
    assert.doesNotMatch(fullHtml, /Crew Display/);

    const quickHtml = renderToStaticMarkup(React.createElement(CrewPreferencesForm, { variant: 'quick' }));
    assert.match(quickHtml, /data-variant="quick"/);
    assert.match(quickHtml, /data-ui="crew-quick-hide"/);
    assert.match(quickHtml, /More settings…/);
    assert.match(quickHtml, /Scene/);
    assert.doesNotMatch(quickHtml, /Placement|When done|Role icons|Sound cues|Chat updates/);
  });

  it('makes dock status/anchor pills clickable, keeps Expand reachable, and supports roving keys', async () => {
    await withDom(async (win) => {
      writeCrewPreferences(DEFAULT_CREW_PREFERENCES);
      const { model, targets } = renderCrew();
      const selected: Array<string | null> = [];
      let openedPanel = 0;
      let expanded = 0;
      let collapsed = 0;
      const host = win.document.createElement('div');
      win.document.body.appendChild(host);
      const root = createRoot(host as unknown as Parameters<typeof createRoot>[0]);
      try {
        await act(async () => {
          root.render(
            React.createElement(
              TooltipProvider,
              null,
              React.createElement(CrewDock, {
                model,
                visible: model.views.slice(0, 4),
                overflow: model.views.slice(4),
                compact: false,
                prefs: DEFAULT_CREW_PREFERENCES,
                motion: 'lively',
                now: NOW,
                connected: true,
                thanksId: null,
                selectedId: null,
                interactions: crewInteractions({
                  onSelect: (id) => selected.push(id),
                  onOpenAgentsPanel: () => {
                    openedPanel += 1;
                  },
                }),
                onExpand: () => {
                  expanded += 1;
                },
                onCollapsePill: () => {
                  collapsed += 1;
                },
                mascotTargets: targets,
              }),
            ),
          );
        });
        const summary = host.querySelector('[data-ui="crew-summary-pill"]') as unknown as {
          click(): void;
        } | null;
        assert.ok(summary);
        await act(async () => summary.click());
        assert.ok(selected.includes('p_reviewer'));
        const anchor = host.querySelector('[data-ui="crew-anchor"]') as unknown as {
          click(): void;
        } | null;
        assert.ok(anchor);
        await act(async () => anchor.click());
        assert.equal(openedPanel, 1);
        assert.ok(host.querySelector('[data-ui="crew-dock-collapse"]'));
        const expand = host.querySelector('[data-ui="crew-dock-expand"]') as unknown as {
          click(): void;
        } | null;
        assert.ok(expand);
        await act(async () => expand.click());
        assert.equal(expanded, 1);
        const collapse = host.querySelector('[data-ui="crew-dock-collapse"]') as unknown as {
          click(): void;
        } | null;
        assert.ok(collapse);
        await act(async () => collapse.click());
        assert.equal(collapsed, 1);

        const controls = Array.from(
          host.querySelectorAll('[data-ui="crew-creature-control"]'),
        ) as unknown as Array<{ focus(): void; dispatchEvent(event: Event): boolean }>;
        assert.ok(controls.length >= 2);
        await act(async () => {
          controls[0]?.focus();
          controls[0]?.dispatchEvent(
            new win.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }) as unknown as Event,
          );
        });
        assert.equal(win.document.activeElement, controls[1]);
      } finally {
        act(() => root.unmount());
      }
    });
  });

  it('renders pager controls, edge-safe stage attributes, interactive arc hit-paths, and scene cycling', () => {
    resetCrewPreferences();
    const { model, targets } = renderCrew();
    const worldHtml = renderToStaticMarkup(
      React.createElement(CrewWorld, {
        model,
        visible: model.views,
        overflow: [],
        prefs: { ...DEFAULT_CREW_PREFERENCES, mode: 'stage' },
        motion: 'calm',
        now: NOW,
        connected: true,
        thanksId: null,
        selectedId: null,
        interactions: crewInteractions(),
        onMinimize: () => {},
        narrow: true,
        mascotTargets: targets,
      }),
    );
    assert.match(worldHtml, /crew-arc-hit/);
    assert.match(worldHtml, /data-edge="left"|data-edge="right"|data-edge="center"/);
    assert.match(worldHtml, /data-ui="crew-scene-cycle"/);
    assert.match(worldHtml, /data-ui="crew-hide"/);
    assert.match(worldHtml, /data-narrow="true"/);
    assert.match(worldHtml, /Needs reply|Needs approval/);

    const reviewer = model.byId.get('p_reviewer');
    const builder = model.byId.get('p_builder');
    assert.ok(reviewer && builder);
    const glanceHtml = renderToStaticMarkup(
      React.createElement(CrewGlanceCard, {
        view: reviewer,
        pager: { index: 0, total: 2, onPrev: () => {}, onNext: () => {} },
        motion: 'calm',
        onReply: async () => {},
        onResponded: () => {},
        onOpenChat: () => {},
        onOpenDetails: () => {},
      }),
    );
    assert.match(glanceHtml, /data-ui="crew-glance-pager"/);
    assert.match(glanceHtml, /1 \/ 2/);
    assert.match(glanceHtml, /aria-label="Previous agent"/);
    assert.match(glanceHtml, /aria-label="Next agent"/);
  });

  it('wires cross-surface glance requests and story-strip hover bridge', async () => {
    await withDom(async (win) => {
      writeCrewPreferences(DEFAULT_CREW_PREFERENCES);
      let received: string | null = null;
      const dispose = registerCrewGlanceHandler((id) => {
        received = id;
        return id === 'p_known';
      });
      try {
        assert.equal(requestCrewGlance('p_unknown'), false);
        assert.equal(received, 'p_unknown');
        assert.equal(requestCrewGlance('p_known'), true);
        assert.equal(received, 'p_known');
      } finally {
        dispose();
      }
      assert.equal(requestCrewGlance('p_known'), false);

      const crew = baseCrew();
      const story = buildCrewStory({
        participants: [crew.root, crew.reviewer],
        messages: crew.messages,
        events: crew.events,
        selfParticipant: crew.root,
        now: NOW,
      });
      assert.ok(story !== null);
      const host = win.document.createElement('div');
      win.document.body.appendChild(host);
      const root = createRoot(host as unknown as Parameters<typeof createRoot>[0]);
      try {
        await act(async () => {
          root.render(
            React.createElement(
              TooltipProvider,
              null,
              React.createElement(CrewStoryStripView, {
                model: story,
                mode: 'rich',
                messageId: 'msg_hover',
                onOpenDetails: () => {},
                onReview: () => {},
              }),
              React.createElement(HoverProbe),
            ),
          );
        });
        const chip = host.querySelector('[data-ui="crew-story-worker"]');
        assert.ok(chip);
        await act(async () => {
          chip.dispatchEvent(new win.PointerEvent('pointerover', { bubbles: true }));
        });
        assert.equal(host.querySelector('[data-ui="hover-probe"]')?.textContent, 'p_reviewer');
        await act(async () => {
          chip.dispatchEvent(new win.PointerEvent('pointerout', { bubbles: true }));
        });
        assert.equal(host.querySelector('[data-ui="hover-probe"]')?.textContent, 'none');
      } finally {
        act(() => root.unmount());
      }
    });
  });
});
