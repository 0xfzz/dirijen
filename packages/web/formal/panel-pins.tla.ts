/**
 * DIRECT — exercises `packages/web/src/client/panels/panel-pins.ts`
 * (`seedPinnedPanels`, `pinRightPanel`, `unpinRightPanel`,
 * `availableRightPanels`, `visiblePinnedPanels`, `loadPinnedPanels`,
 * `savePinnedPanels`, `isRightPanelId`, `getRightPanelMeta`).
 *
 * State: `pinned` (ordered pinned panel ids), `hasSession`, `activeId`, `limit`
 * (-1..3), last action/id/result, and case-check result.
 * Actions: `pin`, `unpin`, `setEnv` (10 environment presets), `checkPinCase`.
 * Bounds: six built-in panels, pin cap 3, limits -1..3, fixed storage payload
 * fixtures.
 * Properties: pinned ids are unique/known and never exceed the cap; pinning a
 * new panel at cap rejects without mutating while duplicate/under-cap pins
 * succeed and unknown panel ids are rejected without mutating; unpin removes
 * only the target and preserves order; visible panels are a unique subset of
 * available pinned panels, respect positive limits, hide all pins (including
 * active overflow panels) for non-positive limits, omit session-only panels
 * without a session, and keep an active overflow panel reachable under a
 * positive limit; seed/load preserve explicit empty arrays, filter
 * unknown/duplicate ids, cap at three, and fall back to defaults for
 * missing/malformed/wrong-version storage; save/load round-trips.
 * Exclusions: React rendering, top-bar overflow menu UI, localStorage quota
 * errors, cross-tab storage events, plugin-contributed panel metadata.
 */
import {
  availableRightPanels,
  getRightPanelMeta,
  isRightPanelId,
  loadPinnedPanels,
  MAX_PINNED_PANELS,
  PIN_LIMIT_MESSAGE,
  PIN_UNKNOWN_MESSAGE,
  pinRightPanel,
  RIGHT_PANELS,
  type RightPanelId,
  savePinnedPanels,
  seedPinnedPanels,
  unpinRightPanel,
  visiblePinnedPanels,
} from '../src/client/panels/panel-pins.ts';

type PanelId = 'files' | 'git' | 'overview' | 'tools' | 'agents' | 'logs';
type ActivePreset = 'none' | PanelId;
type EnvCase =
  | 'session_full'
  | 'session_compact'
  | 'session_limit1'
  | 'session_zero_limit'
  | 'session_negative_limit'
  | 'no_session_full'
  | 'no_session_compact'
  | 'active_overflow'
  | 'active_in_head'
  | 'active_unavailable';
type PinCase =
  | 'seed_null'
  | 'seed_empty'
  | 'seed_filter_cap'
  | 'available_no_session'
  | 'pin_duplicate'
  | 'pin_limit'
  | 'pin_under_limit'
  | 'pin_unknown'
  | 'unpin_missing'
  | 'unpin_order'
  | 'visible_no_session'
  | 'visible_active_preserved'
  | 'visible_active_in_head'
  | 'visible_active_unavailable'
  | 'visible_limit_one_overflow'
  | 'visible_zero_limit'
  | 'visible_negative_limit'
  | 'storage_roundtrip'
  | 'storage_malformed'
  | 'storage_wrong_version'
  | 'storage_valid_empty'
  | 'storage_filters_nonstrings'
  | 'load_missing'
  | 'meta_and_id_checks';

let pinned: PanelId[] = ['files', 'git', 'overview'];
let hasSession = true;
let activeId: ActivePreset = 'files';
let limit: -1 | 0 | 1 | 2 | 3 = 3;
let lastCase: PinCase | 'none' = 'none';
let caseHolds = true;

const sameIds = (a: readonly string[], b: readonly string[]): boolean => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
};

const uniqueKnown = (ids: readonly string[]): boolean => {
  const seen = new Set<string>();
  for (const id of ids) {
    if (!isRightPanelId(id) || seen.has(id)) return false;
    seen.add(id);
  }
  return true;
};

const activeValue = (preset: ActivePreset): RightPanelId | null => (preset === 'none' ? null : preset);

