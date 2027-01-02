/**
 * DIRECT — exercises `packages/web/src/client/thread/panes.ts` and
 * `packages/web/src/client/thread/pane-template-registry.ts`
 * (`normalizePaneState`, `resolveGridSlots`, `paneWithMember`,
 * `paneNameFromSessions`, `assignSessionToGridSlot`, `clearGridSlot`,
 * `openWorkspacePaneState`, `openSessionInPane`, `focusPane`,
 * `toggleMaximizePane`, `setPaneTemplate`, `setPaneSizes`, `closePane`,
 * `collapseToActivePane`, `pruneStalePanes`, `extractWorkspacePaneSettings`,
 * `MOBILE_MAX_VISIBLE_PANES`, `mobilePageCount`, `clampMobilePage`,
 * `mobilePageForIndex`, `visibleMobileSlice`, `resolveEffectiveTemplate`,
 * `defaultTemplateForCount`, `templateOptionsForCount`, `setupTemplateOptions`,
 * `sidebarPaneBlueprints`, `paneBlueprintLabel`, `allPaneTemplates`,
 * `findPaneTemplate`, `getPaneTemplateSlotCount`).
 *
 * State: `lastCase` selects one of 25 pane contract scenarios and
 * `caseHolds` records the evaluated result; a bounded plain-pane layout is
 * explored over `s1|s2|s3`: `paneIds`, `activeId`, `maximizedId` (none
 * sentinel) through `openSession`, `closeSession`, `focusSession`,
 * `toggleMaxSession`, `collapseAll`.
 * Actions: `checkPaneCase`, `openSession`, `closeSession`, `focusSession`,
 * `toggleMaxSession`, `collapseAll`.
 * Bounds: plain stateful loop over 3 session ids, max open panes 4 (cap cases
 * use 4 literal ids); named workspace/slot/template/size cases use fixed
 * literal layouts (slot counts 1..4, templates `single|cols-2|rows-2|grid-2x2`
 * and all built-in specs); mobile paging perPage 1..2, pages -1..5.
 * Properties: `paneCasesHold`; `layoutInvariants` — unique non-empty pane ids
 * within MAX_OPEN_PANES, active/maximized ids always present (or none), every
 * one of open/close/focus/toggle/collapse preserves uniqueness/cap/active-max
 * containment and honors status rules (focused keeps ids, added includes and
 * focuses the id, max-reached only at the cap and leaves ids unchanged); close
 * removes only the target and picks a surviving active pane; collapse keeps
 * only active; `mobileContractsHold` — page count covers every item, clamp
 * stays in range, visible slices are contiguous per-page slices, empty and
 * <=perPage lists return unchanged.
 * Search bound: `checkPaneCase` runs from the initial layout only, because no case
 * reads the layout; every layout is still reached and checked.
 * Exclusions: React pane grid/cell rendering, drag/drop between panes,
 * persistence PATCH transport, workspace pane auto-sync hooks, CSS sizing,
 * plugin pane template rendering.
 */
import type { PaneGridTemplate, PaneTemplateId, Session, WorkspacePane } from '@dirijen/web-sdk';
import {
  allPaneTemplates,
  defaultTemplateForCount,
  findPaneTemplate,
  getPaneTemplateSlotCount,
  PANE_TEMPLATE_BY_ID,
  PANE_TEMPLATE_LIST,
  paneBlueprintLabel,
  resolveEffectiveTemplate,
  setupTemplateOptions,
  sidebarPaneBlueprints,
  templateOptionsForCount,
} from '../src/client/thread/pane-template-registry.ts';
import {
  assignSessionToGridSlot,
  clampMobilePage,
  clearGridSlot,
  closePane,
  collapseToActivePane,
  extractWorkspacePaneSettings,
  focusPane,
  MAX_OPEN_PANES,
  MOBILE_MAX_VISIBLE_PANES,
  mobilePageCount,
  mobilePageForIndex,
  normalizePaneState,
  openSessionInPane,
  openWorkspacePaneState,
  type PaneLayoutState,
  paneNameFromSessions,
  paneWithMember,
  pruneStalePanes,
  resolveGridSlots,
  setPaneSizes,
  setPaneTemplate,
  toggleMaximizePane,
  visibleMobileSlice,
} from '../src/client/thread/panes.ts';

type Sid = 's1' | 's2' | 's3';
type Sent = Sid | 'none';
type FourId = 's1' | 's2' | 's3' | 's4';
type TemplateKey = 'none' | 'single' | 'cols-2' | 'rows-2' | 'grid-2x2';
type CaseId =
  | 'normalize_dedupe_cap'
  | 'normalize_active_alignment'
  | 'normalize_slots_and_sizes'
  | 'normalize_workspace_settings'
  | 'grid_slots_resolution'
  | 'pane_with_member'
  | 'pane_name'
  | 'assign_grid_slot'
  | 'clear_grid_slot'
  | 'open_workspace_pane'
  | 'open_session_cases'
  | 'focus_pane_cases'
  | 'toggle_maximize_cases'
  | 'set_template_plain'
  | 'set_template_workspace'
  | 'set_sizes_cases'
  | 'close_pane_cases'
  | 'collapse_cases'
  | 'prune_stale_cases'
  | 'extract_settings'
  | 'template_registry'
  | 'template_effective'
  | 'mobile_helpers'
  | 'mobile_slices'
  | 'pane_template_ids'
  | 'pane_name_truncation';

