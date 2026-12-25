/**
 * MODELED — mirrors `packages/platform/src/atomic-write.ts` (`writeFileAtomic`)
 * sequencing: mkdir(parent) -> unique sibling temp -> open(mode) -> write ->
 * sync -> close (in finally) -> rename -> rm(temp) + rethrow on rename failure.
 * Production uses global `crypto.randomUUID()` and delegates filesystem I/O to
 * the injected `FileSystem` port (host I/O), so the steps are reproduced as
 * guarded actions over abstract file state.
 *
 * State: `phase`, `target` (old/new), `temp` (none/empty/partial/full),
 * `handleOpen`, `synced`, `failure`, `renameSucceeded`.
 * Bounds: fixed initial target `old`; boolean failure/crash outcomes; literal
 * phase union.
 * No constraints or symmetry reductions.
 * Exclusions: parent-directory creation mode, real UUID/pid uniqueness of temp
 * names across concurrent writers, EISDIR/permission error codes, filesystem
 * durability after crash, cleanup of temp files on write/sync failure (source
 * only removes temp when rename fails).
 */
type WritePhase =
  | 'init'
  | 'dir_ready'
  | 'opened'
  | 'written'
  | 'synced'
  | 'closed'
  | 'write_failed'
  | 'write_failed_closed'
  | 'rename_failed'
  | 'cleaned'
  | 'errored'
  | 'renamed'
  | 'crashed';

type TargetContent = 'old' | 'new';
type TempContent = 'none' | 'empty' | 'partial' | 'full';
type Failure = 'none' | 'write_error' | 'rename_error';

let phase: WritePhase = 'init';
let target: TargetContent = 'old';
let temp: TempContent = 'none';
let handleOpen = false;
let synced = false;
let failure: Failure = 'none';
let renameSucceeded = false;

// writeFileAtomic line 24: await mkdir(dirname(path), { recursive: true, ... }).
export const mkdirDirectory = () => {
  if (phase !== 'init') return;
  phase = 'dir_ready';
};

// writeFileAtomic lines 28-29: compute unique sibling temp and open(tmp, 'w', mode).
export const openTempFile = () => {
  if (phase !== 'dir_ready') return;
  phase = 'opened';
  temp = 'empty';
  handleOpen = true;
};

// writeFileAtomic line 32: await handle.writeFile(data, 'utf8').
export const writeTempFile = (fails: boolean) => {
  if (phase !== 'opened') return;
  if (fails) {
    phase = 'write_failed';
    temp = 'partial';
    failure = 'write_error';
    return;
  }
  phase = 'written';
  temp = 'full';
};

// writeFileAtomic line 33: await handle.sync().
export const syncTempFile = (fails: boolean) => {
  if (phase !== 'written') return;
  if (fails) {
    phase = 'write_failed';
    failure = 'write_error';
    return;
  }
  phase = 'synced';
  synced = true;
};

// writeFileAtomic lines 35-36: finally { await handle.close() } on success or failure.
export const closeHandle = () => {
  if (!handleOpen) return;
  if (phase === 'synced') {
    phase = 'closed';
    handleOpen = false;
    return;
  }
  if (phase === 'write_failed') {
    phase = 'write_failed_closed';
    handleOpen = false;
  }
};

// writeFileAtomic lines 38-41: rename(tmp, path); on failure rm(tmp) then throw.
export const renameTempFile = (fails: boolean) => {
  if (phase !== 'closed') return;
  if (fails) {
    phase = 'rename_failed';
    failure = 'rename_error';
    return;
  }
  phase = 'renamed';
  target = 'new';
  temp = 'none';
  renameSucceeded = true;
};

// writeFileAtomic line 40: await rm(tmp, { force: true }) in the rename catch.
export const removeFailedTemp = () => {
  if (phase !== 'rename_failed') return;
  phase = 'cleaned';
  temp = 'none';
};

// writeFileAtomic line 41: throw error after the failure path settles.
export const rethrowFailure = () => {
  if (phase !== 'write_failed_closed' && phase !== 'cleaned') return;
  phase = 'errored';
};

// Process crash at any non-terminal point: the handle closes, temp may remain.
export const crash = () => {
  if (phase === 'crashed' || phase === 'errored') return;
  phase = 'crashed';
  handleOpen = false;
};

export const targetIsAlwaysOldOrNewCompleteContent = () => target === 'old' || target === 'new';

export const newTargetOnlyAfterSyncedClosedRename = () => {
  if (target !== 'new') return true;
  return (
    renameSucceeded &&
    synced &&
    !handleOpen &&
    temp === 'none' &&
    failure === 'none' &&
    (phase === 'renamed' || phase === 'crashed')
  );
};

export const oldTargetUntilRenameSucceeds = () => renameSucceeded || target === 'old';

export const renameRequiresSyncedClosedHandleAndCompleteTemp = () => {
  if (!renameSucceeded) return true;
  return synced && !handleOpen && (phase === 'renamed' || (phase === 'crashed' && temp === 'none'));
};

export const renameFailureRemovesTempBeforeSurfacingError = () => {
  if (failure !== 'rename_error') return true;
  if (target !== 'old' || handleOpen) return false;
  if (phase === 'rename_failed') return temp === 'full';
  if (phase === 'cleaned' || phase === 'errored') return temp === 'none';
  if (phase === 'crashed') return temp === 'full' || temp === 'none';
  return false;
};

export const writeOrSyncFailureNeverReachesRename = () => {
  if (failure !== 'write_error') return true;
  return target === 'old' && !renameSucceeded && phase !== 'renamed';
};

export const openHandleExistsOnlyAlongTheWritePath = () => {
  if (!handleOpen) return true;
  return phase === 'opened' || phase === 'written' || phase === 'synced' || phase === 'write_failed';
};

export const closedOrTerminalPathsReleaseHandle = () => {
  if (handleOpen) return true;
  return (
    phase === 'init' ||
    phase === 'dir_ready' ||
    phase === 'closed' ||
    phase === 'write_failed_closed' ||
    phase === 'rename_failed' ||
    phase === 'cleaned' ||
    phase === 'errored' ||
    phase === 'renamed' ||
    phase === 'crashed'
  );
};

export const directoryExistsBeforeAnyTempFile = () =>
  (phase !== 'init' || temp === 'none') && (phase !== 'dir_ready' || temp === 'none');
