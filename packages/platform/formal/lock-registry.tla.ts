/**
 * MODELED — mirrors the same-process lock registry in
 * `packages/platform/src/ctx/process-info.ts` (`HELD` set; `claimLock` adds,
 * `releaseLock` deletes, `holdsLock` reads). The module imports under TLA-ts,
 * but `createProcessInfo()` immediately hits TLA-ts's assertion against
 * reading host-varying `process.pid`/`process.platform`, and `HELD` has no
 * other exported access; the registry is therefore mirrored here. The
 * registry is module-scoped, so every runtime shares one `HELD` set.
 *
 * State: selected `key`, shadow set membership `claimedA` / `claimedB`, and
 * `actionTag` recording the last operation for step-property checking.
 * Bounds: two lock keys; no actor parameter restriction.
 * No constraints or symmetry reductions.
 * Exclusions: cross-process pid lock files and stale-holder takeover
 * (`packages/runtime/src/store/lock.ts`), liveness OS probing (delegated to the
 * shared `isProcessAlive` implementation), lock-file permissions.
 */
import { TLA } from 'tla-ts';

type LockKey = 'lock-a' | 'lock-b';
type ActionTag = 'none' | 'choose_key' | 'claim_a' | 'claim_b' | 'release_a' | 'release_b';

let key: LockKey = 'lock-a';
let claimedA = false;
let claimedB = false;
let actionTag: ActionTag = 'none';

export const chooseKey = (next: LockKey) => {
  key = next;
  actionTag = 'choose_key';
};

export const claim = () => {
  if (key === 'lock-a') {
    claimedA = true;
    actionTag = 'claim_a';
  } else {
    claimedB = true;
    actionTag = 'claim_b';
  }
};

export const release = () => {
  if (key === 'lock-a') {
    claimedA = false;
    actionTag = 'release_a';
  } else {
    claimedB = false;
    actionTag = 'release_b';
  }
};

export const claimedKeysAreBooleanSetMembership = () =>
  typeof claimedA === 'boolean' && typeof claimedB === 'boolean';

export const claimReleaseStepRules = TLA.always(
  (before: { actionTag: ActionTag; claimedA: boolean; claimedB: boolean }) => {
    if (actionTag === 'claim_a') {
      return claimedA && before.claimedB === claimedB;
    }
    if (actionTag === 'claim_b') {
      return claimedB && before.claimedA === claimedA;
    }
    if (actionTag === 'release_a') {
      return !claimedA && before.claimedB === claimedB;
    }
    if (actionTag === 'release_b') {
      return !claimedB && before.claimedA === claimedA;
    }
    if (actionTag === 'choose_key') {
      return before.claimedA === claimedA && before.claimedB === claimedB;
    }
    return true;
  },
);

export const actionTagMatchesSelectedKeyAndClaimState = () => {
  if (actionTag === 'claim_a') return claimedA && key === 'lock-a';
  if (actionTag === 'claim_b') return claimedB && key === 'lock-b';
  if (actionTag === 'release_a') return !claimedA && key === 'lock-a';
  if (actionTag === 'release_b') return !claimedB && key === 'lock-b';
  return true;
};
