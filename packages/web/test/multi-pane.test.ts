import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Pane, Session, Workspace } from '@dirijen/web-sdk';
import { registerPaneTemplate } from '@dirijen/web-sdk/client';
import { groupSessionsByWorkspace, groupTopLevelPanes } from '../src/client/sidebar/workspace-grouping.ts';
import { narrowPaneCapacity } from '../src/client/thread/pane-grid.tsx';
import {
  assignSessionToGridSlot,
  clampMobilePage,
  clearGridSlot,
  closePane,
  collapseToActivePane,
  extractWorkspacePaneSettings,
  findPaneTemplate,
  focusPane,
  getPaneTemplateSlotCount,
  MAX_OPEN_PANES,
  MOBILE_MAX_VISIBLE_PANES,
  mobilePageCount,
  mobilePageForIndex,
  openWorkspacePaneState,
  paneWithMember,
  pruneStalePanes,
  resolveEffectiveTemplate,
  setPaneSizes,
  setPaneTemplate,
  toggleMaximizePane,
  visibleMobileSlice,
} from '../src/client/thread/panes.ts';
import { buildSplitCandidates } from '../src/client/thread/split-candidates.ts';
import { BrowserPage, findChromiumBinary } from './e2e-browser.ts';
import { demoSpec } from './fixtures/spec.ts';
import { boot, createTestSession, post, subscribe } from './helpers.ts';

function fakeSession(id: string, workspaceId: string, title = id): Session {
  return {
    id,
    adapterId: 'demo',
    parentSessionId: null,
    cwd: '/workspace/app',
    workspaceId,
    state: 'idle',
    seen: true,
    title,
    nativeId: null,
    forkFrom: null,
    commands: [],
    availableModes: [],
    availableEfforts: [],
    createdAt: 1000,
    updatedAt: 1000,
    lastSeq: 0,
    pendingAttention: [],
    generation: 0,
    preAuthorized: false,
    onNoAnswer: 'defer',
    preAuthorize: null,
  };
}

/** Opens one registered sidebar view before waiting for its body. */
async function selectSidebarView(browser: BrowserPage, view: 'workspaces' | 'panes'): Promise<void> {
  const selector =
    view === 'panes' ? '[data-ui="saved-split-views"]' : 'nav[aria-label="Conversation history"]';
  const tabTitle = view === 'panes' ? 'Panes' : 'Chats';
  await browser.clickSelector(`[aria-label="Sidebar views"] button[title^="${tabTitle}"]`);
  await browser.waitFor(
    async () => browser.evaluate<boolean>(`document.querySelector('${selector}') !== null`),
    {
      label: `Sidebar shows the ${view} section`,
      timeoutMs: 8_000,
    },
  );
  if (view === 'panes') {
    const hidden = await browser.evaluate<boolean>(
      `document.querySelector('[data-ui="pane-open"]') === null`,
    );
    if (hidden) await browser.clickSelector('[data-ui="saved-split-views-toggle"]');
  }
}

async function showDesktopPaneSession(browser: BrowserPage, sessionId: string): Promise<void> {
  const selector = `[data-ui="session-pane"][data-pane-session-id="${sessionId}"]`;
  const label = `Pane ${sessionId} opened in split`;
  await browser.waitFor(
    () =>
      browser.evaluate<boolean>(
        `document.querySelector('${selector}') !== null || document.querySelector('[data-ui="narrow-pane-pager"]') !== null`,
      ),
    { label },
  );
  for (let attempt = 0; attempt < 4; attempt += 1) {
    if (await browser.evaluate<boolean>(`document.querySelector('${selector}') !== null`)) return;
    await browser.clickSelector('button[aria-label="Next pane group"]');
  }
  await browser.waitFor(() => browser.evaluate<boolean>(`document.querySelector('${selector}') !== null`), {
    label,
  });
}

test('pane layout helpers derive splits from saved panes and never invent one', () => {
  assert.equal(MAX_OPEN_PANES, 4);

  assert.equal(narrowPaneCapacity(360), 1);
  assert.equal(narrowPaneCapacity(767), 1);
  assert.equal(narrowPaneCapacity(768), 2);
  assert.equal(narrowPaneCapacity(1099), 2);
  assert.equal(narrowPaneCapacity(1100), 4);
  assert.equal(narrowPaneCapacity(1440), 4);

  const valid = new Set(['s1', 's2', 's3', 's4', 's5']);
  const pair: Pane = {
    id: 'pane_pair',
    name: 'Pair',
    sessionIds: ['s1', 's2'],
    createdAt: 1000,
    settings: { template: 'columns-2', slots: ['s1', 's2'] },
  };

  // A split is reconstructed from its pane, with focus carried in view state.
  const state = openWorkspacePaneState(pair, valid);
  assert.deepEqual(state.paneIds, ['s1', 's2']);
  assert.equal(state.activeId, 's1');
  assert.equal(state.workspacePaneId, 'pane_pair');
  assert.equal(focusPane(state, 's2').activeId, 's2');

  // Membership is a pane edit: first empty slot wins, duplicates and overflow refuse.
  const grown = paneWithMember(
    { ...pair, settings: { template: 'triple', slots: ['s1', 's2', null] } },
    's3',
  );
  assert.deepEqual(grown?.sessionIds, ['s1', 's2', 's3']);
  assert.deepEqual(grown?.settings.slots, ['s1', 's2', 's3']);
  assert.equal(paneWithMember(pair, 's1'), null);
  assert.equal(
    paneWithMember({ ...pair, sessionIds: ['s1', 's2', 's3', 's4'] }, 's5'),
    null,
    'a pane holds at most MAX_OPEN_PANES sessions',
  );
  const upgraded = paneWithMember({ ...pair, settings: { template: 'cols-2', slots: ['s1', 's2'] } }, 's3');
  assert.equal(
    upgraded?.settings.template,
    'top-2-bottom-1',
    'adding a 3rd session upgrades 2-slot template',
  );
  assert.deepEqual(
    openWorkspacePaneState(
      { ...pair, sessionIds: upgraded?.sessionIds ?? [], settings: upgraded?.settings },
      new Set(['s1', 's2', 's3']),
      's3',
    ).paneIds,
    ['s1', 's2', 's3'],
  );

  // Closing a member promotes an adjacent pane and prunes unknown ids.
  assert.deepEqual(closePane(state, 's2').paneIds, ['s1']);
  // The template id is canonicalized, and a pruned member leaves its slot empty
  // rather than collapsing the split.
  assert.deepEqual(pruneStalePanes(state, new Set(['s1'])), {
    paneIds: ['s1'],
    activeId: 's1',
    workspacePaneId: 'pane_pair',
    template: 'cols-2',
    slots: ['s1', null],
  });
  assert.deepEqual(collapseToActivePane(state), { paneIds: ['s1'], activeId: 's1' });

  // Template, split sizes, and fullscreen state transitions round-trip cleanly.
  const styled = setPaneSizes(
    toggleMaximizePane(
      setPaneTemplate(
        { paneIds: ['s1', 's2', 's3'], activeId: 's1', workspacePaneId: 'pane_a' },
        'left-1-right-2',
      ),
      's2',
    ),
    { 'slot-0': 38, 'col-right': 62 },
  );
  assert.deepEqual(extractWorkspacePaneSettings(styled), {
    template: 'left-1-right-2',
    slots: ['s1', 's2', 's3'],
    sizes: { 'slot-0': 38, 'col-right': 62 },
    maximizedSessionId: 's2',
  });

  // Empty named workspace pane opens empty slots and fills them positionally via drop/select.
  const openedEmpty = openWorkspacePaneState(
    {
      id: 'pane_blank',
      name: 'Blank Trio',
      sessionIds: [],
      createdAt: 1000,
      settings: { template: 'top-2-bottom-1', slots: [null, null, null] },
    },
    new Set(['s1', 's2', 's3']),
  );
  assert.deepEqual(openedEmpty.slots, [null, null, null]);
  assert.deepEqual(openedEmpty.paneIds, []);
  const filledSlot2 = assignSessionToGridSlot(openedEmpty, 2, 's2');
  assert.deepEqual(filledSlot2.slots, [null, null, 's2']);
  assert.deepEqual(filledSlot2.paneIds, ['s2']);
  assert.equal(filledSlot2.activeId, 's2');
  const clearedSlot2 = clearGridSlot(filledSlot2, 2);
  assert.deepEqual(clearedSlot2.slots, [null, null, null]);
  assert.deepEqual(clearedSlot2.paneIds, []);

  // Compact paging shows two panes per page (3 or 4 panes -> pages 0..1).
  assert.equal(MOBILE_MAX_VISIBLE_PANES, 2);
  assert.equal(mobilePageCount(4), 2);
  assert.equal(mobilePageCount(3), 2);
  assert.equal(clampMobilePage(5, 4), 1);
  assert.equal(mobilePageForIndex(1), 0);
  assert.equal(mobilePageForIndex(2), 1);
  assert.deepEqual(visibleMobileSlice(['p1', 'p2', 'p3', 'p4'], 0), ['p1', 'p2']);
  assert.deepEqual(visibleMobileSlice(['p1', 'p2', 'p3', 'p4'], 1), ['p3', 'p4']);
  assert.deepEqual(visibleMobileSlice(['p1', 'p2', 'p3'], 0), ['p1', 'p2']);
  assert.deepEqual(visibleMobileSlice(['p1', 'p2', 'p3'], 1), ['p3']);
  assert.equal(resolveEffectiveTemplate(3, 'rows-2', true), 'rows-2');
  assert.equal(resolveEffectiveTemplate(3, 'rows-2', false), 'top-2-bottom-1');
});

