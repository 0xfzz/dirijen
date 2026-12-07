import type {
  PaneGridTemplate,
  PaneTemplateId,
  PaneTemplateSpec,
  WorkspacePane,
  WorkspacePaneSettings,
} from '@dirijen/web-sdk';
import {
  createBrowserStorage,
  type KeyValueStorage,
  readJsonStorage,
  removeStorageItem,
  writeJsonStorage,
} from '@dirijen/web-sdk/client';
import {
  allPaneTemplates,
  BUILTIN_PANE_TEMPLATES,
  defaultTemplateForCount,
  findPaneTemplate,
  getPaneTemplateSlotCount,
  PANE_TEMPLATE_BY_ID,
  PANE_TEMPLATE_LIST,
  resolveEffectiveTemplate,
  setupTemplateOptions,
  templateOptionsForCount,
} from './pane-template-registry.ts';

export const MAX_OPEN_PANES = 4;
export const MOBILE_MAX_VISIBLE_PANES = 2;

const PANE_STORAGE_KEY = 'dirijen.paneLayout.v1';

export type PaneTemplateMeta = PaneTemplateSpec;
export {
  allPaneTemplates,
  BUILTIN_PANE_TEMPLATES,
  defaultTemplateForCount,
  findPaneTemplate,
  getPaneTemplateSlotCount,
  PANE_TEMPLATE_BY_ID,
  PANE_TEMPLATE_LIST,
  resolveEffectiveTemplate,
  setupTemplateOptions,
  templateOptionsForCount,
};

export interface PaneLayoutState {
  readonly paneIds: readonly string[];
  readonly activeId: string | null;
  readonly workspacePaneId?: string | null | undefined;
  readonly template?: PaneTemplateId | undefined;
  readonly slots?: readonly (string | null)[] | undefined;
  readonly sizes?: Readonly<Record<string, number>> | undefined;
  readonly maximizedSessionId?: string | null | undefined;
}

export type OpenPaneResult = {
  readonly state: PaneLayoutState;
  readonly status: 'added' | 'focused' | 'max-reached';
};

function sanitizeTemplate(raw: unknown): PaneTemplateId | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  return trimmed !== '' ? trimmed : undefined;
}