const applyEnv = (env: EnvCase) => {
  if (env === 'session_full') {
    hasSession = true;
    activeId = 'files';
    limit = 3;
  } else if (env === 'session_compact') {
    hasSession = true;
    activeId = 'git';
    limit = 2;
  } else if (env === 'session_limit1') {
    hasSession = true;
    activeId = 'overview';
    limit = 1;
  } else if (env === 'session_zero_limit') {
    hasSession = true;
    activeId = 'overview';
    limit = 0;
  } else if (env === 'session_negative_limit') {
    hasSession = true;
    activeId = 'overview';
    limit = -1;
  } else if (env === 'no_session_full') {
    hasSession = false;
    activeId = 'none';
    limit = 3;
  } else if (env === 'no_session_compact') {
    hasSession = false;
    activeId = 'files';
    limit = 2;
  } else if (env === 'active_overflow') {
    hasSession = true;
    activeId = 'overview';
    limit = 2;
  } else if (env === 'active_in_head') {
    hasSession = true;
    activeId = 'git';
    limit = 2;
  } else {
    hasSession = false;
    activeId = 'files';
    limit = 1;
  }
};

export const pin = (id: PanelId) => {
  if (lastCase !== 'none') return;
  const result = pinRightPanel(pinned, id);
  if (result.ok) pinned = result.pinned;
};

export const unpin = (id: PanelId) => {
  if (lastCase !== 'none') return;
  pinned = unpinRightPanel(pinned, id);
};

export const setEnv = (env: EnvCase) => {
  if (lastCase !== 'none') return;
  applyEnv(env);
};

const fakeStorage = (initial: string | null) => {
  let value = initial;
  return {
    getItem: (key: string) => (key === 'dirijen.pinnedPanels.v1' ? value : null),
    setItem: (key: string, next: string) => {
      if (key === 'dirijen.pinnedPanels.v1') value = next;
    },
    read: () => value,
  };
};