test('open-conversation candidates prioritize Dirijen-created, Dirijen-named sessions over adopted history', () => {
  const make = (id: string, patch: { [K in keyof Session]?: Session[K] | undefined }): Session => {
    const session = fakeSession(id, 'ws_a', id);
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined) Reflect.deleteProperty(session, key);
      else Reflect.set(session, key, value);
    }
    return session;
  };
  const sessions: Session[] = [
    make('native-new', { adopted: true, title: 'Imported chat', updatedAt: 9000 }),
    make('derived-new', { title: undefined, updatedAt: 8000 }),
    make('named-old', { title: 'My Dirijen name', titleSource: 'user', updatedAt: 1000 }),
    make('named-new', { title: 'Newest named', titleSource: 'user', updatedAt: 5000 }),
    make('open-one', { title: 'Already open', titleSource: 'user', updatedAt: 9999 }),
    make('archived-one', { title: 'Archived', titleSource: 'user', archived: true }),
  ];

  const ranked = buildSplitCandidates(sessions, new Set(['open-one']));
  assert.deepEqual(
    ranked.map((c) => c.id),
    ['named-new', 'named-old', 'derived-new', 'native-new'],
  );
  assert.equal(ranked[0]?.title, 'Newest named');
  assert.equal(ranked[0]?.origin, 'dirijen');
  assert.equal(ranked.at(-1)?.origin, 'native');
});

test('groupSessionsByWorkspace keeps all sessions inside workspaces while groupTopLevelPanes builds cross-workspace panes', () => {
  const wsA: Workspace = { id: 'ws_a', name: 'Workspace A', createdAt: 1000 };
  const wsB: Workspace = { id: 'ws_b', name: 'Workspace B', createdAt: 1001 };
  const paneA: Pane = {
    id: 'pane_a',
    name: 'Cross Pane A',
    sessionIds: ['s1', 's3'],
    createdAt: 1002,
  };
  const sessions = [
    fakeSession('s1', 'ws_a', 'Session A'),
    fakeSession('s2', 'ws_a', 'Session B'),
    fakeSession('s3', 'ws_b', 'Session C'),
  ];

  // Workspaces always retain all their own sessions so clicking there opens them independently.
  const grouped = groupSessionsByWorkspace(sessions, [wsA, wsB], '', true);
  assert.equal(grouped.length, 2);
  assert.deepEqual(
    grouped[0]?.allSessions.map((s) => s.id),
    ['s1', 's2'],
  );
  assert.deepEqual(
    grouped[1]?.allSessions.map((s) => s.id),
    ['s3'],
  );

  // Top-level panes resolve members across workspaces and carry workspace names.
  const paneEntries = groupTopLevelPanes([paneA], sessions, [wsA, wsB], '');
  assert.equal(paneEntries.length, 1);
  assert.equal(paneEntries[0]?.pane.name, 'Cross Pane A');
  assert.deepEqual(
    paneEntries[0]?.sessions.map((entry) => ({
      id: entry.session.id,
      workspaceName: entry.workspaceName,
    })),
    [
      { id: 's1', workspaceName: 'Workspace A' },
      { id: 's3', workspaceName: 'Workspace B' },
    ],
  );
});

test('top-level /api/panes persists cross-workspace panes (up to 4) and prunes deleted sessions', async (t) => {
  const b = await boot();
  t.after(() => b.dispose());

  const wsA = (await b.call<Workspace>('/api/workspaces', post({ name: 'Workspace A' }))).body;
  const wsB = (await b.call<Workspace>('/api/workspaces', post({ name: 'Workspace B' }))).body;

  const createdA = await Promise.all(
    ['s1', 's2', 's3', 's4'].map((title) => createTestSession(b, { workspaceId: wsA.id, title })),
  );
  const s5 = (await createTestSession(b, { workspaceId: wsB.id, title: 's5' })).body;
  const ids = [...createdA.map((r) => r.body.id as string), s5.id as string];

  // Rejects more than 4 sessions inside a pane.
  const tooMany = await b.call('/api/panes', {
    method: 'POST',
    body: JSON.stringify({ name: 'Pane Too Big', sessionIds: ids }),
  });
  assert.equal(tooMany.status, 400);

  // Saves a cross-workspace pane cleanly with custom template, slots, split sizes, and maximized session.
  const createdPane = await b.call<Pane>('/api/panes', {
    method: 'POST',
    body: JSON.stringify({
      id: 'pane_cross',
      name: 'Cross Pane',
      sessionIds: [ids[0], ids[4], ids[2], ids[3]],
      settings: {
        template: 'grid-2x2',
        slots: [ids[0], ids[4], ids[2], ids[3]],
        sizes: { 'row-top': 42, 'row-bottom': 58 },
        maximizedSessionId: ids[0],
      },
    }),
  });
  assert.equal(createdPane.status, 201);
  assert.equal(createdPane.body.name, 'Cross Pane');
  assert.deepEqual(createdPane.body.sessionIds, [ids[0], ids[4], ids[2], ids[3]]);
  assert.deepEqual(createdPane.body.settings, {
    template: 'grid-2x2',
    slots: [ids[0], ids[4], ids[2], ids[3]],
    sizes: { 'row-top': 42, 'row-bottom': 58 },
    maximizedSessionId: ids[0],
  });

  // Moving a session to another workspace keeps it inside the cross-workspace pane cleanly.
  const moved = await b.call(`/api/sessions/${ids[0]}/workspace`, post({ workspaceId: wsB.id }));
  assert.equal(moved.status, 200);
  const paneAfterMove = (await b.call<Pane>('/api/panes/pane_cross')).body;
  assert.deepEqual(paneAfterMove.sessionIds, [ids[0], ids[4], ids[2], ids[3]]);

  // Deleting a session prunes it from the pane, nulls its slot, and clears stale maximizedSessionId.
  const del = await b.call(`/api/sessions/${ids[0]}`, { method: 'DELETE' });
  assert.equal(del.status, 204);
  const paneAfterDelete = (await b.call<Pane>('/api/panes/pane_cross')).body;
  assert.deepEqual(paneAfterDelete.sessionIds, [ids[4], ids[2], ids[3]]);
  assert.deepEqual(paneAfterDelete.settings?.slots, [null, ids[4], ids[2], ids[3]]);
  assert.equal(paneAfterDelete.settings?.maximizedSessionId, undefined);
});