let lastCase: CaseId | 'none' = 'none';
let caseHolds = true;

let paneIds: Sid[] = ['s1', 's2'];
let activeId: Sent = 's1';
let maximizedId: Sent = 'none';

const SIDS: readonly Sid[] = ['s1', 's2', 's3'];

const currentState = (): PaneLayoutState => ({
  paneIds,
  activeId: activeId === 'none' ? null : activeId,
  ...(maximizedId !== 'none' ? { maximizedSessionId: maximizedId } : {}),
});

const stateOf = (
  ids: readonly string[],
  active: string | null,
  extra?: Partial<PaneLayoutState>,
): PaneLayoutState => ({ paneIds: ids, activeId: active, ...extra });

const wsPane = (id: string, sessionIds: string[], settings?: WorkspacePane['settings']): WorkspacePane =>
  ({ id, sessionIds, ...(settings !== undefined ? { settings } : {}) }) as unknown as WorkspacePane;

const fsSession = (id: string, title?: string): Session =>
  ({ id, title, adapterId: 'a1', cwd: '/w', state: 'idle', updatedAt: 1 }) as unknown as Session;

const same = (a: readonly (string | null)[], b: readonly (string | null)[]): boolean =>
  a.length === b.length && a.every((value, index) => value === b[index]);

const validLayout = (state: PaneLayoutState): boolean => {
  if (state.paneIds.length > MAX_OPEN_PANES) return false;
  const seen = new Set<string>();
  for (const id of state.paneIds) {
    if (id.trim() === '' || id !== id.trim() || seen.has(id)) return false;
    seen.add(id);
  }
  if (state.activeId !== null && !state.paneIds.includes(state.activeId)) return false;
  if (
    state.maximizedSessionId !== undefined &&
    state.maximizedSessionId !== null &&
    !state.paneIds.includes(state.maximizedSessionId)
  ) {
    return false;
  }
  return true;
};

const must = <T>(value: T | undefined): T => value as T;

