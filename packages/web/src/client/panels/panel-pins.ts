/**
 * Pure policy, metadata, and storage helpers for the top-bar right-panel
 * launcher and its pin/unpin overflow menu.
 */

import { PINNED_PANELS_STORAGE_KEY } from '../lib/storage-keys.ts';

export type BuiltInRightPanelId = 'files' | 'git' | 'overview' | 'tools' | 'agents' | 'logs';
export type RightPanelId = BuiltInRightPanelId | (string & {});

export interface RightPanelMeta<TId extends string = RightPanelId> {
  readonly id: TId;
  readonly title: string;
  readonly description: string;
  readonly sessionOnly: boolean;
  readonly ariaLabel: string;
  readonly activeAriaLabel?: string;
}

const PANEL_MAP: Readonly<Record<BuiltInRightPanelId, RightPanelMeta<BuiltInRightPanelId>>> = {
  files: {
    id: 'files',
    title: 'Files',
    description: 'Browse workspace files and mention lines',
    sessionOnly: true,
    ariaLabel: 'Workspace files',
  },
  git: {
    id: 'git',
    title: 'Changes',
    description: 'Inspect git diffs and commits',
    sessionOnly: true,
    ariaLabel: 'Git changes',
  },
  overview: {
    id: 'overview',
    title: 'Details',
    description: 'Session facts, harness controls, commands, and MCP servers',
    sessionOnly: false,
    ariaLabel: 'Show inspector',
    activeAriaLabel: 'Hide inspector',
  },
  tools: {
    id: 'tools',
    title: 'Details',
    description: 'Model, permissions, shell, tasks & rollback',
    sessionOnly: true,
    ariaLabel: 'Session controls',
  },
  agents: {
    id: 'agents',
    title: 'Agents',
    description: 'Live multi-agent coordination, messages, and timeline',
    sessionOnly: true,
    ariaLabel: 'Agent coordination',
  },
  logs: {
    id: 'logs',
    title: 'Logs',
    description: 'Session activity, live server diagnostics and core events',
    sessionOnly: false,
    ariaLabel: 'Web logs',
  },
};

export const RIGHT_PANELS: readonly RightPanelMeta[] = [
  PANEL_MAP.files,
  PANEL_MAP.git,
  PANEL_MAP.overview,
  PANEL_MAP.tools,
  PANEL_MAP.agents,
  PANEL_MAP.logs,
];

export const MAX_PINNED_PANELS = 3;
export const COMPACT_PIN_LIMIT = 2;
export const DEFAULT_PINNED_PANELS: readonly RightPanelId[] = ['files', 'git', 'overview'];
export const PIN_LIMIT_MESSAGE = 'You can pin up to 3 panels. Unpin one first.';
export const PIN_UNKNOWN_MESSAGE = 'Unknown right panel.';

const STORAGE_KEY = PINNED_PANELS_STORAGE_KEY;
const VALID_IDS = new Set<string>(RIGHT_PANELS.map((panel) => panel.id));

export function isRightPanelId(value: string): value is BuiltInRightPanelId {
  return VALID_IDS.has(value);
}

export function getRightPanelMeta(id: BuiltInRightPanelId): RightPanelMeta {
  return PANEL_MAP[id];
}

export function availableRightPanels<TId extends string = RightPanelId>(
  hasSession: boolean,
  panels: readonly RightPanelMeta<TId>[] = RIGHT_PANELS as readonly RightPanelMeta<TId>[],
): RightPanelMeta<TId>[] {
  return panels.filter((panel) => !panel.sessionOnly || hasSession);
}

function dedupeKnownIds<TId extends string = RightPanelId>(
  ids: readonly string[],
  panels: readonly RightPanelMeta<TId>[] = RIGHT_PANELS as readonly RightPanelMeta<TId>[],
): TId[] {
  const validIds = new Set<string>(panels.map((panel) => panel.id));
  const seen = new Set<TId>();
  const out: TId[] = [];
  for (const id of ids) {
    if (!validIds.has(id) || seen.has(id as TId)) continue;
    const typed = id as TId;
    seen.add(typed);
    out.push(typed);
  }
  return out;
}