test('pane mutations stream live over /api/events for every open view', async (t) => {
  const b = await boot();
  t.after(() => b.dispose());
  const stream = subscribe(b.server.url);
  t.after(() => stream.close());

  const session = (await createTestSession(b, { title: 'pane member' })).body;

  const created = await b.call<Pane>('/api/panes', {
    method: 'POST',
    body: JSON.stringify({ id: 'pane_live', name: 'Live', sessionIds: [session.id] }),
  });
  assert.equal(created.status, 201);
  const createdFrame = await stream.waitFor(
    (item) => item.stream === 'pane' && item.event?.type === 'pane.created',
  );
  assert.equal(createdFrame.paneId, 'pane_live');
  assert.deepEqual(createdFrame.event.pane.sessionIds, [session.id]);

  const patched = await b.call<Pane>('/api/panes/pane_live', {
    method: 'PATCH',
    body: JSON.stringify({ name: 'Renamed', settings: { template: 'columns-2', slots: [session.id, null] } }),
  });
  assert.equal(patched.status, 200);
  const updatedFrame = await stream.waitFor(
    (item) => item.stream === 'pane' && item.event?.type === 'pane.updated',
  );
  assert.equal(updatedFrame.paneId, 'pane_live');
  assert.equal(updatedFrame.event.pane.name, 'Renamed');
  assert.equal(updatedFrame.event.pane.settings.template, 'columns-2');

  const deleted = await b.call('/api/panes/pane_live', { method: 'DELETE' });
  assert.equal(deleted.status, 204);
  const deletedFrame = await stream.waitFor(
    (item) => item.stream === 'pane' && item.event?.type === 'pane.deleted',
  );
  assert.equal(deletedFrame.paneId, 'pane_live');
});

test('browser e2e: deep links address sessions and saved panes by path, and a pane follows live edits', {
  timeout: 150_000,
}, async (t) => {
  const bin = findChromiumBinary();
  if (bin === null) {
    t.skip('No local Chromium binary found');
    return;
  }

  const b = await boot({
    wrappers: { adapters: [], adapterSpecs: [] },
    spec: demoSpec({ fast: true, noPermission: true }),
  });
  t.after(() => b.dispose());

  const ws = (await b.call<Workspace>('/api/workspaces', post({ name: 'Routing' }))).body;
  const s1 = (await createTestSession(b, { workspaceId: ws.id, title: 'Routing one' })).body;
  const s2 = (await createTestSession(b, { workspaceId: ws.id, title: 'Routing two' })).body;

  await b.call('/api/panes', {
    method: 'POST',
    body: JSON.stringify({
      id: 'pane_route',
      name: 'Routing pane',
      sessionIds: [s1.id, s2.id],
      settings: { template: 'columns-2', slots: [s1.id, s2.id] },
    }),
  });

  const browser = await BrowserPage.launch(bin);
  t.after(() => browser.close());

  // One conversation: `/session/<id>` renders it alone.
  await browser.goto(`${b.server.url}/session/${s1.id}`);
  await browser.waitFor(
    () =>
      browser.evaluate<boolean>(
        `location.pathname === '/session/${s1.id}' && document.querySelectorAll('[data-pane-session-id]').length === 1`,
      ),
    { label: 'session path renders a single pane', timeoutMs: 15_000 },
  );

  // Legacy query links rewrite to the path form and open the saved pane.
  await browser.goto(`${b.server.url}/?session=${s1.id}&panes=${s1.id},${s2.id}&pane=pane_route`);
  await browser.waitFor(
    () =>
      browser.evaluate<boolean>(
        `location.pathname === '/pane/pane_route' && document.querySelectorAll('[data-pane-session-id]').length === 2`,
      ),
    { label: 'legacy pane link redirects to /pane/<id> with both members', timeoutMs: 15_000 },
  );

  // A pane edit from anywhere else reaches this view without a reload.
  await b.call('/api/panes/pane_route', {
    method: 'PATCH',
    body: JSON.stringify({ sessionIds: [s2.id], settings: { template: 'single', slots: [s2.id] } }),
  });
  await browser.waitFor(
    () => browser.evaluate<boolean>(`document.querySelectorAll('[data-pane-session-id]').length === 1`),
    { label: 'open pane re-derives from the live pane frame', timeoutMs: 15_000 },
  );
});