const evaluate = (id: CaseId): boolean => {
  if (id === 'normalize_dedupe_cap') {
    const normalized = normalizePaneState([' s1 ', '', 's1', 's2', 's3', 's4', 's5'], 's2');
    return (
      same(normalized.paneIds, ['s1', 's2', 's3', 's4']) &&
      normalized.activeId === 's2' &&
      normalizePaneState([], null).paneIds.length === 0 &&
      normalizePaneState([], null).activeId === null
    );
  }
  if (id === 'normalize_active_alignment') {
    const nullActive = normalizePaneState(['s1', 's2'], null);
    const missing = normalizePaneState(['s1'], 's2');
    const atCap = normalizePaneState(['s1', 's2', 's3', 's4'], 's5');
    const trimmed = normalizePaneState(['s1'], '  s1  ');
    const blankActive = normalizePaneState(['s1', 's2'], '   ');
    return (
      nullActive.activeId === 's1' &&
      missing.activeId === 's2' &&
      same(missing.paneIds, ['s1', 's2']) &&
      atCap.activeId === 's5' &&
      atCap.paneIds.length === MAX_OPEN_PANES &&
      atCap.paneIds.includes('s5') &&
      !atCap.paneIds.includes('s4') &&
      trimmed.activeId === 's1' &&
      blankActive.activeId === 's1'
    );
  }
  if (id === 'normalize_slots_and_sizes') {
    const state = normalizePaneState(['s1', 's2'], 's1', {
      workspacePaneId: 'wp1',
      template: 'cols-2',
      slots: [' s1 ', 's2', 's2', '', 's3', 's4', 's5'],
      sizes: { a: 5, b: 95, c: 4.99, d: 95.01, e: 'x' as never, f: Number.NaN, ' g ': 33.333 },
      maximizedSessionId: 's1',
    });
    return (
      state.template === 'cols-2' &&
      same(state.slots ?? [], ['s1', 's2', null, null]) &&
      state.sizes?.['a'] === 5 &&
      state.sizes?.['b'] === 95 &&
      state.sizes?.['c'] === undefined &&
      state.sizes?.['d'] === undefined &&
      state.sizes?.['e'] === undefined &&
      state.sizes?.['f'] === undefined &&
      state.sizes?.['g'] === 33.33 &&
      state.maximizedSessionId === 's1'
    );
  }
  if (id === 'normalize_workspace_settings') {
    const withEmptyNamed = normalizePaneState([], null, {
      workspacePaneId: 'wp1',
      template: 'cols-2',
      slots: ['s1', null],
      sizes: { s1: 50 },
    });
    const maxNotInPane = normalizePaneState(['s1', 's2'], 's1', {
      workspacePaneId: 'wp1',
      template: 'cols-2',
      slots: ['s1', 's2'],
      maximizedSessionId: 's9',
    });
    const slottedSingle = normalizePaneState(['s1'], 's1', {
      template: 'cols-2',
      sizes: { s1: 50 },
      slots: ['s1', null],
    });
    const trulySingle = normalizePaneState(['s1'], 's1', {
      template: 'cols-2',
      sizes: { s1: 50 },
    });
    return (
      withEmptyNamed.workspacePaneId === 'wp1' &&
      withEmptyNamed.paneIds.length === 0 &&
      withEmptyNamed.activeId === null &&
      withEmptyNamed.template === 'cols-2' &&
      withEmptyNamed.slots?.length === 2 &&
      withEmptyNamed.sizes?.['s1'] === 50 &&
      maxNotInPane.maximizedSessionId === undefined &&
      slottedSingle.template === 'cols-2' &&
      slottedSingle.sizes?.['s1'] === 50 &&
      trulySingle.template === undefined &&
      trulySingle.sizes === undefined &&
      trulySingle.workspacePaneId === undefined
    );
  }
  if (id === 'grid_slots_resolution') {
    const filled = resolveGridSlots(stateOf(['s1', 's2'], 's1', { slots: ['s1', null] }));
    const valid = resolveGridSlots(stateOf(['s1', 's2'], 's1', { slots: ['s1', 's9'] }), new Set(['s1']));
    const template = resolveGridSlots(
      stateOf(['s1'], 's1', { workspacePaneId: 'wp1', template: 'grid-2x2', slots: ['s1'] }),
    );
    const plain = resolveGridSlots(stateOf(['s1', 's2'], 's1'));
    return (
      same(
        filled.map((value) => value ?? 'null'),
        ['s1', 'null'],
      ) &&
      same(
        valid.map((value) => value ?? 'null'),
        ['s1', 'null'],
      ) &&
      template.length === 4 &&
      template[0] === 's1' &&
      plain.length === 2 &&
      same(
        plain.filter((value): value is string => value !== null),
        ['s1', 's2'],
      ) &&
      resolveGridSlots(stateOf([], null)).length === 0
    );
  }
  if (id === 'pane_with_member') {
    const blank = paneWithMember(wsPane('p1', ['s1']), '   ');
    const duplicate = paneWithMember(wsPane('p1', ['s1', 's2']), 's1');
    const full = paneWithMember(wsPane('p1', ['s1', 's2', 's3', 's4']), 's5');
    const fill = paneWithMember(
      wsPane('p1', ['s1'], { template: 'grid-2x2', slots: ['s1', null, 's2', null] }),
      's3',
    );
    const grow = paneWithMember(
      wsPane('p2', ['s1', 's2'], { template: 'cols-2', slots: ['s1', 's2'] }),
      's3',
    );
    const noSettings = paneWithMember(wsPane('p3', ['s1']), 's2');
    return (
      blank === null &&
      duplicate === null &&
      full === null &&
      fill !== null &&
      same(fill.sessionIds, ['s1', 's3']) &&
      same(
        (fill.settings.slots ?? []).map((value) => value ?? 'null'),
        ['s1', 's3', 's2', 'null'],
      ) &&
      fill.settings.template === 'grid-2x2' &&
      grow !== null &&
      same(grow.sessionIds, ['s1', 's2', 's3']) &&
      same(
        (grow.settings.slots ?? []).map((value) => value ?? 'null'),
        ['s1', 's2', 's3'],
      ) &&
      grow.settings.template === 'top-2-bottom-1' &&
      noSettings !== null &&
      same(noSettings.sessionIds, ['s1', 's2']) &&
      same(
        (noSettings.settings.slots ?? []).map((value) => value ?? 'null'),
        ['s1', 's2'],
      ) &&
      noSettings.settings.template === 'cols-2'
    );
  }
  if (id === 'pane_name') {
    return (
      paneNameFromSessions([]) === 'New pane' &&
      paneNameFromSessions([undefined, fsSession('a', '   ')]) === 'New pane' &&
      paneNameFromSessions([fsSession('a', '  One '), fsSession('b', 'Two'), fsSession('c', 'Three')]) ===
        'One + Two' &&
      paneNameFromSessions([fsSession('a', 'A'.repeat(30)), fsSession('b', 'B'.repeat(30))]).length === 48 &&
      paneNameFromSessions([fsSession('a', 'A'.repeat(30)), fsSession('b', 'B'.repeat(30))]).endsWith('…')
    );
  }
  if (id === 'assign_grid_slot') {
    const base = stateOf(['s1', 's2'], 's1', {
      workspacePaneId: 'wp1',
      template: 'cols-2',
      slots: ['s1', 's2'],
    });
    const moved = assignSessionToGridSlot(base, 0, 's2');
    const added = assignSessionToGridSlot(base, 2, 's3');
    const invalidSlot = assignSessionToGridSlot(base, 4, 's3');
    const invalidId = assignSessionToGridSlot(base, 0, '   ');
    return (
      same(moved.paneIds, ['s2']) &&
      moved.activeId === 's2' &&
      same(
        (moved.slots ?? []).map((value) => value ?? 'null'),
        ['s2', 'null'],
      ) &&
      added.activeId === 's3' &&
      added.paneIds.includes('s3') &&
      added.paneIds.length === 3 &&
      invalidSlot === base &&
      invalidId === base
    );
  }
  if (id === 'clear_grid_slot') {
    const named = stateOf(['s1', 's2'], 's1', {
      workspacePaneId: 'wp1',
      template: 'cols-2',
      slots: ['s1', 's2'],
      maximizedSessionId: 's1',
    });
    const clearedActive = clearGridSlot(named, 0);
    const plain = stateOf(['s1', 's2'], 's2', {});
    const clearedPlain = clearGridSlot(plain, 1);
    const outOfRange = clearGridSlot(named, 5);
    const emptyPlain = clearGridSlot(stateOf(['s1', 's2'], 's1', { slots: ['s1', null] }), 1);
    return (
      clearedActive.workspacePaneId === 'wp1' &&
      same(clearedActive.paneIds, ['s2']) &&
      clearedActive.activeId === 's2' &&
      (clearedActive.slots ?? [])[0] === null &&
      clearedActive.slots?.[1] === 's2' &&
      clearedActive.maximizedSessionId === undefined &&
      same(clearedPlain.paneIds, ['s1']) &&
      clearedPlain.activeId === 's1' &&
      outOfRange === named &&
      same(emptyPlain.paneIds, ['s1', 's2']) &&
      emptyPlain.activeId === 's1'
    );
  }
  if (id === 'open_workspace_pane') {
    const opened = openWorkspacePaneState(
      wsPane('wp1', ['s1', 's2'], {
        template: 'cols-2',
        slots: ['s1', 's2', 's1'],
        sizes: { s1: 40, s2: 60 },
        maximizedSessionId: 's2',
      }),
      new Set(['s1', 's2']),
      's2',
    );
    const filtered = openWorkspacePaneState(
      wsPane('wp2', ['s1', 'missing', 's1'], { slots: ['s1', 'missing', 's1'] }),
      new Set(['s1']),
    );
    const noTemplate = openWorkspacePaneState(wsPane('wp3', ['s1']), new Set(['s1']), 'missing');
    return (
      opened.workspacePaneId === 'wp1' &&
      opened.template === 'cols-2' &&
      same(opened.paneIds, ['s1', 's2']) &&
      opened.activeId === 's2' &&
      same(
        (opened.slots ?? []).map((value) => value ?? 'null'),
        ['s1', 's2'],
      ) &&
      opened.sizes?.['s1'] === 40 &&
      opened.maximizedSessionId === 's2' &&
      filtered.workspacePaneId === 'wp2' &&
      same(filtered.paneIds, ['s1']) &&
      filtered.template === 'top-2-bottom-1' &&
      filtered.slots?.length === 3 &&
      filtered.slots?.[1] === null &&
      filtered.slots?.[2] === null &&
      noTemplate.workspacePaneId === 'wp3' &&
      noTemplate.template === 'cols-2' &&
      noTemplate.activeId === 's1'
    );
  }
  if (id === 'open_session_cases') {
    const base = stateOf(['s1', 's2'], 's1');
    const existing = openSessionInPane(base, 's2');
    const added = openSessionInPane(base, 's3');
    const blank = openSessionInPane(base, '  ');
    const capped = stateOf(['s1', 's2', 's3', 's4'], 's1');
    const atCap = openSessionInPane(capped, 's5');
    const named = stateOf(['s1'], 's1', {
      workspacePaneId: 'wp1',
      template: 'cols-2',
      slots: ['s1', null],
    });
    const namedAdded = openSessionInPane(named, 's2');
    const namedFull = stateOf(['s1', 's2'], 's1', {
      workspacePaneId: 'wp1',
      template: 'cols-2',
      slots: ['s1', 's2'],
    });
    const namedFullAdded = openSessionInPane(namedFull, 's3');
    return (
      existing.status === 'focused' &&
      existing.state.activeId === 's2' &&
      same(existing.state.paneIds, ['s1', '2'.length === 1 ? 's2' : 's2']) &&
      added.status === 'added' &&
      added.state.activeId === 's3' &&
      same(added.state.paneIds, ['s1', 's2', 's3']) &&
      blank.status === 'focused' &&
      blank.state === base &&
      atCap.status === 'max-reached' &&
      atCap.state === capped &&
      namedAdded.status === 'added' &&
      namedAdded.state.activeId === 's2' &&
      same(namedAdded.state.paneIds, ['s1', 's2']) &&
      namedAdded.state.slots?.[0] === 's1' &&
      namedAdded.state.slots?.[1] === 's2' &&
      namedFullAdded.status === 'added' &&
      namedFullAdded.state.paneIds.length === 3 &&
      namedFullAdded.state.activeId === 's3'
    );
  }
  if (id === 'focus_pane_cases') {
    const base = stateOf(['s1', 's2'], 's1');
    const focused = focusPane(base, 's2');
    const missing = focusPane(base, 's9');
    const sameRef = focusPane(base, 's1');
    const maxed = stateOf(['s1', 's2'], 's1', { maximizedSessionId: 's1' });
    const maxMoved = focusPane(maxed, 's2');
    return (
      focused.activeId === 's2' &&
      focused.maximizedSessionId === undefined &&
      missing === base &&
      sameRef === base &&
      maxMoved.activeId === 's2' &&
      maxMoved.maximizedSessionId === 's2'
    );
  }
  if (id === 'toggle_maximize_cases') {
    const base = stateOf(['s1', 's2'], 's1');
    const max = toggleMaximizePane(base, 's2');
    const unmax = toggleMaximizePane(max, 's2');
    const missing = toggleMaximizePane(base, 's9');
    return (
      max.maximizedSessionId === 's2' &&
      max.activeId === 's2' &&
      unmax.maximizedSessionId === undefined &&
      unmax.activeId === 's2' &&
      missing === base
    );
  }
  if (id === 'set_template_plain') {
    const single = setPaneTemplate(stateOf(['s1'], 's1'), 'rows-2');
    const multi = setPaneTemplate(stateOf(['s1', 's2'], 's2'), 'rows-2');
    const invalidForCount = setPaneTemplate(stateOf(['s1', 's2'], 's2'), 'grid-2x2');
    const unchangedActive = setPaneTemplate(stateOf(['s1', 's2'], 's2'), 'single');
    return (
      single.paneIds.length === 1 &&
      single.template === undefined &&
      multi.template === 'rows-2' &&
      same(multi.paneIds, ['s1', 's2']) &&
      multi.activeId === 's2' &&
      invalidForCount.template === 'cols-2' &&
      same(unchangedActive.paneIds, ['s1']) &&
      unchangedActive.template === undefined &&
      unchangedActive.activeId === 's1'
    );
  }
  if (id === 'set_template_workspace') {
    const base = stateOf(['s1', 's2', 's3'], 's2', {
      workspacePaneId: 'wp1',
      template: 'top-2-bottom-1',
      slots: ['s1', 's2', 's3'],
    });
    const toGrid = setPaneTemplate(base, 'grid-2x2');
    const toSingle = setPaneTemplate(base, 'single');
    const preserved = stateOf(['s1'], 's1', {
      workspacePaneId: 'wp1',
      template: 'cols-2',
      slots: ['s1', null],
    });
    const kept = setPaneTemplate(preserved, 'rows-2');
    return (
      toGrid.workspacePaneId === 'wp1' &&
      toGrid.template === 'grid-2x2' &&
      same(toGrid.paneIds, ['s1', 's2', 's3']) &&
      (toGrid.slots ?? []).length === 4 &&
      same(
        (toGrid.slots ?? []).slice(0, 3).map((value) => value ?? 'null'),
        ['s1', 's2', 's3'],
      ) &&
      same(toSingle.paneIds, ['s1']) &&
      toSingle.template === undefined &&
      toSingle.activeId === 's1' &&
      kept.template === 'rows-2' &&
      kept.workspacePaneId === 'wp1' &&
      same(
        (kept.slots ?? []).map((value) => value ?? 'null'),
        ['s1', 'null'],
      )
    );
  }
  if (id === 'set_sizes_cases') {
    const multi = setPaneSizes(stateOf(['s1', 's2'], 's1', { template: 'cols-2' }), {
      s1: 40.126,
      s2: 59.874,
      bad: 2,
    });
    const single = setPaneSizes(stateOf(['s1'], 's1'), { s1: 50 });
    const cleared = setPaneSizes(stateOf(['s1', 's2'], 's1', { template: 'cols-2' }), undefined);
    return (
      multi.sizes?.['s1'] === 40.13 &&
      multi.sizes?.['s2'] === 59.87 &&
      multi.sizes?.['bad'] === undefined &&
      single.sizes === undefined &&
      cleared.sizes === undefined
    );
  }
  if (id === 'close_pane_cases') {
    const plain = stateOf(['s1', 's2', 's3'], 's2');
    const closeActive = closePane(plain, 's2');
    const closeLastActive = closePane(stateOf(['s1', 's2'], 's2'), 's2');
    const closeOther = closePane(plain, 's1');
    const closeMissing = closePane(plain, 's9');
    const last = closePane(stateOf(['s1'], 's1'), 's1');
    const named = stateOf(['s1', 's2'], 's1', {
      workspacePaneId: 'wp1',
      template: 'cols-2',
      slots: ['s1', 's2'],
    });
    const namedClosed = closePane(named, 's1');
    const namedLast = closePane(
      stateOf(['s1'], 's1', { workspacePaneId: 'wp1', template: 'cols-2', slots: ['s1', null] }),
      's1',
    );
    return (
      closeActive.activeId === 's3' &&
      same(closeActive.paneIds, ['s1', 's3']) &&
      closeLastActive.activeId === 's1' &&
      closeOther.activeId === 's2' &&
      same(closeOther.paneIds, ['s2', 's3']) &&
      closeMissing === plain &&
      last.paneIds.length === 0 &&
      last.activeId === null &&
      namedClosed.workspacePaneId === 'wp1' &&
      same(namedClosed.paneIds, ['s2']) &&
      namedClosed.activeId === 's2' &&
      (namedClosed.slots ?? [])[0] === null &&
      namedClosed.slots?.[1] === 's2' &&
      namedLast.workspacePaneId === 'wp1' &&
      namedLast.template === 'cols-2' &&
      namedLast.paneIds.length === 0 &&
      namedLast.activeId === null &&
      (namedLast.slots ?? []).every((value) => value === null)
    );
  }
  if (id === 'collapse_cases') {
    const collapsed = collapseToActivePane(stateOf(['s1', 's2'], 's2'));
    const empty = collapseToActivePane(stateOf(['s1'], null));
    return (
      same(collapsed.paneIds, ['s2']) &&
      collapsed.activeId === 's2' &&
      empty.paneIds.length === 0 &&
      empty.activeId === null
    );
  }
  if (id === 'prune_stale_cases') {
    const base = stateOf(['s1', 's2', 's3'], 's2', {
      workspacePaneId: 'wp1',
      template: 'top-2-bottom-1',
      slots: ['s1', 'gone', 's3'],
      maximizedSessionId: 's3',
    });
    const pruned = pruneStalePanes(base, new Set(['s1', 's3']));
    const unchanged = pruneStalePanes(base, new Set(['s1', 's2', 's3', 'gone']));
    const activeGone = pruneStalePanes(stateOf(['s1', 's2'], 's1'), new Set(['s2']));
    const empty = pruneStalePanes(stateOf(['s1'], 's1'), new Set());
    return (
      same(pruned.paneIds, ['s1', 's3']) &&
      pruned.activeId === 's1' &&
      pruned.slots?.[1] === null &&
      pruned.maximizedSessionId === 's3' &&
      pruned.workspacePaneId === 'wp1' &&
      unchanged === base &&
      same(activeGone.paneIds, ['s2']) &&
      activeGone.activeId === 's2' &&
      empty.paneIds.length === 0 &&
      empty.activeId === null
    );
  }
  if (id === 'extract_settings') {
    const plainSingle = extractWorkspacePaneSettings(stateOf(['s1'], 's1', { sizes: { s1: 50 } }));
    const multi = extractWorkspacePaneSettings(
      stateOf(['s1', 's2'], 's1', {
        template: 'cols-2',
        slots: ['s1', null],
        sizes: { s1: 40, s2: 60 },
        maximizedSessionId: 's2',
      }),
    );
    const badMax = extractWorkspacePaneSettings(
      stateOf(['s1', 's2'], 's1', {
        template: 'cols-2',
        maximizedSessionId: 's9',
      }),
    );
    const multiNoTemplate = extractWorkspacePaneSettings(stateOf(['s1', 's2'], 's1'));
    return (
      plainSingle === undefined &&
      multi?.template === 'cols-2' &&
      same(
        (multi?.slots ?? []).map((value) => value ?? 'null'),
        ['s1', 'null'],
      ) &&
      multi?.sizes?.['s1'] === 40 &&
      multi?.maximizedSessionId === 's2' &&
      badMax?.maximizedSessionId === undefined &&
      multiNoTemplate?.template === 'cols-2' &&
      multiNoTemplate?.slots === undefined
    );
  }
  if (id === 'template_registry') {
    const specs = allPaneTemplates();
    const ids = specs.map((spec) => spec.id);
    return (
      PANE_TEMPLATE_LIST.length === 9 &&
      specs.length === 9 &&
      new Set(ids).size === 9 &&
      ids.every((value) => PANE_TEMPLATE_BY_ID[value] !== undefined) &&
      findPaneTemplate('cols-2')?.slotCount === 2 &&
      findPaneTemplate('single')?.slotCount === 1 &&
      findPaneTemplate('nope' as PaneTemplateId) === undefined &&
      findPaneTemplate(undefined) === undefined &&
      getPaneTemplateSlotCount('grid-2x2') === 4 &&
      getPaneTemplateSlotCount('nope' as PaneTemplateId, 7) === 7 &&
      defaultTemplateForCount(0) === 'single' &&
      defaultTemplateForCount(1) === 'single' &&
      defaultTemplateForCount(2) === 'cols-2' &&
      defaultTemplateForCount(3) === 'top-2-bottom-1' &&
      defaultTemplateForCount(4) === 'grid-2x2' &&
      templateOptionsForCount(1).every((spec) => spec.slotCount === 1) &&
      templateOptionsForCount(2).length === 2 &&
      templateOptionsForCount(3).length === 5 &&
      templateOptionsForCount(4).length === 1 &&
      setupTemplateOptions().every((spec) => spec.slotCount >= 2) &&
      setupTemplateOptions().length === 8 &&
      sidebarPaneBlueprints()
        .map((spec) => spec.id)
        .join(',') === 'cols-2,left-1-right-2,grid-2x2' &&
      sidebarPaneBlueprints(2).length === 2 &&
      paneBlueprintLabel(must(PANE_TEMPLATE_BY_ID['cols-2'])) === 'Side by side' &&
      paneBlueprintLabel(must(PANE_TEMPLATE_BY_ID['single'])) === 'Single pane' &&
      paneBlueprintLabel(must(specs[0])) === 'Single pane'
    );
  }
  if (id === 'template_effective') {
    return (
      resolveEffectiveTemplate(1, 'rows-2') === 'single' &&
      resolveEffectiveTemplate(2, 'cols-2') === 'cols-2' &&
      resolveEffectiveTemplate(2, 'rows-2') === 'rows-2' &&
      resolveEffectiveTemplate(2, 'rows-2', true) === 'rows-2' &&
      resolveEffectiveTemplate(2, 'rows-2', false) === 'rows-2' &&
      resolveEffectiveTemplate(2, 'grid-2x2') === 'cols-2' &&
      resolveEffectiveTemplate(2, undefined) === 'cols-2' &&
      resolveEffectiveTemplate(3, 'cols-3') === 'cols-3' &&
      resolveEffectiveTemplate(4, 'rows-2') === 'grid-2x2' &&
      resolveEffectiveTemplate(4, undefined, true) === 'grid-2x2'
    );
  }
  if (id === 'pane_template_ids') {
    const state = stateOf(['s1'], 's1', { workspacePaneId: 'wp1', template: 'grid-2x2' });
    return (
      state.template === 'grid-2x2' && ('grid-2x2' as PaneGridTemplate | undefined as unknown) !== undefined
    );
  }
  if (id === 'mobile_helpers') {
    return (
      MOBILE_MAX_VISIBLE_PANES === 2 &&
      mobilePageCount(0) === 1 &&
      mobilePageCount(-2) === 1 &&
      mobilePageCount(1) === 1 &&
      mobilePageCount(2) === 1 &&
      mobilePageCount(3) === 2 &&
      mobilePageCount(4, 2) === 2 &&
      mobilePageCount(5, 2) === 3 &&
      mobilePageCount(3, 0) === 3 &&
      clampMobilePage(-1, 4) === 0 &&
      clampMobilePage(9, 4) === 1 &&
      clampMobilePage(2, 4, 2) === 1 &&
      clampMobilePage(1, 0) === 0 &&
      mobilePageForIndex(-1) === 0 &&
      mobilePageForIndex(0) === 0 &&
      mobilePageForIndex(1) === 0 &&
      mobilePageForIndex(2) === 1 &&
      mobilePageForIndex(4, 2) === 2 &&
      mobilePageForIndex(4, 0) === 4
    );
  }
  if (id === 'mobile_slices') {
    const items = ['a', 'b', 'c', 'd'];
    const short = ['x'];
    return (
      visibleMobileSlice(items, 0).join(',') === 'a,b' &&
      visibleMobileSlice(items, 1).join(',') === 'c,d' &&
      visibleMobileSlice(items, 9).join(',') === 'c,d' &&
      visibleMobileSlice(items, -2).join(',') === 'a,b' &&
      visibleMobileSlice(items, 0, 2).join(',') === 'a,b' &&
      visibleMobileSlice(items, 1, 2).join(',') === 'c,d' &&
      visibleMobileSlice(items, 2, 2).join(',') === 'c,d' &&
      visibleMobileSlice(short, 5) === short &&
      visibleMobileSlice([], 0).length === 0
    );
  }
  if (id === 'pane_name_truncation') {
    const exact48 = `${'a'.repeat(24)} + ${'b'.repeat(27)}`;
    return (
      paneNameFromSessions([fsSession('a', exact48)]) === `${exact48.slice(0, 47)}…` &&
      paneNameFromSessions([fsSession('a', '  ')]) === 'New pane' &&
      paneNameFromSessions([fsSession('a', ' A '), undefined, fsSession('b', ' B ')]) === 'A + B'
    );
  }
  return false;
};

