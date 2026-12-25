/**
 * DIRECT — exercises `packages/web-sdk/src/client/plugins/scope-tree.ts`
 * (`provideScopedCapability`, `resolveScopedCapability`, `matchScore`, `release`
 * closure idempotence, `setActiveScope`/`getActiveScope`,
 * `mergeScopes`, `subscribeScopeRuntime`/`getScopeRuntimeSnapshot`, and
 * `scopesEqual`/`setActiveScope` over every snapshot field).
 *
 * State: release flags for six providers, last-release scope version/notify
 * counters, focused-scope preset, runtime scope-version counter, and
 * scope-field check ran/holds flags.
 * Bounds: one capability token, six providers (workspace/pane/session/targetId
 * scopes, one mismatched workspace, one later-registered workspace tie), each
 * release action once; focus preset ∈ {none, pane, session}; one deterministic
 * action mutates each of the 10 scalar fields plus `meta` through `a`/`b` and
 * repeats the final `meta` value as a no-op. All resolution targets are three
 * literal `ScopeSnapshot` presets. `Date.now` is unused.
 * No constraints or symmetry reductions.
 * Properties: cascade/workspace/pane/session/paneSlot/surface/targetId
 * resolution invariants, `mismatchedWorkspaceNeverWins`,
 * `releasedProviderNeverWins`, `releaseIsIdempotent`,
 * `activeScopeResolutionMatchesExplicitScope`,
 * `mergeScopesOverridesOnlyDefinedFields`,
 * `scopeFieldChangeNotifiesExactly`. Exclusions: React hooks, actual
 * components.
 */
import type { ScopeSnapshot } from '../src/client/plugins/scope-tree.ts';
import {
  createScopeRuntime,
  defineCapability,
  mergeScopes,
  scopesEqual,
} from '../src/client/plugins/scope-tree.ts';

type ProviderId = 'A' | 'B' | 'C' | 'D' | 'E' | 'G';
type FocusPreset = 'none' | 'pane' | 'session';

const token = defineCapability<number>('formal.scope-tree.capability');
const scopes = createScopeRuntime();

const handleA = scopes.provide(token, { workspaceId: 'w1' }, 1);
const handleB = scopes.provide(token, { workspaceId: 'w1', paneId: 'p1', paneSlotIndex: 2 }, 2);
const handleC = scopes.provide(token, { workspaceId: 'w1', paneId: 'p1', sessionId: 's1' }, 3);
const handleD = scopes.provide(token, { workspaceId: 'w2' }, 4);
const handleE = scopes.provide(token, { workspaceId: 'w1', surface: 's' }, 5);
const handleG = scopes.provide(token, { workspaceId: 'w1', targetId: 't1' }, 6);

let scopeNotifications = 0;
scopes.subscribe(() => {
  scopeNotifications += 1;
});

let releasedA = false;
let releasedB = false;
let releasedC = false;
let releasedD = false;
let releasedE = false;
let releasedG = false;
let lastRelease: ProviderId | 'none' = 'none';
let releaseVersionBefore = 0;
let releaseVersionAfterFirst = 0;
let releaseVersionAfterSecond = 0;
let releaseNotifyBefore = 0;
let releaseNotifyAfterFirst = 0;
let releaseNotifyAfterSecond = 0;
let focus: FocusPreset = 'none';

const isReleased = (which: ProviderId): boolean => {
  if (which === 'A') return releasedA;
  if (which === 'B') return releasedB;
  if (which === 'C') return releasedC;
  if (which === 'D') return releasedD;
  if (which === 'E') return releasedE;
  return releasedG;
};

const callReleaseHandle = (which: ProviderId): void => {
  if (which === 'A') handleA();
  else if (which === 'B') handleB();
  else if (which === 'C') handleC();
  else if (which === 'D') handleD();
  else if (which === 'E') handleE();
  else handleG();
};

export const release = (which: ProviderId) => {
  if (isReleased(which)) return;
  if (which === 'A') releasedA = true;
  else if (which === 'B') releasedB = true;
  else if (which === 'C') releasedC = true;
  else if (which === 'D') releasedD = true;
  else if (which === 'E') releasedE = true;
  else releasedG = true;
  lastRelease = which;
  releaseVersionBefore = scopes.getSnapshot();
  releaseNotifyBefore = scopeNotifications;
  callReleaseHandle(which);
  releaseVersionAfterFirst = scopes.getSnapshot();
  releaseNotifyAfterFirst = scopeNotifications;
  callReleaseHandle(which);
  releaseVersionAfterSecond = scopes.getSnapshot();
  releaseNotifyAfterSecond = scopeNotifications;
};