/** Resolve saved pins or seed defaults on first run. Explicit empty arrays stay empty. */
export function seedPinnedPanels<TId extends string = RightPanelId>(
  saved: readonly string[] | null,
  panels: readonly RightPanelMeta<TId>[] = RIGHT_PANELS as readonly RightPanelMeta<TId>[],
): TId[] {
  if (saved === null) {
    const valid = new Set<string>(panels.map((panel) => panel.id));
    return DEFAULT_PINNED_PANELS.flatMap((id) => (valid.has(id) ? [id as TId] : []));
  }
  return dedupeKnownIds(saved, panels).slice(0, MAX_PINNED_PANELS);
}

export type PinUpdateResult<TId extends string = RightPanelId> =
  | { ok: true; pinned: TId[] }
  | { ok: false; error: string };

export function pinRightPanel<TId extends string = RightPanelId>(
  pinned: readonly TId[],
  id: TId,
  panels: readonly RightPanelMeta<TId>[] = RIGHT_PANELS as readonly RightPanelMeta<TId>[],
): PinUpdateResult<TId> {
  if (!panels.some((panel) => panel.id === id)) {
    return { ok: false, error: PIN_UNKNOWN_MESSAGE };
  }
  const current = dedupeKnownIds(pinned, panels);
  if (current.includes(id)) return { ok: true, pinned: current };
  if (current.length >= MAX_PINNED_PANELS) {
    return { ok: false, error: PIN_LIMIT_MESSAGE };
  }
  return { ok: true, pinned: [...current, id] };
}

export function unpinRightPanel<TId extends string = RightPanelId>(
  pinned: readonly TId[],
  id: TId,
  panels: readonly RightPanelMeta<TId>[] = RIGHT_PANELS as readonly RightPanelMeta<TId>[],
): TId[] {
  return dedupeKnownIds(pinned, panels).filter((candidate) => candidate !== id);
}

/**
 * Select which pinned panels render directly as icon shortcuts on the top bar.
 * Unavailable (session-only) panels are omitted until a conversation is selected.
 * When a positive `limit` is smaller than total pins (e.g., compact phones), an
 * active pinned panel is kept visible so its toggle stays reachable. Limits are
 * floored; non-positive or NaN limits hide all pins (never an overflow active
 * panel).
 */
export function visiblePinnedPanels<TId extends string = RightPanelId>(
  pinned: readonly TId[],
  hasSession: boolean,
  activeId: TId | null,
  limit: number,
  panels: readonly RightPanelMeta<TId>[] = RIGHT_PANELS as readonly RightPanelMeta<TId>[],
): RightPanelMeta<TId>[] {
  const cap = Number.isFinite(limit) ? Math.trunc(limit) : limit;
  if (!(cap > 0)) return [];
  const panelMap = new Map(panels.map((panel) => [panel.id, panel]));
  const available = new Set(availableRightPanels(hasSession, panels).map((panel) => panel.id));
  const resolved = dedupeKnownIds(pinned, panels)
    .filter((id) => available.has(id))
    .map((id) => panelMap.get(id))
    .filter((panel): panel is RightPanelMeta<TId> => panel !== undefined);
  if (resolved.length <= cap) return resolved;

  const head = resolved.slice(0, cap);
  const activeIdx = activeId === null ? -1 : resolved.findIndex((panel) => panel.id === activeId);
  if (activeIdx < 0 || activeIdx < cap) return head;
  const activePanel = resolved[activeIdx];
  if (activePanel === undefined) return head;
  return [...head.slice(0, cap - 1), activePanel];
}

import {
  createBrowserStorage,
  type KeyValueStorage,
  readJsonStorage,
  writeJsonStorage,
} from '@dirijen/web-sdk/client';

export type StorageLike = KeyValueStorage;

export function browserPinStorage(): StorageLike {
  return createBrowserStorage();
}

export function loadPinnedPanels<TId extends string = RightPanelId>(
  storage: StorageLike = browserPinStorage(),
  panels: readonly RightPanelMeta<TId>[] = RIGHT_PANELS as readonly RightPanelMeta<TId>[],
): TId[] {
  const parsed = readJsonStorage(storage, STORAGE_KEY);
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return seedPinnedPanels(null, panels);
  }
  const record = parsed as Record<string, unknown>;
  if (record['version'] !== 1 || !Array.isArray(record['pinned'])) {
    return seedPinnedPanels(null, panels);
  }
  const valid = record['pinned'].filter((item): item is string => typeof item === 'string');
  return seedPinnedPanels(valid, panels);
}

export function savePinnedPanels<TId extends string = RightPanelId>(
  pinned: readonly TId[],
  storage: StorageLike = browserPinStorage(),
): void {
  writeJsonStorage(storage, STORAGE_KEY, { version: 1, pinned });
}