test('browser e2e: workspace pane group opens up to 4 concurrent panes with 1 shared composer', {
  timeout: 150_000,
}, async (t) => {
  const bin = findChromiumBinary();
  if (bin === null) {
    t.skip('No local Chromium binary found');
    return;
  }

  const b = await boot({
    wrappers: { adapters: [], adapterSpecs: [] },
    spec: demoSpec({ fast: true, noPermission: true }),
  });
  t.after(() => b.dispose());

  const wsA = (await b.call<Workspace>('/api/workspaces', post({ name: 'Workspace A' }))).body;
  const s1 = (await createTestSession(b, { workspaceId: wsA.id, title: 'Session A' })).body;
  const s2 = (await createTestSession(b, { workspaceId: wsA.id, title: 'Session B' })).body;
  const s3 = (await createTestSession(b, { workspaceId: wsA.id, title: 'Session C' })).body;
  const s4 = (await createTestSession(b, { workspaceId: wsA.id, title: 'Session D' })).body;
  const s5 = (await createTestSession(b, { workspaceId: wsA.id, title: 'Session E' })).body;

  await b.call('/api/panes', {
    method: 'POST',
    body: JSON.stringify({
      id: 'pane_a',
      name: 'Pane A',
      sessionIds: [s1.id, s2.id],
    }),
  });

  const browser = await BrowserPage.launch(bin);
  t.after(() => browser.close());
  await browser.goto(b.server.url);

  // The Panes list lives behind the sidebar's Panes tab.
  await selectSidebarView(browser, 'panes');

  // The saved views group starts collapsed (no split view is open); expand it, then Pane A's card.
  await browser.waitFor(
    () =>
      browser.evaluate<boolean>(`document.querySelector('[data-ui="saved-split-views-toggle"]') !== null`),
    { label: 'Saved split views group toggle renders' },
  );
  const collapsed = await browser.evaluate<boolean>(
    `document.querySelector('[data-ui="saved-split-views-toggle"]')?.getAttribute('aria-expanded') !== 'true'`,
  );
  if (collapsed) {
    await browser.clickSelector('[data-ui="saved-split-views-toggle"]');
  }
  await browser.waitFor(
    () => browser.evaluate<boolean>(`document.querySelector('button[aria-label="Toggle Pane A"]') !== null`),
    { label: 'Pane A card renders once the saved views group expands' },
  );
  await browser.evaluate<boolean>(
    `(() => { const el = document.querySelector('button[aria-label="Toggle Pane A"]'); el?.click(); return el !== null; })()`,
  );

  // Verify the Panes tab renders the top-level Pane A tree using the shared sidebar session rows.
  await browser.waitFor(
    () =>
      browser.evaluate<boolean>(
        `(() => {
          const paneTree = document.querySelector('[data-ui="pane-tree"][data-pane-id="pane_a"]');
          if (!paneTree) return false;
          const text = paneTree.textContent ?? '';
          const rows = [...paneTree.querySelectorAll('[data-session-id]')];
          return (
            text.includes('Pane A') &&
            text.includes('Session A') &&
            text.includes('Session B') &&
            rows.length === 2 &&
            rows.every((row) =>
              row.querySelector('[data-ui="sidebar-session-row"]') !== null &&
              row.querySelector('img') !== null,
            )
          );
        })()`,
      ),
    { label: 'Sidebar renders top-level Pane A tree with shared session rows' },
  );

  // Clicking a pane member row opens the pane focused on that session.
  await browser.clickSelector(
    '[data-ui="pane-tree"] [data-session-id] button[data-ui="sidebar-session-row"]',
  );
  await browser.waitFor(
    () =>
      browser.evaluate<boolean>(
        `document.querySelectorAll('[data-ui="session-pane"]').length === 2 && document.querySelectorAll('section[aria-label="Message composer"]').length === 1 && document.querySelector('[data-ui="session-pane"][data-pane-session-id="${s1.id}"]')?.getAttribute('data-pane-active') === 'true'`,
      ),
    { label: 'Clicking a pane session row opens the pane focused on that session' },
  );

  // Desktop condenses the target strip to a dropdown; select Session B there.
  await browser.clickSelector('[data-ui="composer-target-trigger"]');
  await browser.clickSelector(`[data-ui="composer-target-pill"][data-target-session-id="${s2.id}"]`);
  await browser.waitFor(
    () =>
      browser.evaluate<boolean>(
        `document.querySelector('[data-ui="session-pane"][data-pane-session-id="${s2.id}"]')?.getAttribute('data-pane-active') === 'true'`,
      ),
    { label: 'Clicking target pill focuses Session B pane' },
  );

  await browser.fillSelector('[aria-label="Prompt"]', 'Hello only Session B');
  await browser.clickSelector('button[aria-label="Send prompt"]');
  await browser.waitFor(
    () =>
      browser.evaluate<boolean>(
        `(() => {
          const p1 = document.querySelector('[data-ui="session-pane"][data-pane-session-id="${s1.id}"]')?.textContent ?? '';
          const p2 = document.querySelector('[data-ui="session-pane"][data-pane-session-id="${s2.id}"]')?.textContent ?? '';
          return p2.includes('Hello only Session B') && !p1.includes('Hello only Session B');
        })()`,
      ),
    { label: 'Single shared composer sends message solely to active Session B pane' },
  );

  // Open Session C & Session D into split panes via row menu up to max 4 panes.
  await selectSidebarView(browser, 'workspaces');
  for (const sid of [s3.id, s4.id]) {
    await browser.clickSelector(`[data-session-id="${sid}"] button[aria-label^="Actions for"]`);
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `[...document.querySelectorAll('[role="menuitem"]')].some((el) => (el.textContent ?? '').includes('Open in split pane'))`,
        ),
      { label: `Open menu for ${sid}` },
    );
    await browser.evaluate(
      `[...document.querySelectorAll('[role="menuitem"]')].find((el) => (el.textContent ?? '').includes('Open in split pane'))?.click()`,
    );
    await showDesktopPaneSession(browser, sid);
  }

  await browser.waitFor(
    () =>
      browser.evaluate<boolean>(
        `document.querySelectorAll('[data-ui="session-pane"]').length === 2 && document.querySelectorAll('section[aria-label="Message composer"]').length === 1 && document.querySelector('[data-ui="pane-limit-badge"]')?.textContent === '4/4' && document.querySelector('[data-ui="narrow-pane-pager"]')?.textContent?.includes('2/2')`,
      ),
    { label: 'narrow desktop pages 2 of 4 panes with 4/4 badge and 1 shared composer' },
  );

  // Trying to open Session E (5th pane) preserves the 4-pane cap.
  await browser.clickSelector(`[data-session-id="${s5.id}"] button[aria-label^="Actions for"]`);
  await browser.waitFor(
    () =>
      browser.evaluate<boolean>(
        `[...document.querySelectorAll('[role="menuitem"]')].some((el) => (el.textContent ?? '').includes('Open in split pane'))`,
      ),
    { label: 'Open menu for Session E' },
  );
  await browser.evaluate(
    `[...document.querySelectorAll('[role="menuitem"]')].find((el) => (el.textContent ?? '').includes('Open in split pane'))?.click()`,
  );
  const afterCapAttempt = await browser.evaluate<{ panes: number; composers: number; hasS5: boolean }>(
    `({
      panes: document.querySelectorAll('[data-ui="session-pane"]').length,
      composers: document.querySelectorAll('section[aria-label="Message composer"]').length,
      hasS5: Boolean(document.querySelector('[data-ui="session-pane"][data-pane-session-id="${s5.id}"]')),
    })`,
  );
  assert.deepEqual(afterCapAttempt, { panes: 2, composers: 1, hasS5: false });

  // Switch to 320px mobile viewport: two readable panes a page and a two-stop pager (no clipped tabs).
  await browser.send('Emulation.setDeviceMetricsOverride', {
    width: 320,
    height: 568,
    deviceScaleFactor: 2,
    mobile: true,
  });
  await browser.waitFor(
    () =>
      browser.evaluate<boolean>(
        `(() => {
          const switcher = document.querySelector('[data-ui="mobile-pane-switcher"]');
          const visible = document.querySelectorAll('[data-ui="session-pane"]').length;
          const dots = document.querySelectorAll('[data-ui="mobile-pane-dot"]').length;
          const title = switcher === null ? null : [...switcher.querySelectorAll('span')].find((el) => el.className.includes('truncate'));
          const titleWidth = title === null || title === undefined ? 0 : title.getBoundingClientRect().width;
          return switcher !== null && dots === 2 && visible === 2 && titleWidth >= 40 && document.documentElement.scrollWidth <= window.innerWidth + 2;
        })()`,
      ),
    { label: '320px mobile displays clean switcher and two numbered panes a page' },
  );

  // Turned sideways the pair sits side by side; a rotation must not pass for the keyboard opening.
  // The prompt is left first: a focused one on a short screen does mean the keyboard is up.
  await browser.evaluate(`document.activeElement?.blur()`);
  await browser.send('Emulation.setDeviceMetricsOverride', {
    width: 844,
    height: 390,
    deviceScaleFactor: 2,
    mobile: true,
  });
  await browser.waitFor(
    () =>
      browser.evaluate<boolean>(
        `(() => {
          const [first, second] = [...document.querySelectorAll('[data-ui="session-pane"]')].map((el) => el.getBoundingClientRect());
          return first !== undefined && second !== undefined && first.top === second.top && second.left > first.left;
        })()`,
      ),
    { label: 'Landscape phone shows both panes side by side' },
  );
  await browser.send('Emulation.setDeviceMetricsOverride', {
    width: 320,
    height: 568,
    deviceScaleFactor: 2,
    mobile: true,
  });
  await browser.waitFor(() =>
    browser.evaluate<boolean>(`document.querySelectorAll('[data-ui="mobile-pane-dot"]').length === 2`),
  );

  // Page to the next pair on a phone: the dots under the title are the pager there.
  await browser.clickSelector('[data-ui="mobile-pane-dot"][data-page-index="1"]');
  await browser.waitFor(
    () =>
      browser.evaluate<boolean>(
        `(() => {
          const visible = [...document.querySelectorAll('[data-ui="session-pane"]')].map((el) => el.getAttribute('data-pane-session-id'));
          const current = document.querySelector('[data-ui="mobile-pane-dot"][aria-current="page"]')?.getAttribute('data-page-index');
          return visible.join() === ${JSON.stringify(`${s3.id},${s4.id}`)} && current === '1';
        })()`,
      ),
    { label: 'Tapping the second dot switches to panes 3 and 4' },
  );

  // Mobile keyboard focus at short height keeps focused pane readable,
  // and integrated target pills let you switch panes without closing keyboard focus.
  await browser.send('Emulation.setDeviceMetricsOverride', {
    width: 390,
    height: 360,
    deviceScaleFactor: 2,
    mobile: true,
  });
  await browser.clickSelector('[aria-label="Prompt"]');
  await browser.waitFor(
    () =>
      browser.evaluate<boolean>(
        `document.querySelectorAll('[data-ui="session-pane"]').length === 1 && document.querySelector('[data-ui="pane-grid"]')?.getAttribute('data-pane-template') === 'mobile-keyboard'`,
      ),
    { label: 'Open mobile keyboard focuses active pane cleanly' },
  );

  await browser.clickSelector('[data-ui="composer-target-trigger"]');
  await browser.clickSelector(`[data-ui="composer-target-pill"][data-target-session-id="${s1.id}"]`);
  await browser.waitFor(
    () =>
      browser.evaluate<boolean>(
        `document.querySelector('[data-ui="session-pane"]')?.getAttribute('data-pane-session-id') === ${JSON.stringify(s1.id)}`,
      ),
    { label: 'Target pill switches focused pane while keeping keyboard focus view active' },
  );

  await browser.send('Emulation.setDeviceMetricsOverride', {
    width: 390,
    height: 780,
    deviceScaleFactor: 2,
    mobile: true,
  });
  await browser.waitFor(
    () =>
      browser.evaluate<boolean>(
        `document.querySelectorAll('[data-ui="session-pane"]').length === 2 && document.querySelector('[data-ui="pane-grid"]')?.getAttribute('data-pane-template') === 'mobile-2'`,
      ),
    { label: 'Dismissing keyboard height returns to two panes a page' },
  );

  // Switching between mobile panes whose composer drafts differ keeps pinned transcripts at bottom (no false Jump to latest).
  const overflowText = Array.from(
    { length: 24 },
    (_, idx) => `Paragraph ${idx + 1}: mobile split check`,
  ).join('\n\n');
  await Promise.all([
    b.call(`/api/sessions/${s1.id}/prompt`, post({ text: overflowText })),
    b.call(`/api/sessions/${s2.id}/prompt`, post({ text: overflowText })),
  ]);
  await browser.waitFor(
    () =>
      browser.evaluate<boolean>(
        `[...document.querySelectorAll('[data-ui="session-pane"] [data-slot="transcript"]')].every((el) => el.scrollHeight > el.clientHeight + 80)`,
      ),
    { label: 'Focused pane renders overflowing transcript' },
  );
  // Page away and back with a taller draft: both transcripts of the pair stay pinned.
  const firstPair = `[...document.querySelectorAll('[data-ui="session-pane"]')].map((el) => el.getAttribute('data-pane-session-id')).join() === ${JSON.stringify(`${s1.id},${s2.id}`)}`;
  await browser.fillSelector('[aria-label="Prompt"]', 'Line 1\nLine 2\nLine 3\nLine 4\nLine 5');
  await browser.clickSelector('[data-ui="mobile-pane-dot"][data-page-index="1"]');
  await browser.waitFor(
    () =>
      browser.evaluate<boolean>(
        `document.querySelector('[data-ui="session-pane"]')?.getAttribute('data-pane-session-id') === ${JSON.stringify(s3.id)}`,
      ),
    { label: 'Mobile pager switches to the second pair' },
  );
  await browser.clickSelector('[data-ui="mobile-pane-dot"][data-page-index="0"]');
  await browser.waitFor(() => browser.evaluate<boolean>(firstPair), {
    label: 'Mobile pager switches back to the first pair',
  });
  await new Promise((r) => setTimeout(r, 80));
  const jumpButtonCount = await browser.evaluate<number>(
    `Array.from(document.querySelectorAll('button')).filter((btn) => (btn.textContent ?? '').includes('Jump to latest')).length`,
  );
  assert.equal(jumpButtonCount, 0, 'Switching between pinned split panes must not show Jump to latest');

  assert.equal(
    browser.errors.length,
    0,
    `Expected zero browser/console errors, got: ${browser.errors.join(' | ')}`,
  );
});