export const focusScope = (next: FocusPreset) => {
  if (focus !== 'none') return;
  focus = next;
  if (next === 'none') scopes.setActive({});
  else if (next === 'pane') scopes.setActive({ workspaceId: 'w1', paneId: 'p1' });
  else scopes.setActive({ workspaceId: 'w1', paneId: 'p1', sessionId: 's1' });
};

const expectedWorkspaceWinner = (): number | undefined => {
  if (!releasedG) return 6;
  if (!releasedE) return 5;
  if (!releasedC) return 3;
  if (!releasedB) return 2;
  if (!releasedA) return 1;
  return undefined;
};

const expectedPaneWinner = (): number | undefined => {
  if (!releasedC) return 3;
  if (!releasedB) return 2;
  return expectedWorkspaceWinner();
};

const expectedSessionWinner = (): number | undefined => {
  if (!releasedC) return 3;
  return expectedPaneWinner();
};

const expectedSlotWinner = (): number | undefined => {
  if (!releasedB) return 2;
  return expectedPaneWinner();
};

const expectedSurfaceWinner = (): number | undefined => {
  if (!releasedE) return 5;
  return expectedWorkspaceWinner();
};

const sessionTarget: ScopeSnapshot = {
  workspaceId: 'w1',
  paneId: 'p1',
  sessionId: 's1',
};
const paneTarget: ScopeSnapshot = { workspaceId: 'w1', paneId: 'p1' };
const slotTarget: ScopeSnapshot = { workspaceId: 'w1', paneId: 'p1', paneSlotIndex: 2 };
const surfaceTarget: ScopeSnapshot = { workspaceId: 'w1', surface: 's' };
const workspaceTarget: ScopeSnapshot = { workspaceId: 'w1' };
const targetIdTarget: ScopeSnapshot = { workspaceId: 'w1', targetId: 't1' };

export const workspaceResolutionIsLatestMatchingRegistration = () =>
  scopes.resolve(token, workspaceTarget) === expectedWorkspaceWinner();

export const paneResolutionFallsBackFromSessionScope = () =>
  scopes.resolve(token, paneTarget) === expectedPaneWinner();

export const sessionResolutionPrefersSessionScope = () =>
  scopes.resolve(token, sessionTarget) === expectedSessionWinner();

export const paneSlotResolutionPrefersSlotScope = () =>
  scopes.resolve(token, slotTarget) === expectedSlotWinner();

export const surfaceResolutionPrefersSurfaceScope = () =>
  scopes.resolve(token, surfaceTarget) === expectedSurfaceWinner();

export const targetIdMatchDominatesOtherFields = () =>
  scopes.resolve(token, targetIdTarget) === (releasedG ? expectedWorkspaceWinner() : 6);

export const mismatchedWorkspaceNeverWins = () => {
  const targets: readonly ScopeSnapshot[] = [
    workspaceTarget,
    paneTarget,
    slotTarget,
    sessionTarget,
    surfaceTarget,
    targetIdTarget,
  ];
  for (const target of targets) {
    if (scopes.resolve(token, target) === 4) return false;
  }
  return true;
};

export const releasedProviderNeverWins = () => {
  const targets: readonly ScopeSnapshot[] = [
    workspaceTarget,
    paneTarget,
    slotTarget,
    sessionTarget,
    surfaceTarget,
    targetIdTarget,
  ];
  for (const target of targets) {
    const result = scopes.resolve(token, target);
    if (result === undefined) continue;
    if (releasedA && result === 1) return false;
    if (releasedB && result === 2) return false;
    if (releasedC && result === 3) return false;
    if (releasedD && result === 4) return false;
    if (releasedE && result === 5) return false;
    if (releasedG && result === 6) return false;
  }
  return true;
};

export const releaseIsIdempotent = () => {
  if (lastRelease === 'none') return true;
  return (
    releaseVersionAfterFirst === releaseVersionBefore + 1 &&
    releaseVersionAfterSecond === releaseVersionAfterFirst &&
    releaseNotifyAfterFirst === releaseNotifyBefore + 1 &&
    releaseNotifyAfterSecond === releaseNotifyAfterFirst
  );
};