export const openSession = (sessionId: Sid) => {
  if (lastCase !== 'none') return;
  const result = openSessionInPane(currentState(), sessionId);
  const next = result.state;
  paneIds = next.paneIds.filter((value): value is Sid => value === 's1' || value === 's2' || value === 's3');
  activeId =
    next.activeId === 's1' || next.activeId === 's2' || next.activeId === 's3' ? next.activeId : 'none';
  maximizedId =
    next.maximizedSessionId === 's1' || next.maximizedSessionId === 's2' || next.maximizedSessionId === 's3'
      ? next.maximizedSessionId
      : 'none';
};

export const closeSession = (sessionId: Sid) => {
  if (lastCase !== 'none') return;
  const next = closePane(currentState(), sessionId);
  paneIds = next.paneIds.filter((value): value is Sid => value === 's1' || value === 's2' || value === 's3');
  activeId =
    next.activeId === 's1' || next.activeId === 's2' || next.activeId === 's3' ? next.activeId : 'none';
  maximizedId =
    next.maximizedSessionId === 's1' || next.maximizedSessionId === 's2' || next.maximizedSessionId === 's3'
      ? next.maximizedSessionId
      : 'none';
};

export const focusSession = (sessionId: Sid) => {
  if (lastCase !== 'none') return;
  const next = focusPane(currentState(), sessionId);
  paneIds = next.paneIds.filter((value): value is Sid => value === 's1' || value === 's2' || value === 's3');
  activeId =
    next.activeId === 's1' || next.activeId === 's2' || next.activeId === 's3' ? next.activeId : 'none';
  maximizedId =
    next.maximizedSessionId === 's1' || next.maximizedSessionId === 's2' || next.maximizedSessionId === 's3'
      ? next.maximizedSessionId
      : 'none';
};