const evaluatePinCase = (id: PinCase): boolean => {
  if (id === 'seed_null') {
    return sameIds(seedPinnedPanels(null), ['files', 'git', 'overview']);
  }
  if (id === 'seed_empty') return seedPinnedPanels([]).length === 0;
  if (id === 'seed_filter_cap') {
    const seeded = seedPinnedPanels(['logs', 'logs', 'bogus', 'files', 'git', 'overview', 'tools']);
    return sameIds(seeded, ['logs', 'files', 'git']);
  }
  if (id === 'available_no_session') {
    const without = availableRightPanels(false).map((panel) => panel.id);
    const withSession = availableRightPanels(true).map((panel) => panel.id);
    return sameIds(without, ['overview', 'logs']) && withSession.length === 6;
  }
  if (id === 'pin_duplicate') {
    const result = pinRightPanel(['files', 'git'], 'files');
    return result.ok && sameIds(result.pinned, ['files', 'git']);
  }
  if (id === 'pin_limit') {
    const result = pinRightPanel(['files', 'git', 'overview'], 'tools');
    return !result.ok && result.error === PIN_LIMIT_MESSAGE;
  }
  if (id === 'pin_under_limit') {
    const result = pinRightPanel(['files'], 'tools');
    return result.ok && sameIds(result.pinned, ['files', 'tools']);
  }
  if (id === 'pin_unknown') {
    const result = pinRightPanel(['files'], 'bogus');
    return !result.ok && result.error === PIN_UNKNOWN_MESSAGE;
  }
  if (id === 'unpin_missing') {
    return sameIds(unpinRightPanel(['files'], 'git'), ['files']);
  }
  if (id === 'unpin_order') {
    return sameIds(unpinRightPanel(['files', 'git', 'overview'], 'git'), ['files', 'overview']);
  }
  if (id === 'visible_no_session') {
    const visible = visiblePinnedPanels(['files', 'git', 'overview'], false, 'files', 2);
    return sameIds(
      visible.map((panel) => panel.id),
      ['overview'],
    );
  }
  if (id === 'visible_active_preserved') {
    const visible = visiblePinnedPanels(['files', 'git', 'overview'], true, 'overview', 2);
    return sameIds(
      visible.map((panel) => panel.id),
      ['files', 'overview'],
    );
  }
  if (id === 'visible_active_in_head') {
    const visible = visiblePinnedPanels(['files', 'git', 'overview'], true, 'git', 2);
    return sameIds(
      visible.map((panel) => panel.id),
      ['files', 'git'],
    );
  }
  if (id === 'visible_active_unavailable') {
    const visible = visiblePinnedPanels(['files', 'git', 'overview'], false, 'files', 1);
    return sameIds(
      visible.map((panel) => panel.id),
      ['overview'],
    );
  }
  if (id === 'visible_limit_one_overflow') {
    const visible = visiblePinnedPanels(['files', 'git', 'overview'], true, 'overview', 1);
    return sameIds(
      visible.map((panel) => panel.id),
      ['overview'],
    );
  }
  if (id === 'visible_zero_limit') {
    return visiblePinnedPanels(['files', 'git', 'overview'], true, 'overview', 0).length === 0;
  }
  if (id === 'visible_negative_limit') {
    return visiblePinnedPanels(['files', 'git', 'overview'], true, 'overview', -1).length === 0;
  }
  if (id === 'storage_roundtrip') {
    const storage = fakeStorage(null);
    savePinnedPanels(['logs', 'files'], storage);
    const loaded = loadPinnedPanels(storage);
    return sameIds(loaded, ['logs', 'files']) && storage.read() !== null;
  }
  if (id === 'storage_malformed') {
    return sameIds(loadPinnedPanels(fakeStorage('{bad')), ['files', 'git', 'overview']);
  }
  if (id === 'storage_wrong_version') {
    return sameIds(loadPinnedPanels(fakeStorage(JSON.stringify({ version: 2, pinned: ['logs'] }))), [
      'files',
      'git',
      'overview',
    ]);
  }
  if (id === 'storage_valid_empty') {
    return loadPinnedPanels(fakeStorage(JSON.stringify({ version: 1, pinned: [] }))).length === 0;
  }
  if (id === 'storage_filters_nonstrings') {
    const loaded = loadPinnedPanels(
      fakeStorage(JSON.stringify({ version: 1, pinned: ['logs', 3, 'bogus', 'files'] })),
    );
    return sameIds(loaded, ['logs', 'files']);
  }
  if (id === 'load_missing') {
    return sameIds(loadPinnedPanels(fakeStorage(null)), ['files', 'git', 'overview']);
  }
  return (
    isRightPanelId('files') &&
    !isRightPanelId('bogus') &&
    getRightPanelMeta('files').sessionOnly &&
    !getRightPanelMeta('logs').sessionOnly &&
    RIGHT_PANELS.length === 6
  );
};

export const checkPinCase = (id: PinCase) => {
  if (lastCase !== 'none') return;
  lastCase = id;
  caseHolds = evaluatePinCase(id);
};

export const pinnedWithinLimit = () =>
  pinned.length <= MAX_PINNED_PANELS && pinned.length <= 3 && uniqueKnown(pinned);

export const visiblePanelsPolicyHolds = () => {
  const visible = visiblePinnedPanels(pinned, hasSession, activeValue(activeId), limit);
  const visibleIds = visible.map((panel) => panel.id);
  const availableIds = availableRightPanels(hasSession).map((panel) => panel.id);
  if (!uniqueKnown(visibleIds)) return false;
  if (limit > 0) {
    if (visible.length > limit) return false;
  } else if (visibleIds.length !== 0) {
    return false;
  }
  for (const id of visibleIds) {
    if (!pinned.includes(id as PanelId) || !availableIds.includes(id)) return false;
  }
  const resolved: PanelId[] = [];
  for (const id of pinned) if (availableIds.includes(id)) resolved.push(id);
  if (limit <= 0) return true;
  if (resolved.length <= limit && !sameIds(visibleIds, resolved)) return false;
  if (resolved.length > limit && activeId !== 'none') {
    const active = activeId as PanelId;
    if (pinned.includes(active) && availableIds.includes(active) && !visibleIds.includes(active)) {
      return false;
    }
  }
  return true;
};

export const pinCasesHold = () => lastCase === 'none' || caseHolds;
