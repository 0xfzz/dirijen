/**
 * MODELED — mirrors the one-shot `runAcp` lifecycle in `packages/acp/src/transport.ts`:
 * spawn, `establishSession` handshake, `streamPromptTurn`, and the `finally`
 * cleanup that stops the whole process tree on every exit path (normal
 * completion, handshake error, turn error, abort, or process exit before/after
 * handshake). Direct import pulls Effect/Node built-ins TLA-ts cannot load.
 * Shared by every ACP wrapper's `run()` path (agy/opencode/commandcode).
 *
 * State: `phase`, `processAlive`, `childStops`, `closeBackgroundCalls`.
 * Bounds: one one-shot process, single terminal transition.
 * No constraints or symmetry reductions.
 * Properties: terminal paths stop the child once and close background work
 * once; non-terminal phases have not stopped/closed it; handshake/turn phases
 * imply a live process; terminal states never reopen; cleanup is idempotent/
 * exactly once (no successful path returns with a live process tree).
 * Exclusions: polite cancel grace wait details, real RPC/JSONL I/O, event
 * shaping/tail-quiet/lifetime hold (`turn.tla.ts`), handshake order
 * (`handshake.tla.ts`), abort listener mechanics, exact error text.
 */
import { TLA } from 'tla-ts';

type Phase = 'idle' | 'handshaking' | 'turning' | 'done' | 'failed';

let phase: Phase = 'idle';
let processAlive = false;
let childStops: 0 | 1 = 0;
let closeBackgroundCalls: 0 | 1 = 0;

const finish = (terminal: 'done' | 'failed'): void => {
  phase = terminal;
  processAlive = false;
  childStops = 1;
  closeBackgroundCalls = 1;
};

export const spawnProcess = () => {
  if (phase !== 'idle') return;
  phase = 'handshaking';
  processAlive = true;
  childStops = 0;
  closeBackgroundCalls = 0;
};

export const handshakeSucceeds = () => {
  if (phase !== 'handshaking' || !processAlive) return;
  phase = 'turning';
};

export const handshakeFails = () => {
  if (phase !== 'handshaking') return;
  finish('failed');
};

export const processExitsDuringHandshake = () => {
  if (phase !== 'handshaking' || !processAlive) return;
  // The RPC client latches the exit and rejects pending requests (rpc.tla.ts);
  // runAcp's finally still stops/closes the process tree.
  finish('failed');
};

export const turnCompletes = () => {
  if (phase !== 'turning' || !processAlive) return;
  finish('done');
};

export const turnFails = () => {
  if (phase !== 'turning') return;
  finish('failed');
};

export const turnAborts = () => {
  if (phase !== 'turning') return;
  finish('failed');
};

export const processExitsMidTurn = () => {
  if (phase !== 'turning' || !processAlive) return;
  finish('failed');
};

export const terminalAlwaysStoppedExactlyOnce = () =>
  phase === 'done' || phase === 'failed'
    ? childStops === 1 && closeBackgroundCalls === 1 && !processAlive
    : childStops === 0 &&
      closeBackgroundCalls === 0 &&
      processAlive === (phase === 'handshaking' || phase === 'turning');

export const liveOnlyWhileRunning = () => processAlive === (phase === 'handshaking' || phase === 'turning');

export const spawnedCanHandshake = () => phase !== 'idle' || (!processAlive && childStops === 0);

export const terminalNeverReopens = TLA.always((before: { phase: Phase }) =>
  before.phase !== 'done' && before.phase !== 'failed' ? true : phase === before.phase,
);

export const phaseStepRules = TLA.always((before: { phase: Phase }) => {
  if (before.phase === 'idle') return phase === 'idle' || phase === 'handshaking';
  if (before.phase === 'handshaking')
    return phase === 'handshaking' || phase === 'turning' || phase === 'failed';
  if (before.phase === 'turning') return phase === 'turning' || phase === 'done' || phase === 'failed';
  return phase === before.phase;
});