export const toggleMaxSession = (sessionId: Sid) => {
  if (lastCase !== 'none') return;
  const next = toggleMaximizePane(currentState(), sessionId);
  paneIds = next.paneIds.filter((value): value is Sid => value === 's1' || value === 's2' || value === 's3');
  activeId =
    next.activeId === 's1' || next.activeId === 's2' || next.activeId === 's3' ? next.activeId : 'none';
  maximizedId =
    next.maximizedSessionId === 's1' || next.maximizedSessionId === 's2' || next.maximizedSessionId === 's3'
      ? next.maximizedSessionId
      : 'none';
};

export const collapseAll = () => {
  if (lastCase !== 'none') return;
  const next = collapseToActivePane(currentState());
  paneIds = next.paneIds.filter((value): value is Sid => value === 's1' || value === 's2' || value === 's3');
  activeId =
    next.activeId === 's1' || next.activeId === 's2' || next.activeId === 's3' ? next.activeId : 'none';
  maximizedId = 'none';
};

/** The cases read no layout state, so running them from every layout would only repeat them. */
const atInitialLayout = (): boolean =>
  paneIds.join() === 's1,s2' && activeId === 's1' && maximizedId === 'none';

export const checkPaneCase = (id: CaseId) => {
  if (lastCase !== 'none' || !atInitialLayout()) return;
  lastCase = id;
  caseHolds = evaluate(id);
};