test('plugin-registered pane templates resolve for saved panes and unknown templates degrade safely', () => {
  registerPaneTemplate({
    id: 'triple-even',
    label: 'Triple',
    shortLabel: '3',
    slotCount: 3,
    layout: {
      type: 'split',
      id: 'triple-root',
      orientation: 'horizontal',
      children: [
        { type: 'slot', id: 'triple-0', slotIndex: 0 },
        { type: 'slot', id: 'triple-1', slotIndex: 1 },
        { type: 'slot', id: 'triple-2', slotIndex: 2 },
      ],
    },
    preview: { cols: 3, rows: 1, cells: [{}, {}, {}] },
  });

  const registered = getPaneTemplateSlotCount('triple-even', 3);
  assert.equal(registered, 3);

  // An unknown template id still yields a usable slot count instead of throwing.
  assert.equal(getPaneTemplateSlotCount('plugin-template-missing', 2) >= 1, true);
  assert.equal(findPaneTemplate('triple-even')?.label, 'Triple');
});

test('ServerHookPipeline intercepts pane create, update, delete and allows plugin template ids', async (t) => {
  const b = await boot();
  t.after(() => b.dispose());

  const events: string[] = [];
  const offBeforeCreate = b.server.plugins.hooks.use('pane.beforeCreate', async (payload, next) => {
    const p = payload as { body: { name: string }; cancel?: boolean; reason?: string };
    events.push(`beforeCreate:${p.body.name}`);
    if (p.body.name === 'Blocked Pane') {
      return { ...p, cancel: true, reason: 'Blocked by test plugin' };
    }
    return next({ ...p, body: { ...p.body, name: `${p.body.name} [Hooked]` } });
  });
  const offAfterCreate = b.server.plugins.hooks.use('pane.afterCreate', async (payload, next) => {
    const p = payload as { pane: Pane };
    events.push(`afterCreate:${p.pane.id}`);
    return next(payload);
  });
  const offBeforeUpdate = b.server.plugins.hooks.use('pane.beforeUpdate', async (payload, next) => {
    const p = payload as { paneId: string; body: { name?: string }; cancel?: boolean; reason?: string };
    events.push(`beforeUpdate:${p.paneId}`);
    if (p.body.name === 'VetoRename') {
      return { ...p, cancel: true, reason: 'Rename blocked' };
    }
    return next(payload);
  });
  const offBeforeDelete = b.server.plugins.hooks.use('pane.beforeDelete', async (payload, _next) => {
    const p = payload as { paneId: string; cancel?: boolean; reason?: string };
    events.push(`beforeDelete:${p.paneId}`);
    return { ...p, cancel: true, reason: 'Protected pane' };
  });

  t.after(() => {
    offBeforeCreate();
    offAfterCreate();
    offBeforeUpdate();
    offBeforeDelete();
  });

  const blocked = await b.call('/api/panes', {
    method: 'POST',
    body: JSON.stringify({ name: 'Blocked Pane' }),
  });
  assert.equal(blocked.status, 400);

  const created = await b.call<Pane>('/api/panes', {
    method: 'POST',
    body: JSON.stringify({
      id: 'pane_plugin_tpl',
      name: 'Alpha',
      settings: { template: 'plugin:custom-tri', slots: [null, null, null] },
    }),
  });
  assert.equal(created.status, 201);
  assert.equal(created.body.name, 'Alpha [Hooked]');
  assert.equal(created.body.settings?.template, 'plugin:custom-tri');

  const vetoPatch = await b.call(`/api/panes/pane_plugin_tpl`, {
    method: 'PATCH',
    body: JSON.stringify({ name: 'VetoRename' }),
  });
  assert.equal(vetoPatch.status, 400);

  const vetoDelete = await b.call(`/api/panes/pane_plugin_tpl`, { method: 'DELETE' });
  assert.equal(vetoDelete.status, 409);

  assert.deepEqual(events, [
    'beforeCreate:Blocked Pane',
    'beforeCreate:Alpha',
    'afterCreate:pane_plugin_tpl',
    'beforeUpdate:pane_plugin_tpl',
    'beforeDelete:pane_plugin_tpl',
  ]);
});