function sanitizeSizes(raw: unknown): Record<string, number> | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const out: Record<string, number> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const k = key.trim();
    if (k !== '' && typeof value === 'number' && Number.isFinite(value) && value >= 5 && value <= 95) {
      out[k] = Math.round(value * 100) / 100;
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function sanitizeSlots(raw: unknown): Array<string | null> | undefined {
  if (!Array.isArray(raw)) return undefined;
  const seen = new Set<string>();
  const out: Array<string | null> = [];
  for (const item of raw.slice(0, MAX_OPEN_PANES)) {
    if (typeof item === 'string') {
      const trimmed = item.trim();
      if (trimmed !== '' && !seen.has(trimmed)) {
        seen.add(trimmed);
        out.push(trimmed);
        continue;
      }
    }
    out.push(null);
  }
  return out.length > 0 ? out : undefined;
}

function dedupeCapped(ids: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of ids) {
    const id = raw.trim();
    if (id === '' || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
    if (out.length >= MAX_OPEN_PANES) break;
  }
  return out;
}

function withPreservedSettings(
  paneIds: readonly string[],
  activeId: string | null,
  source?: Partial<PaneLayoutState>,
): PaneLayoutState {
  const hasNamedWorkspacePane = Boolean(source?.workspacePaneId);
  const cleanSlots = sanitizeSlots(source?.slots);
  const slotCapacity =
    hasNamedWorkspacePane && source?.template
      ? getPaneTemplateSlotCount(source.template, Math.max(2, paneIds.length, cleanSlots?.length ?? 0))
      : Math.max(paneIds.length, cleanSlots?.length ?? 0);

  const template =
    slotCapacity > 1 && source?.template !== undefined
      ? resolveEffectiveTemplate(slotCapacity, source.template)
      : undefined;
  const sizes = slotCapacity > 1 ? sanitizeSizes(source?.sizes) : undefined;
  const maxCandidate =
    typeof source?.maximizedSessionId === 'string' && paneIds.includes(source.maximizedSessionId)
      ? source.maximizedSessionId
      : null;

  return {
    paneIds,
    activeId,
    ...(source?.workspacePaneId ? { workspacePaneId: source.workspacePaneId } : {}),
    ...(template !== undefined ? { template } : {}),
    ...(cleanSlots !== undefined ? { slots: cleanSlots } : {}),
    ...(sizes !== undefined ? { sizes } : {}),
    ...(maxCandidate !== null ? { maximizedSessionId: maxCandidate } : {}),
  };
}

/** Ensures `paneIds` are unique, capped at `MAX_OPEN_PANES`, and aligned with `activeId`. */
export function normalizePaneState(
  rawPaneIds: readonly string[],
  rawActiveId: string | null,
  settings?: Partial<PaneLayoutState>,
): PaneLayoutState {
  const paneIds = dedupeCapped(rawPaneIds);
  const trimmedActive = rawActiveId !== null && rawActiveId.trim() !== '' ? rawActiveId.trim() : null;

  if (trimmedActive === null) {
    if (paneIds.length === 0) {
      if (settings?.workspacePaneId) {
        return withPreservedSettings([], null, settings);
      }
      return { paneIds: [], activeId: null };
    }
    return withPreservedSettings(paneIds, paneIds[0] ?? null, settings);
  }

  if (paneIds.includes(trimmedActive)) {
    return withPreservedSettings(paneIds, trimmedActive, settings);
  }

  if (paneIds.length < MAX_OPEN_PANES) {
    return withPreservedSettings([...paneIds, trimmedActive], trimmedActive, settings);
  }

  return withPreservedSettings(
    [...paneIds.slice(0, MAX_OPEN_PANES - 1), trimmedActive],
    trimmedActive,
    settings,
  );
}

/** Resolves explicit positional grid slots (`string | null` up to 4) for `ThreadPane`. */
export function resolveGridSlots(
  state: PaneLayoutState,
  validIds?: ReadonlySet<string>,
): readonly (string | null)[] {
  const effectiveTemplate = state.template;
  const templateCount =
    effectiveTemplate !== undefined && effectiveTemplate !== 'single'
      ? getPaneTemplateSlotCount(effectiveTemplate, 0)
      : 0;
  const targetCount = Math.max(
    state.paneIds.length,
    state.workspacePaneId ? Math.max(2, templateCount) : templateCount,
    state.slots?.length ?? 0,
  );
  if (targetCount === 0) return [];

  if (state.slots && state.slots.length > 0) {
    const out: Array<string | null> = [];
    for (let i = 0; i < Math.min(targetCount, MAX_OPEN_PANES); i += 1) {
      const candidate = state.slots[i] ?? null;
      if (candidate !== null && (!validIds || validIds.has(candidate))) {
        out.push(candidate);
      } else {
        out.push(null);
      }
    }
    return out;
  }

  const out: Array<string | null> = [...state.paneIds.slice(0, MAX_OPEN_PANES)];
  while (out.length < Math.min(targetCount, MAX_OPEN_PANES)) {
    out.push(null);
  }
  return out;
}

/**
 * Standard click selection:
 * - `null` clears panes and opens New Conversation.
 * - Already-open session focuses its pane without disrupting the active split.
 * - Independent session outside the active split switches cleanly to that standalone session,
 *   leaving saved named panes intact to return to later.
 */
export function selectSessionInPanes(state: PaneLayoutState, sessionId: string | null): PaneLayoutState {
  if (sessionId === null || sessionId.trim() === '') {
    return { paneIds: [], activeId: null };
  }
  if (state.paneIds.includes(sessionId)) {
    return withPreservedSettings(state.paneIds, sessionId, {
      workspacePaneId: state.workspacePaneId,
      template: state.template,
      slots: state.slots,
      sizes: state.sizes,
      maximizedSessionId: state.maximizedSessionId ? sessionId : null,
    });
  }
  return { paneIds: [sessionId], activeId: sessionId };
}

/** Assigns `sessionId` into grid `slotIndex`, shifting it from any previous slot. */
export function assignSessionToGridSlot(
  state: PaneLayoutState,
  slotIndex: number,
  sessionId: string,
): PaneLayoutState {
  const id = sessionId.trim();
  if (id === '' || slotIndex < 0 || slotIndex >= MAX_OPEN_PANES) return state;

  const baseSlots = [...resolveGridSlots(state)];
  while (baseSlots.length <= slotIndex) {
    baseSlots.push(null);
  }
  const existingIdx = baseSlots.indexOf(id);
  if (existingIdx !== -1 && existingIdx !== slotIndex) {
    baseSlots[existingIdx] = null;
  }
  baseSlots[slotIndex] = id;

  const nextIds = baseSlots.filter((sid): sid is string => sid !== null);
  return withPreservedSettings(nextIds, id, {
    workspacePaneId: state.workspacePaneId,
    template: state.template,
    slots: baseSlots,
    sizes: state.sizes,
    maximizedSessionId: state.maximizedSessionId,
  });
}

/** Clears one session out of grid `slotIndex`, keeping empty slot ready in named Workspace Panes. */
export function clearGridSlot(state: PaneLayoutState, slotIndex: number): PaneLayoutState {
  const baseSlots = [...resolveGridSlots(state)];
  if (slotIndex < 0 || slotIndex >= baseSlots.length) return state;
  const clearedId = baseSlots[slotIndex] ?? null;

  if (!state.workspacePaneId) {
    return clearedId ? closePane(state, clearedId) : state;
  }

  baseSlots[slotIndex] = null;
  const nextIds = baseSlots.filter((sid): sid is string => sid !== null);
  const nextActive =
    state.activeId !== null && clearedId === state.activeId ? (nextIds[0] ?? null) : state.activeId;
  const nextMax = state.maximizedSessionId === clearedId ? null : state.maximizedSessionId;

  return withPreservedSettings(nextIds, nextActive, {
    workspacePaneId: state.workspacePaneId,
    template: state.template,
    slots: baseSlots,
    sizes: state.sizes,
    maximizedSessionId: nextMax,
  });
}

/** Builds complete `PaneLayoutState` when opening a saved `WorkspacePane` (including empty slots). */
export function openWorkspacePaneState(
  pane: WorkspacePane,
  validIds: ReadonlySet<string>,
  focusSessionId?: string,
): PaneLayoutState {
  const rawTemplate = pane.settings?.template;
  const templateCount =
    rawTemplate !== undefined && rawTemplate !== 'single'
      ? getPaneTemplateSlotCount(rawTemplate, Math.max(2, pane.sessionIds.length))
      : Math.max(2, pane.sessionIds.length);

  const sourceSlots = pane.settings?.slots ?? pane.sessionIds;
  const nextSlots: Array<string | null> = [];
  const seen = new Set<string>();
  for (let i = 0; i < Math.min(templateCount, MAX_OPEN_PANES); i += 1) {
    const rawId = sourceSlots[i] ?? null;
    if (typeof rawId === 'string' && validIds.has(rawId) && !seen.has(rawId)) {
      seen.add(rawId);
      nextSlots.push(rawId);
    } else {
      nextSlots.push(null);
    }
  }

  const paneIds = nextSlots.filter((id): id is string => id !== null);
  const nextActive =
    focusSessionId !== undefined && paneIds.includes(focusSessionId) ? focusSessionId : (paneIds[0] ?? null);

  return withPreservedSettings(paneIds, nextActive, {
    workspacePaneId: pane.id,
    template:
      rawTemplate && rawTemplate !== 'single' ? rawTemplate : defaultTemplateForCount(nextSlots.length),
    slots: nextSlots,
    sizes: pane.settings?.sizes,
    maximizedSessionId: pane.settings?.maximizedSessionId,
  });
}

/** Opens `sessionId` alongside existing panes (up to `MAX_OPEN_PANES = 4`) and focuses it. */
export function openSessionInPane(state: PaneLayoutState, sessionId: string): OpenPaneResult {
  const id = sessionId.trim();
  if (id === '') {
    return { state, status: 'focused' };
  }
  if (state.paneIds.includes(id)) {
    return {
      state: withPreservedSettings(state.paneIds, id, {
        workspacePaneId: state.workspacePaneId,
        template: state.template,
        slots: state.slots,
        sizes: state.sizes,
        maximizedSessionId: state.maximizedSessionId ? id : null,
      }),
      status: 'focused',
    };
  }
  if (state.workspacePaneId && state.slots) {
    const emptyIdx = state.slots.indexOf(null);
    if (emptyIdx !== -1) {
      return { state: assignSessionToGridSlot(state, emptyIdx, id), status: 'added' };
    }
  }
  if (state.paneIds.length >= MAX_OPEN_PANES) {
    return { state, status: 'max-reached' };
  }
  const nextIds = [...state.paneIds, id];
  return {
    state: withPreservedSettings(nextIds, id, {
      workspacePaneId: state.workspacePaneId,
    }),
    status: 'added',
  };
}

/** Focuses an already-open pane without modifying layout order. */
export function focusPane(state: PaneLayoutState, sessionId: string): PaneLayoutState {
  if (!state.paneIds.includes(sessionId)) return state;
  const nextMaximized = state.maximizedSessionId ? sessionId : null;
  if (state.activeId === sessionId && nextMaximized === (state.maximizedSessionId ?? null)) return state;
  return withPreservedSettings(state.paneIds, sessionId, {
    workspacePaneId: state.workspacePaneId,
    template: state.template,
    slots: state.slots,
    sizes: state.sizes,
    maximizedSessionId: nextMaximized,
  });
}

/** Toggles fullscreen focus for a single pane in a multi-pane view. */
export function toggleMaximizePane(state: PaneLayoutState, sessionId: string): PaneLayoutState {
  if (!state.paneIds.includes(sessionId)) return state;
  const nextMax = state.maximizedSessionId === sessionId ? null : sessionId;
  return withPreservedSettings(state.paneIds, sessionId, {
    workspacePaneId: state.workspacePaneId,
    template: state.template,
    slots: state.slots,
    sizes: state.sizes,
    maximizedSessionId: nextMax,
  });
}

/** Updates grid template and adjusts slot array cleanly. */
export function setPaneTemplate(
  state: PaneLayoutState,
  template: PaneTemplateId | PaneGridTemplate,
): PaneLayoutState {
  const slotCount = getPaneTemplateSlotCount(template, Math.max(2, state.paneIds.length));
  if (!state.workspacePaneId && state.paneIds.length <= 1) return state;
  const resolved = state.workspacePaneId
    ? template
    : resolveEffectiveTemplate(state.paneIds.length, template);

  let nextSlots: Array<string | null> | undefined;
  if (state.workspacePaneId || state.slots) {
    const current = resolveGridSlots(state);
    nextSlots = Array.from(
      { length: getPaneTemplateSlotCount(resolved, slotCount) },
      (_, i) => current[i] ?? null,
    );
    const placed = new Set(nextSlots.filter((id): id is string => id !== null));
    for (const extra of current.slice(nextSlots.length)) {
      if (!extra || placed.has(extra)) continue;
      const openIdx = nextSlots.indexOf(null);
      if (openIdx === -1) break;
      nextSlots[openIdx] = extra;
      placed.add(extra);
    }
  }
  const nextIds = nextSlots
    ? nextSlots.filter((id): id is string => id !== null)
    : state.paneIds.slice(0, slotCount);
  const nextActive =
    state.activeId && nextIds.includes(state.activeId) ? state.activeId : (nextIds[0] ?? null);

  return withPreservedSettings(nextIds, nextActive, {
    workspacePaneId: state.workspacePaneId,
    template: resolved,
    slots: nextSlots,
    maximizedSessionId: state.maximizedSessionId,
  });
}

/** Persists updated panel split proportions inside `PaneLayoutState`. */
export function setPaneSizes(
  state: PaneLayoutState,
  sizes: Readonly<Record<string, number>> | undefined,
): PaneLayoutState {
  return withPreservedSettings(state.paneIds, state.activeId, {
    workspacePaneId: state.workspacePaneId,
    template: state.template,
    slots: state.slots,
    sizes,
    maximizedSessionId: state.maximizedSessionId,
  });
}

/** Closes one pane and promotes an adjacent pane when the active pane was closed. */
export function closePane(state: PaneLayoutState, sessionId: string): PaneLayoutState {
  if (state.workspacePaneId && state.slots) {
    const slotIdx = state.slots.indexOf(sessionId);
    if (slotIdx !== -1) return clearGridSlot(state, slotIdx);
  }
  const idx = state.paneIds.indexOf(sessionId);
  if (idx === -1) return state;
  const next = state.paneIds.filter((id) => id !== sessionId);
  if (next.length === 0) {
    if (state.workspacePaneId) {
      return withPreservedSettings([], null, {
        workspacePaneId: state.workspacePaneId,
        template: state.template,
        slots: state.slots?.map((id) => (id === sessionId ? null : id)),
        sizes: state.sizes,
      });
    }
    return { paneIds: [], activeId: null };
  }
  const nextActive =
    state.activeId === sessionId ? (next[Math.min(idx, next.length - 1)] ?? null) : state.activeId;
  const nextMax =
    state.maximizedSessionId === sessionId
      ? null
      : state.maximizedSessionId && next.includes(state.maximizedSessionId)
        ? state.maximizedSessionId
        : null;
  return withPreservedSettings(next, nextActive, {
    workspacePaneId: state.workspacePaneId,
    maximizedSessionId: nextMax,
  });
}

/** Collapses multi-pane split back down to only the focused pane. */
export function collapseToActivePane(state: PaneLayoutState): PaneLayoutState {
  if (state.activeId === null) return { paneIds: [], activeId: null };
  return { paneIds: [state.activeId], activeId: state.activeId };
}

/** Removes session IDs that no longer exist in the loaded workspace state. */
export function pruneStalePanes(state: PaneLayoutState, validIds: ReadonlySet<string>): PaneLayoutState {
  const next = state.paneIds.filter((id) => validIds.has(id));
  const nextSlots = state.slots?.map((id) => (id !== null && validIds.has(id) ? id : null));
  const nextActive =
    state.activeId !== null && validIds.has(state.activeId) ? state.activeId : (next[0] ?? null);

  const slotsUnchanged =
    nextSlots === undefined ||
    (state.slots !== undefined &&
      nextSlots.length === state.slots.length &&
      nextSlots.every((id, i) => id === state.slots?.[i]));

  if (
    next.length === state.paneIds.length &&
    next.every((id, index) => id === state.paneIds[index]) &&
    nextActive === state.activeId &&
    slotsUnchanged
  ) {
    return state;
  }
  if (nextActive !== null && !next.includes(nextActive)) {
    return normalizePaneState([...next, nextActive], nextActive, {
      ...state,
      ...(nextSlots !== undefined ? { slots: nextSlots } : {}),
    });
  }
  return withPreservedSettings(next, nextActive, {
    ...state,
    ...(nextSlots !== undefined ? { slots: nextSlots } : {}),
  });
}

/** Extracts `WorkspacePaneSettings` payload suitable for `PATCH /api/workspaces/:id`. */
export function extractWorkspacePaneSettings(state: PaneLayoutState): WorkspacePaneSettings | undefined {
  const slotCount = Math.max(state.paneIds.length, state.slots?.length ?? 0);
  const template = slotCount > 1 ? resolveEffectiveTemplate(slotCount, state.template) : undefined;
  const slots = state.slots ? [...state.slots] : undefined;
  const sizes = slotCount > 1 ? sanitizeSizes(state.sizes) : undefined;
  const maxId =
    typeof state.maximizedSessionId === 'string' && state.paneIds.includes(state.maximizedSessionId)
      ? state.maximizedSessionId
      : undefined;
  if (template === undefined && slots === undefined && sizes === undefined && maxId === undefined) {
    return undefined;
  }
  return {
    ...(template !== undefined ? { template } : {}),
    ...(slots !== undefined ? { slots } : {}),
    ...(sizes !== undefined ? { sizes } : {}),
    ...(maxId !== undefined ? { maximizedSessionId: maxId } : {}),
  };
}

/** Parses `?session=...&panes=id1,id2,...&pane=paneId` from browser URL search params. */
export function readPaneStateFromSearch(search: string): PaneLayoutState {
  const params = new URLSearchParams(search);
  const rawActive = params.get('session');
  const activeId = rawActive && rawActive.trim() !== '' ? rawActive.trim() : null;
  const rawWorkspacePane = params.get('pane');
  const workspacePaneId =
    rawWorkspacePane && rawWorkspacePane.trim() !== '' ? rawWorkspacePane.trim() : undefined;
  const rawPanes = params.get('panes');
  if (!rawPanes || rawPanes.trim() === '') {
    if (activeId === null) {
      return workspacePaneId !== undefined
        ? { paneIds: [], activeId: null, workspacePaneId }
        : { paneIds: [], activeId: null };
    }
    return {
      paneIds: [activeId],
      activeId,
      ...(workspacePaneId !== undefined ? { workspacePaneId } : {}),
    };
  }
  return normalizePaneState(rawPanes.split(','), activeId, { workspacePaneId });
}

/** Applies current pane state onto a `URL` search params object. */
export function applyPaneStateToUrl(url: URL, state: PaneLayoutState): void {
  if (state.activeId === null || state.activeId === '') {
    url.searchParams.delete('session');
  } else {
    url.searchParams.set('session', state.activeId);
  }
  if (state.paneIds.length > 1) {
    url.searchParams.set('panes', state.paneIds.join(','));
  } else {
    url.searchParams.delete('panes');
  }
  if (state.workspacePaneId && (state.paneIds.length > 1 || (state.slots?.length ?? 0) > 1)) {
    url.searchParams.set('pane', state.workspacePaneId);
  } else {
    url.searchParams.delete('pane');
  }
}

function sameIdSet(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((id, i) => id === b[i]);
}

/** Saves current pane layout & split sizes into the injected `KeyValueStorage` port. */
export function saveStoredPaneState(
  state: PaneLayoutState,
  storage: KeyValueStorage = createBrowserStorage(),
): void {
  if (state.paneIds.length === 0 && !state.workspacePaneId) {
    removeStorageItem(storage, PANE_STORAGE_KEY);
    return;
  }
  writeJsonStorage(storage, PANE_STORAGE_KEY, {
    paneIds: state.paneIds,
    activeId: state.activeId,
    ...(state.workspacePaneId ? { workspacePaneId: state.workspacePaneId } : {}),
    ...(state.template ? { template: state.template } : {}),
    ...(state.slots ? { slots: state.slots } : {}),
    ...(state.sizes ? { sizes: state.sizes } : {}),
    ...(state.maximizedSessionId ? { maximizedSessionId: state.maximizedSessionId } : {}),
  });
}

export function loadStoredPaneState(
  storage: KeyValueStorage = createBrowserStorage(),
): PaneLayoutState | null {
  const parsed = readJsonStorage<unknown>(storage, PANE_STORAGE_KEY);
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
  const record = parsed as Record<string, unknown>;
  if (!Array.isArray(record.paneIds)) return null;
  const ids = record.paneIds.filter((v): v is string => typeof v === 'string');
  const workspacePaneId = typeof record.workspacePaneId === 'string' ? record.workspacePaneId : undefined;
  if (ids.length === 0 && !workspacePaneId) return null;
  const activeId = typeof record.activeId === 'string' ? record.activeId : null;
  const template = sanitizeTemplate(record.template);
  const slots = sanitizeSlots(record.slots);
  const sizes = sanitizeSizes(record.sizes);
  const maximizedSessionId =
    typeof record.maximizedSessionId === 'string' ? record.maximizedSessionId : undefined;
  return normalizePaneState(ids, activeId, {
    workspacePaneId,
    template,
    slots,
    sizes,
    maximizedSessionId,
  });
}

/**
 * Resolves initial pane state from URL + stored `KeyValueStorage` port:
 * - Explicit `?session`/`?panes`/`?pane` URL selects those sessions and merges matching stored settings.
 * - Clean `/` reloads restore saved pane layout from storage if present.
 */
export function resolveInitialPaneState(
  search: string,
  storage: KeyValueStorage = createBrowserStorage(),
): PaneLayoutState {
  const urlState = readPaneStateFromSearch(search);
  const stored = loadStoredPaneState(storage);
  const params = new URLSearchParams(search);
  const hasUrlSelection = params.has('session') || params.has('panes') || params.has('pane');

  if (!hasUrlSelection) {
    return stored ?? urlState;
  }
  if (stored === null) return urlState;

  const sameWorkspacePane =
    urlState.workspacePaneId !== undefined && urlState.workspacePaneId === stored.workspacePaneId;
  const sameSplit = urlState.paneIds.length > 1 && sameIdSet(urlState.paneIds, stored.paneIds);

  if (sameWorkspacePane || sameSplit) {
    return normalizePaneState(urlState.paneIds, urlState.activeId, stored);
  }
  return urlState;
}

// --- Mobile responsive paging (max 2 visible panes per page) ---

export function mobilePageCount(totalPanes: number): number {
  if (totalPanes <= 0) return 1;
  return Math.max(1, Math.ceil(totalPanes / MOBILE_MAX_VISIBLE_PANES));
}

export function clampMobilePage(page: number, totalPanes: number): number {
  const maxPage = mobilePageCount(totalPanes) - 1;
  if (page <= 0) return 0;
  return Math.min(page, maxPage);
}

export function mobilePageForIndex(index: number): number {
  if (index <= 0) return 0;
  return Math.floor(index / MOBILE_MAX_VISIBLE_PANES);
}

export function visibleMobileSlice<T>(items: readonly T[], page: number): readonly T[] {
  if (items.length <= MOBILE_MAX_VISIBLE_PANES) return items;
  const clamped = clampMobilePage(page, items.length);
  const start = clamped * MOBILE_MAX_VISIBLE_PANES;
  return items.slice(start, start + MOBILE_MAX_VISIBLE_PANES);
}