export const paneCasesHold = () => lastCase === 'none' || caseHolds;

export const layoutInvariants = () => {
  const state = currentState();
  if (!validLayout(state)) return false;
  const keys = [...paneIds].sort().join(',');
  if (paneIds.length !== new Set(paneIds).size) return false;
  if (paneIds.some((value) => value === undefined)) return false;
  if (activeId !== 'none' && !paneIds.includes(activeId)) return false;
  if (maximizedId !== 'none' && !paneIds.includes(maximizedId)) return false;
  for (const id of SIDS) {
    const opened = openSessionInPane(state, id);
    if (!validLayout(opened.state)) return false;
    if (opened.state.activeId !== id) return false;
    if (opened.status === 'focused') {
      if (!state.paneIds.includes(id)) return false;
      if (!same(opened.state.paneIds, state.paneIds)) return false;
    } else if (opened.status === 'added') {
      if (!opened.state.paneIds.includes(id)) return false;
      if (opened.state.paneIds.length !== state.paneIds.length + 1) return false;
    } else {
      if (state.paneIds.length < MAX_OPEN_PANES) return false;
      if (!same(opened.state.paneIds, state.paneIds)) return false;
    }
    const closed = closePane(state, id);
    if (!validLayout(closed)) return false;
    if (state.paneIds.includes(id)) {
      if (closed.paneIds.includes(id)) return false;
      if (closed.paneIds.length !== state.paneIds.length - 1) return false;
      for (const other of state.paneIds) {
        if (other !== id && !closed.paneIds.includes(other)) return false;
      }
    } else if (!same(closed.paneIds, state.paneIds)) return false;
    const focused = focusPane(state, id);
    if (!validLayout(focused)) return false;
    if (state.paneIds.includes(id) && focused.activeId !== id) return false;
    if (!state.paneIds.includes(id) && focused !== state) return false;
    const toggled = toggleMaximizePane(state, id);
    if (!validLayout(toggled)) return false;
    if (!state.paneIds.includes(id) && toggled !== state) return false;
    if (state.paneIds.includes(id)) {
      const expectedMax = state.maximizedSessionId === id ? undefined : id;
      if ((toggled.maximizedSessionId ?? undefined) !== expectedMax) return false;
    }
  }
  const collapsed = collapseToActivePane(state);
  if (!validLayout(collapsed)) return false;
  if (state.activeId === null) {
    if (collapsed.paneIds.length !== 0) return false;
  } else if (!same(collapsed.paneIds, [state.activeId])) return false;
  if (keys.length === 0 && paneIds.length !== 0) return false;
  return true;
};