test('browser e2e: named pane setup supports grid templates, drag-drop/select, fullscreen, resize, independent session switching & settings restore', {
  timeout: 150_000,
}, async (t) => {
  const bin = findChromiumBinary();
  if (bin === null) {
    t.skip('No local Chromium binary found');
    return;
  }

  const b = await boot({
    wrappers: { adapters: [], adapterSpecs: [] },
    spec: demoSpec({ fast: true, noPermission: true }),
  });
  t.after(() => b.dispose());

  const wsA = (await b.call<Workspace>('/api/workspaces', post({ name: 'Workspace A' }))).body;
  const wsB = (await b.call<Workspace>('/api/workspaces', post({ name: 'Workspace B' }))).body;
  const s1 = (await createTestSession(b, { workspaceId: wsA.id, title: 'Alpha API' })).body;
  const s2 = (await createTestSession(b, { workspaceId: wsB.id, title: 'Beta UI' })).body;
  const s3 = (await createTestSession(b, { workspaceId: wsB.id, title: 'Gamma Worker' })).body;
  const sSolo = (await createTestSession(b, { workspaceId: wsA.id, title: 'Independent Chat' })).body;

  const browser = await BrowserPage.launch(bin);
  t.after(() => browser.close());
  await browser.goto(`${b.server.url}/?session=${encodeURIComponent(s1.id)}`);

  await browser.waitFor(
    () =>
      browser.evaluate<boolean>(
        `document.querySelector('[data-ui="conversation-actions-trigger"]') !== null`,
      ),
    { label: 'Conversation actions menu renders in single-session header' },
  );

  // 1. Open Actions -> click "New pane…" -> opens simple PaneDialog prompting ONLY for Pane Name and Grid Template.
  await browser.clickSelector('[data-ui="conversation-actions-trigger"]');
  await browser.waitFor(
    () => browser.evaluate<boolean>(`document.querySelector('[data-ui="new-pane-trigger"]') !== null`),
    { label: 'New pane option appears inside Actions menu' },
  );
  await browser.clickSelector('[data-ui="new-pane-trigger"]');
  await browser.waitFor(() => browser.evaluate<boolean>(`document.querySelector('#pane-name') !== null`), {
    label: 'PaneDialog opened and asks for Pane name',
  });

  await browser.fillSelector('#pane-name', 'Cross Squad');

  // Choose 3-slot "left-1-right-2" grid template cleanly in the simple setup dialog.
  await browser.clickSelector('[data-ui="pane-template-option"][data-template-option-id="left-1-right-2"]');
  await browser.clickButtonByText('Confirm');

  // An empty split view opens on the design's empty state; reveal its slot grid first.
  await browser.clickSelector('[data-ui="split-view-assign-slots"]');

  // Shows 3 empty grid slots ready for sidebar drag-and-drop or click dropdown selection.
  await browser.waitFor(
    () =>
      browser.evaluate<boolean>(
        `document.querySelectorAll('[data-ui="empty-pane-slot"]').length === 3 && document.querySelector('[data-ui="pane-grid"]')?.getAttribute('data-pane-template') === 'left-1-right-2'`,
      ),
    { label: 'Created pane opens with 3 empty grid cells matching left-1-right-2 template' },
  );

  // 2. Drag "Alpha API" from Workspace A directly onto empty grid Slot 0.
  await browser.evaluate<boolean>(`(() => {
    const src = document.querySelector(${JSON.stringify(`[data-workspace-id="${wsA.id}"] [data-session-id="${s1.id}"] button[draggable="true"]`)});
    const dst = document.querySelector('[data-ui="empty-pane-slot"][data-slot-index="0"]');
    if (!src || !dst) return false;
    const dt = new DataTransfer();
    src.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
    dst.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
    dst.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
    src.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: dt }));
    return true;
  })()`);
  await browser.waitFor(
    () =>
      browser.evaluate<boolean>(
        `document.querySelector('[data-ui="session-pane"][data-pane-session-id="${s1.id}"]') !== null && document.querySelectorAll('[data-ui="empty-pane-slot"]').length === 2`,
      ),
    { label: 'Dragging Workspace A session fills empty grid slot 0' },
  );

  // 3. Click empty grid Slot 1 -> pick "Beta UI" from Workspace B (cross-workspace!).
  await browser.clickSelector('[data-ui="empty-pane-slot-trigger"][data-slot-index="1"]');
  await browser.waitFor(
    () =>
      browser.evaluate<boolean>(
        `document.querySelector('[data-ui="empty-slot-session-item"][data-session-id="${s2.id}"]') !== null`,
      ),
    { label: 'Clicking empty slot opens dropdown showing cross-workspace sessions' },
  );
  await browser.clickSelector(`[data-ui="empty-slot-session-item"][data-session-id="${s2.id}"]`);
  await browser.waitFor(
    () =>
      browser.evaluate<boolean>(
        `document.querySelector('[data-ui="session-pane"][data-pane-session-id="${s2.id}"]') !== null && document.querySelectorAll('[data-ui="empty-pane-slot"]').length === 1`,
      ),
    { label: 'Selecting Workspace B session from empty slot dropdown fills slot 1' },
  );

  // Fill final empty Slot 2 with "Gamma Worker" from Workspace B via drag-and-drop too.
  await browser.evaluate<boolean>(`(() => {
    const src = document.querySelector(${JSON.stringify(`[data-workspace-id="${wsB.id}"] [data-session-id="${s3.id}"] button[draggable="true"]`)});
    const dst = document.querySelector('[data-ui="empty-pane-slot"][data-slot-index="2"]');
    if (!src || !dst) return false;
    const dt = new DataTransfer();
    src.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
    dst.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
    dst.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
    src.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: dt }));
    return true;
  })()`);
  await browser.waitFor(
    () =>
      browser.evaluate<boolean>(
        `document.querySelectorAll('[data-ui="session-pane"]').length === 3 && document.querySelector('[data-ui="pane-grid"]')?.getAttribute('data-pane-template') === 'left-1-right-2'`,
      ),
    { label: 'All 3 cross-workspace slots filled with left-1-right-2 template' },
  );

  // Sessions remain inside their original Workspaces in the left sidebar.
  const keptInWorkspaces = await browser.evaluate<boolean>(
    `document.querySelector(${JSON.stringify(`[data-workspace-id="${wsA.id}"] [data-session-id="${s1.id}"]`)}) !== null && document.querySelector(${JSON.stringify(`[data-workspace-id="${wsB.id}"] [data-session-id="${s2.id}"]`)}) !== null`,
  );
  assert.equal(keptInWorkspaces, true);

  // 4. Toggle fullscreen on Beta UI pane via its Actions dropdown and restore back to split layout.
  await browser.clickSelector(
    `[data-ui="session-pane"][data-pane-session-id="${s2.id}"] [data-ui="conversation-actions-trigger"]`,
  );
  await browser.waitFor(
    () => browser.evaluate<boolean>(`document.querySelector('[data-ui="pane-fullscreen-toggle"]') !== null`),
    { label: 'Pane fullscreen toggle appears inside split cell Actions menu' },
  );
  await browser.clickSelector('[data-ui="pane-fullscreen-toggle"]');
  await browser.waitFor(
    () =>
      browser.evaluate<boolean>(
        `document.querySelectorAll('[data-ui="session-pane"]').length === 1 && document.querySelector('[data-ui="session-pane"][data-pane-maximized="true"]')?.getAttribute('data-pane-session-id') === ${JSON.stringify(s2.id)}`,
      ),
    { label: 'Fullscreen toggle expands single pane over sibling panes' },
  );
  await browser.clickSelector('[data-ui="pane-bar-fullscreen"]');
  await browser.waitFor(
    () =>
      browser.evaluate<boolean>(
        `document.querySelectorAll('[data-ui="session-pane"]').length === 2 && document.querySelector('[data-ui="pane-grid"]')?.getAttribute('data-pane-template') === 'left-1-right-2'`,
      ),
    { label: 'Exiting fullscreen restores split template' },
  );

  // 5. Verify resizable separators render cleanly and support double-click / keyboard reset.
  const sepStateBefore = await browser.evaluate<{
    count: number;
    hasLabel: boolean;
    valuenow: string | null;
  }>(`(() => {
    const seps = document.querySelectorAll('[data-ui="pane-grid"] [role="separator"]');
    const first = seps[0];
    return {
      count: seps.length,
      hasLabel: Boolean(first?.getAttribute('aria-label')),
      valuenow: first?.getAttribute('aria-valuenow') ?? null,
    };
  })()`);
  assert.equal(sepStateBefore.count >= 1, true);
  assert.equal(sepStateBefore.hasLabel, true);

  // Focus separator and resize via Shift+ArrowRight, then double-click to reset.
  await browser.evaluate(`(() => {
    const sep = document.querySelector('[data-ui="pane-grid"] [role="separator"]');
    sep?.focus();
  })()`);
  await browser.send('Input.dispatchKeyEvent', {
    type: 'keyDown',
    key: 'ArrowRight',
    code: 'ArrowRight',
    modifiers: 8,
  });
  await browser.send('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: 'ArrowRight',
    code: 'ArrowRight',
    modifiers: 8,
  });
  const afterKeyVal = await browser.evaluate<string | null>(
    `document.querySelector('[data-ui="pane-grid"] [role="separator"]')?.getAttribute('aria-valuenow') ?? null`,
  );
  if (sepStateBefore.valuenow !== null && afterKeyVal !== null) {
    assert.notEqual(afterKeyVal, sepStateBefore.valuenow, 'Keyboard resize must adjust separator value');
  }
  await browser.evaluate(`(() => {
    const sep = document.querySelector('[data-ui="pane-grid"] [role="separator"]');
    sep?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
  })()`);
  await browser.waitFor(
    () =>
      browser.evaluate<boolean>(
        `document.querySelector('[data-ui="pane-grid"] [role="separator"]')?.getAttribute('aria-valuenow') === ${JSON.stringify(sepStateBefore.valuenow)}`,
      ),
    { label: 'Double-clicking separator restores default split sizes' },
  );

  // 6. Click "Alpha API" INSIDE Workspace A -> shows it independently (NOT opening Cross Squad!), even though it belongs to Cross Squad!
  await browser.clickSelector(`[data-workspace-id="${wsA.id}"] [data-session-id="${s1.id}"] button`);
  await browser.waitFor(
    () =>
      browser.evaluate<boolean>(
        `document.querySelectorAll('[data-ui="session-pane"]').length === 1 && document.querySelector('[data-ui="session-pane"]')?.getAttribute('data-pane-session-id') === ${JSON.stringify(s1.id)} && document.querySelector('[data-ui="pane-grid"]')?.getAttribute('data-pane-template') === 'single'`,
      ),
    { label: 'Clicking session inside Workspace opens it independently rather than as a pane' },
  );

  // Click Independent Chat too.
  await browser.clickSelector(`[data-workspace-id="${wsA.id}"] [data-session-id="${sSolo.id}"] button`);
  await browser.waitFor(
    () =>
      browser.evaluate<boolean>(
        `document.querySelectorAll('[data-ui="session-pane"]').length === 1 && document.querySelector('[data-ui="session-pane"]')?.getAttribute('data-pane-session-id') === ${JSON.stringify(sSolo.id)}`,
      ),
    { label: 'Clicking an independent session switches cleanly to standalone view' },
  );

  // 7. Re-open top-level Cross Squad from Panes tab -> restores its saved template and all 3 cross-workspace sessions, surviving page reload!
  await selectSidebarView(browser, 'panes');
  await browser.clickSelector('[data-ui="pane-open"]');
  await browser.waitFor(
    () =>
      browser.evaluate<boolean>(
        `document.querySelectorAll('[data-ui="session-pane"]').length >= 2 && document.querySelector('[data-ui="pane-grid"]')?.getAttribute('data-pane-template') === 'left-1-right-2'`,
      ),
    { label: 'Re-opening top-level Cross Squad restores saved left-1-right-2 grid template' },
  );

  await showDesktopPaneSession(browser, s3.id);
  await browser.send('Page.reload', { ignoreCache: true });
  await browser.waitFor(
    () =>
      browser.evaluate<boolean>(
        `document.querySelectorAll('[data-ui="session-pane"]').length >= 2 && document.querySelector('[data-ui="pane-grid"]')?.getAttribute('data-pane-template') === 'left-1-right-2'`,
      ),
    { label: 'Browser reload restores saved cross-workspace pane settings and layout template' },
  );
  await showDesktopPaneSession(browser, s3.id);

  assert.equal(
    browser.errors.length,
    0,
    `Expected zero browser/console errors, got: ${browser.errors.join(' | ')}`,
  );
});