export const activeScopeResolutionMatchesExplicitScope = () => {
  if (focus === 'none') return true;
  const explicit = focus === 'pane' ? paneTarget : sessionTarget;
  const expected = focus === 'pane' ? expectedPaneWinner() : expectedSessionWinner();
  return (
    scopes.resolve(token) === expected &&
    scopes.resolve(token, scopes.active()) === expected &&
    scopes.resolve(token) === scopes.resolve(token, explicit)
  );
};

export const mergeScopesOverridesOnlyDefinedFields = () => {
  const parent: ScopeSnapshot = {
    workspaceId: 'w1',
    paneId: 'p0',
    meta: { a: 1, b: 2 },
  };
  const child: ScopeSnapshot = {
    workspaceId: 'w2',
    paneId: undefined,
    meta: { b: 3, c: 4 },
  };
  const merged = mergeScopes(parent, child);
  const meta = merged.meta;
  return (
    merged.workspaceId === 'w2' &&
    merged.paneId === 'p0' &&
    meta !== undefined &&
    meta['a'] === 1 &&
    meta['b'] === 3 &&
    meta['c'] === 4
  );
};

type ScopeField =
  | 'scopeId'
  | 'workspaceId'
  | 'paneId'
  | 'paneSlotIndex'
  | 'sessionId'
  | 'runId'
  | 'participantId'
  | 'channelSlug'
  | 'surface'
  | 'targetId'
  | 'meta';

let scopeFieldCheckRan = false;
let scopeFieldCheckHolds = true;

const fieldScope = (field: ScopeField, value: 'a' | 'b'): ScopeSnapshot => {
  if (field === 'paneSlotIndex') return { paneSlotIndex: value === 'a' ? 1 : 2 };
  if (field === 'meta') return { meta: { key: value } };
  if (field === 'scopeId') return { scopeId: value };
  if (field === 'workspaceId') return { workspaceId: value };
  if (field === 'paneId') return { paneId: value };
  if (field === 'sessionId') return { sessionId: value };
  if (field === 'runId') return { runId: value };
  if (field === 'participantId') return { participantId: value };
  if (field === 'channelSlug') return { channelSlug: value };
  if (field === 'surface') return { surface: value };
  return { targetId: value };
};

const verifyFieldMutation = (field: ScopeField, value: 'a' | 'b'): void => {
  const current = scopes.active();
  const next = fieldScope(field, value);
  const changed = !scopesEqual(current, next);
  const beforeVersion = scopes.getSnapshot();
  const beforeNotifications = scopeNotifications;
  scopes.setActive(next);
  const notified =
    scopes.getSnapshot() === beforeVersion + 1 && scopeNotifications === beforeNotifications + 1;
  if (
    changed !== notified ||
    !scopesEqual(next, scopes.active()) ||
    scopes.getSnapshot() !== beforeVersion + (changed ? 1 : 0)
  ) {
    scopeFieldCheckHolds = false;
  }
};

/**
 * Deterministic check over every snapshot field: changing any scalar field or
 * `meta` notifies exactly once, while an identical `meta` snapshot is a no-op.
 */
export const checkScopeFields = () => {
  if (scopeFieldCheckRan || focus !== 'none') return;
  scopeFieldCheckRan = true;
  for (const field of [
    'scopeId',
    'workspaceId',
    'paneId',
    'paneSlotIndex',
    'sessionId',
    'runId',
    'participantId',
    'channelSlug',
    'surface',
    'targetId',
    'meta',
  ] as const) {
    verifyFieldMutation(field, 'a');
    verifyFieldMutation(field, 'b');
  }
  verifyFieldMutation('meta', 'b');
};

export const scopeFieldChangeNotifiesExactly = () => !scopeFieldCheckRan || scopeFieldCheckHolds;

// Runtime isolation: a second scope instance never observes this model's state.
const isolatedScopes = createScopeRuntime();
isolatedScopes.setActive({ sessionId: 'isolated-session' });
const isolatedProvider = isolatedScopes.provide(token, { sessionId: 'isolated-session' }, 99);
const isolationSnapshot = {
  active: isolatedScopes.active().sessionId === 'isolated-session',
  ownResolve: isolatedScopes.resolve(token) === 99,
  foreignActive: scopes.active().sessionId !== 'isolated-session',
  foreignResolve: scopes.resolve(token) !== 99,
};
isolatedProvider();
isolatedScopes.dispose();

export const runtimeIsolationHolds = () =>
  isolationSnapshot.active &&
  isolationSnapshot.ownResolve &&
  isolationSnapshot.foreignActive &&
  isolationSnapshot.foreignResolve;