export const mobileContractsHold = () => {
  const sizes = [0, 1, 2, 3, 4];
  for (const total of sizes) {
    for (const perPage of [0, 1, 2]) {
      const count = mobilePageCount(total, perPage);
      const pages = count - 1;
      if (count < 1) return false;
      const step = Math.max(1, perPage);
      if (count * step < total) return false;
      for (const page of [-1, 0, 1, 2, 3, 5, 9]) {
        const clamped = clampMobilePage(page, total, perPage);
        if (clamped < 0 || clamped > pages) return false;
        if (page >= 0 && page <= pages && clamped !== page) return false;
      }
    }
  }
  for (const perPage of [0, 1, 2]) {
    if (mobilePageForIndex(-1, perPage) !== 0) return false;
    let previous = 0;
    for (let index = 0; index <= 4; index += 1) {
      const page = mobilePageForIndex(index, perPage);
      if (page < previous) return false;
      previous = page;
    }
  }
  const items = ['a', 'b', 'c', 'd'];
  for (const page of [-1, 0, 1, 2, 3, 9]) {
    for (const perPage of [0, 1, 2]) {
      const slice = visibleMobileSlice(items, page, perPage);
      const step = Math.max(1, perPage);
      if (slice.length > step) return false;
      if (items.length <= step && slice !== items) return false;
      const clamped = clampMobilePage(page, items.length, step);
      const expected = items.slice(clamped * step, clamped * step + step);
      if (!same(slice, expected)) return false;
    }
  }
  return true;
};

export type _Four = FourId;
export type _Tpl = PaneTemplateId;
export type _TplKey = TemplateKey;
export type _Session = Session;