async function dispatchTouchSwipe(
  browser: BrowserPage,
  fromX: number,
  fromY: number,
  toX: number,
  toY: number,
): Promise<void> {
  await browser.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [{ x: fromX, y: fromY, id: 1 }],
  });
  await new Promise((r) => setTimeout(r, 35));
  await browser.send('Input.dispatchTouchEvent', {
    type: 'touchMove',
    touchPoints: [{ x: Math.round((fromX + toX) / 2), y: Math.round((fromY + toY) / 2), id: 1 }],
  });
  await new Promise((r) => setTimeout(r, 35));
  await browser.send('Input.dispatchTouchEvent', {
    type: 'touchMove',
    touchPoints: [{ x: toX, y: toY, id: 1 }],
  });
  await new Promise((r) => setTimeout(r, 35));
  await browser.send('Input.dispatchTouchEvent', {
    type: 'touchEnd',
    touchPoints: [],
  });
  await new Promise((r) => setTimeout(r, 60));
}

test('browser e2e: mobile pane swipe defaults to pane-bar only, respects no-swipe regions, and obeys swipe mode setting', {
  timeout: 150_000,
}, async (t) => {
  const bin = findChromiumBinary();
  if (bin === null) {
    t.skip('No local Chromium binary found');
    return;
  }

  const b = await boot({
    wrappers: { adapters: [], adapterSpecs: [] },
    spec: demoSpec({ fast: true, noPermission: true }),
  });
  t.after(() => b.dispose());

  const ws = (await b.call<Workspace>('/api/workspaces', post({ name: 'Mobile Swipe' }))).body;
  const s1 = (await createTestSession(b, { workspaceId: ws.id, title: 'Pane One' })).body;
  const s2 = (await createTestSession(b, { workspaceId: ws.id, title: 'Pane Two' })).body;
  const s3 = (await createTestSession(b, { workspaceId: ws.id, title: 'Pane Three' })).body;
  const s4 = (await createTestSession(b, { workspaceId: ws.id, title: 'Pane Four' })).body;

  await b.call('/api/panes', {
    method: 'POST',
    body: JSON.stringify({
      id: 'pane_mobile_swipe',
      name: 'Mobile Quad',
      sessionIds: [s1.id, s2.id, s3.id, s4.id],
      settings: { template: 'grid-2x2', slots: [s1.id, s2.id, s3.id, s4.id] },
    }),
  });

  // Put a fenced code block inside Pane One so we can verify code horizontal scroll protection.
  await b.call(
    `/api/sessions/${s1.id}/prompt`,
    post({
      text: '```ts\nconst veryLongCodeLineForHorizontalScroll = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";\n```',
    }),
  );

  const browser = await BrowserPage.launch(bin, { width: 390, height: 844 });
  t.after(() => browser.close());
  await browser.send('Emulation.setDeviceMetricsOverride', {
    width: 390,
    height: 844,
    deviceScaleFactor: 2,
    mobile: true,
  });
  await browser.send('Emulation.setTouchEmulationEnabled', { enabled: true });
  await browser.send('Emulation.setEmitTouchEventsForMouse', {
    enabled: true,
    configuration: 'mobile',
  });

  await browser.goto(`${b.server.url}/pane/pane_mobile_swipe`);
  await browser.waitFor(
    () =>
      browser.evaluate<boolean>(
        `document.querySelectorAll('[data-ui="mobile-pane-dot"]').length === 2 && document.querySelector('[data-ui="pane-grid"]')?.getAttribute('data-swipe-mode') === 'bar'`,
      ),
    { label: 'Mobile pane renders 2 page dots and defaults to bar swipe mode', timeoutMs: 15_000 },
  );

  // 1. Default `'bar'` mode ignores body horizontal swipes on the pane grid.
  const bodyRect = await browser.evaluate<{ midX: number; midY: number }>(`(() => {
    const r = document.querySelector('[data-ui="pane-grid"]').getBoundingClientRect();
    return { midX: Math.round(r.left + r.width / 2), midY: Math.round(r.top + r.height * 0.75) };
  })()`);
  await dispatchTouchSwipe(browser, bodyRect.midX + 80, bodyRect.midY, bodyRect.midX - 80, bodyRect.midY);
  assert.equal(
    await browser.evaluate<string | null>(
      `document.querySelector('[data-ui="pane-grid"]')?.getAttribute('data-mobile-page')`,
    ),
    '0',
    'Body swipe must not switch mobile page while mode is Pane bar only',
  );

  // 2. Swiping left across the top WorkspacePaneBar advances to page 1.
  const barCoords = await browser.evaluate<{ rightX: number; leftX: number; midY: number }>(`(() => {
    const pager = document.querySelector('[data-ui="mobile-pane-pager"]').getBoundingClientRect();
    const bar = document.querySelector('[data-ui="workspace-pane-bar"]').getBoundingClientRect();
    return {
      rightX: Math.round(bar.right - 80),
      leftX: Math.round(bar.left + 80),
      midY: Math.round(pager.top + pager.height / 2),
    };
  })()`);
  await dispatchTouchSwipe(browser, barCoords.rightX, barCoords.midY, barCoords.leftX, barCoords.midY);
  await browser.waitFor(
    () =>
      browser.evaluate<boolean>(
        `document.querySelector('[data-ui="pane-grid"]')?.getAttribute('data-mobile-page') === '1'`,
      ),
    { label: 'Horizontal swipe across pane bar advances to page 2' },
  );

  // 3. Tapping page dot 0 switches back to page 0.
  await browser.clickSelector('[data-ui="mobile-pane-dot"][data-page-index="0"]');
  await browser.waitFor(
    () =>
      browser.evaluate<boolean>(
        `document.querySelector('[data-ui="pane-grid"]')?.getAttribute('data-mobile-page') === '0'`,
      ),
    { label: 'Clicking first page dot switches back to page 1' },
  );

  // 4. Switch swipe mode setting to 'anywhere' via unified Settings modal (General tab).
  await browser.clickSelector('[data-ui="workspace-pane-bar"] button[aria-label="Show conversations"]');
  // The compact drawer keeps Settings pinned in its footer.
  await browser.clickSelector('[data-ui="sidebar-settings-button"]');
  // Phones open on the section list and push the chosen section.
  await browser.clickSelector('[data-ui="settings-nav-general"]');
  await browser.waitFor(
    () =>
      browser.evaluate<boolean>(`document.querySelector('button[aria-label="Touch page swipe"]') !== null`),
    { label: 'Touch page swipe control renders in unified Settings' },
  );
  await browser.clickSelector('button[aria-label="Touch page swipe"]');
  await browser.waitFor(
    () =>
      browser.evaluate<boolean>(
        `document.querySelector('[data-slot="select-item"][data-value="anywhere"]') !== null`,
      ),
    { label: 'Swipe mode select items render' },
  );
  await browser.clickSelector('[data-slot="select-item"][data-value="anywhere"]');
  await browser.clickSelector('button[aria-label="Close settings"]');
  await browser.waitFor(
    () =>
      browser.evaluate<boolean>(
        `document.querySelector('[data-ui="pane-grid"]')?.getAttribute('data-swipe-mode') === 'anywhere'`,
      ),
    { label: 'Swipe mode updated to anywhere' },
  );

  // Guarded body swipe starting inside `<pre data-no-swipe="true">` must NOT switch pages.
  const preCoords = await browser.evaluate<{ x: number; y: number } | null>(`(() => {
    const pre = document.querySelector('[data-ui="pane-grid"] pre[data-no-swipe="true"]');
    if (!pre) return null;
    const r = pre.getBoundingClientRect();
    return { x: Math.round(r.left + Math.min(r.width - 10, 220)), y: Math.round(r.top + r.height / 2) };
  })()`);
  if (preCoords !== null) {
    await dispatchTouchSwipe(browser, preCoords.x, preCoords.y, Math.max(40, preCoords.x - 160), preCoords.y);
    assert.equal(
      await browser.evaluate<string | null>(
        `document.querySelector('[data-ui="pane-grid"]')?.getAttribute('data-mobile-page')`,
      ),
      '0',
      'Swipe starting inside a code block must not change mobile page even in anywhere mode',
    );
  }

  // Body swipe from non-interactive pane area switches page in `'anywhere'` mode.
  await dispatchTouchSwipe(browser, bodyRect.midX + 90, bodyRect.midY, bodyRect.midX - 90, bodyRect.midY);
  await browser.waitFor(
    () =>
      browser.evaluate<boolean>(
        `document.querySelector('[data-ui="pane-grid"]')?.getAttribute('data-mobile-page') === '1'`,
      ),
    { label: 'Guarded body swipe advances to page 2 in anywhere mode' },
  );

  // 5. Switch swipe mode to `'off'` via unified Settings modal -> bar swipe must not move page back.
  await browser.clickSelector('[data-ui="workspace-pane-bar"] button[aria-label="Show conversations"]');
  await browser.clickSelector('[data-ui="sidebar-settings-button"]');
  await browser.clickSelector('[data-ui="settings-nav-general"]');
  await browser.waitFor(() =>
    browser.evaluate<boolean>(`document.querySelector('button[aria-label="Touch page swipe"]') !== null`),
  );
  await browser.clickSelector('button[aria-label="Touch page swipe"]');
  await browser.waitFor(() =>
    browser.evaluate<boolean>(
      `document.querySelector('[data-slot="select-item"][data-value="off"]') !== null`,
    ),
  );
  await browser.clickSelector('[data-slot="select-item"][data-value="off"]');
  await browser.clickSelector('button[aria-label="Close settings"]');
  await browser.waitFor(
    () =>
      browser.evaluate<boolean>(
        `document.querySelector('[data-ui="pane-grid"]')?.getAttribute('data-swipe-mode') === 'off'`,
      ),
    { label: 'Swipe mode updated to off' },
  );
  await dispatchTouchSwipe(browser, barCoords.leftX, barCoords.midY, barCoords.rightX, barCoords.midY);
  assert.equal(
    await browser.evaluate<string | null>(
      `document.querySelector('[data-ui="pane-grid"]')?.getAttribute('data-mobile-page')`,
    ),
    '1',
    'Bar swipe must stay disabled when swipe mode is Off',
  );

  assert.equal(
    browser.errors.length,
    0,
    `Expected zero browser/console errors, got: ${browser.errors.join(' | ')}`,
  );
});
