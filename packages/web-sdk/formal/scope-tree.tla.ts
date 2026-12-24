/**
 * DIRECT — exercises `packages/web-sdk/src/client/plugins/scope-tree.ts`
 * (`provideScopedCapability`, `resolveScopedCapability`, `matchScore`, `release`
 * closure idempotence, `setActiveScope`/`getActiveScope`,
 * `mergeScopes`, `subscribeScopeRuntime`/`getScopeRuntimeSnapshot`).
 *
 * State: release flags for six providers, last-release scope version/notify
 * counters, focused-scope preset, and the runtime scope-version counter.
 * Bounds: one capability token, six providers (workspace/pane/session/targetId
 * scopes, one mismatched workspace, one later-registered workspace tie), each
 * release action once; focus preset ∈ {none, pane, session}. All resolution
 * targets are three literal `ScopeSnapshot` presets. `Date.now` is unused.
 * No constraints or symmetry reductions.
 * Exclusions: `ScopedCapabilityRegistry` callers elsewhere, scope comparison
 * fields intentionally omitted by `setActiveScope` (`runId`, `participantId`,
 * `channelSlug`, `meta`), React hooks, actual components.
 */
import type { ScopeSnapshot } from '../src/client/plugins/scope-tree.ts';
import {
  defineCapability,
  getActiveScope,
  getScopeRuntimeSnapshot,
  mergeScopes,
  provideScopedCapability,
  resolveScopedCapability,
  setActiveScope,
  subscribeScopeRuntime,
} from '../src/client/plugins/scope-tree.ts';

type ProviderId = 'A' | 'B' | 'C' | 'D' | 'E' | 'G';
type FocusPreset = 'none' | 'pane' | 'session';

const token = defineCapability<number>('formal.scope-tree.capability');

const handleA = provideScopedCapability(token, { workspaceId: 'w1' }, 1);
const handleB = provideScopedCapability(token, { workspaceId: 'w1', paneId: 'p1', paneSlotIndex: 2 }, 2);
const handleC = provideScopedCapability(token, { workspaceId: 'w1', paneId: 'p1', sessionId: 's1' }, 3);
const handleD = provideScopedCapability(token, { workspaceId: 'w2' }, 4);
const handleE = provideScopedCapability(token, { workspaceId: 'w1', surface: 's' }, 5);
const handleG = provideScopedCapability(token, { workspaceId: 'w1', targetId: 't1' }, 6);

let scopeNotifications = 0;
subscribeScopeRuntime(() => {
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
  releaseVersionBefore = getScopeRuntimeSnapshot();
  releaseNotifyBefore = scopeNotifications;
  callReleaseHandle(which);
  releaseVersionAfterFirst = getScopeRuntimeSnapshot();
  releaseNotifyAfterFirst = scopeNotifications;
  callReleaseHandle(which);
  releaseVersionAfterSecond = getScopeRuntimeSnapshot();
  releaseNotifyAfterSecond = scopeNotifications;
};

export const focusScope = (next: FocusPreset) => {
  if (focus !== 'none') return;
  focus = next;
  if (next === 'none') setActiveScope({});
  else if (next === 'pane') setActiveScope({ workspaceId: 'w1', paneId: 'p1' });
  else setActiveScope({ workspaceId: 'w1', paneId: 'p1', sessionId: 's1' });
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
  resolveScopedCapability(token, workspaceTarget) === expectedWorkspaceWinner();

export const paneResolutionFallsBackFromSessionScope = () =>
  resolveScopedCapability(token, paneTarget) === expectedPaneWinner();

export const sessionResolutionPrefersSessionScope = () =>
  resolveScopedCapability(token, sessionTarget) === expectedSessionWinner();

export const paneSlotResolutionPrefersSlotScope = () =>
  resolveScopedCapability(token, slotTarget) === expectedSlotWinner();

export const surfaceResolutionPrefersSurfaceScope = () =>
  resolveScopedCapability(token, surfaceTarget) === expectedSurfaceWinner();

export const targetIdMatchDominatesOtherFields = () =>
  resolveScopedCapability(token, targetIdTarget) === (releasedG ? expectedWorkspaceWinner() : 6);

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
    if (resolveScopedCapability(token, target) === 4) return false;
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
    const result = resolveScopedCapability(token, target);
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
    resolveScopedCapability(token) === expected &&
    resolveScopedCapability(token, getActiveScope()) === expected &&
    resolveScopedCapability(token) === resolveScopedCapability(token, explicit)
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
