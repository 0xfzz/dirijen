/**
 * MODELED — mirrors the long-lived ACP session lifecycle in
 * `packages/acp/src/session.ts` (`answeredWithin` race, `openAcpSession`
 * setup/control error cleanup, post-open `send` exited-guard, controls raced
 * against exit/timeout, and close stopping the child). The module imports
 * Effect + `@dirijen/harness-kit`/platform whose Node built-ins TLA-ts cannot
 * load, so the lifecycle is abstracted here. Shared by every ACP wrapper
 * (agy, opencode ACP, commandcode).
 *
 * State: `phase`, `processAlive`, `setupOutcome`, `childStops`,
 * `handleReturned`, `lastSend`, `controlPhase`, `lastControl`.
 * Bounds: one bootstrap, one send/control observation per session; setup race
 * outcomes ok/error/exit/timeout; control outcomes ok/work-error/exit/timeout.
 * No constraints or symmetry reductions.
 * Properties: ready requires setup success; failed setup always stopped the
 * child and never returned a handle; handles only from ready; setup outcome
 * settles once; process death never revives; send after process exit is a
 * process-ended failure (never clean); controls after exit/timeout/work error
 * never succeed; control outcome settles once; terminal failed state never
 * reopens; close stops the child at most once.
 * Exclusions: concrete RPC/JSONL wire, `establishSession` call order
 * (`handshake.tla.ts`), prompt turn event stream (`turn.tla.ts`), compaction,
 * exact timeout durations/error text, background inbound handler close, Effect
 * fiber internals, `runAcp` one-shot process cleanup (`run.tla.ts`).
 */
import { TLA } from 'tla-ts';

type Phase = 'spawned' | 'setup_pending' | 'ready' | 'failed';
type SetupOutcome = 'pending' | 'ok' | 'error' | 'exit' | 'timeout';
type SendOutcome = 'none' | 'started' | 'process_ended';
type ControlPhase = 'idle' | 'pending' | 'ok' | 'failed';
type ControlOutcome = 'none' | 'ok' | 'work_error' | 'exit_error' | 'timeout_error';

let phase: Phase = 'spawned';
let processAlive = true;
let setupOutcome: SetupOutcome = 'pending';
let childStops: 0 | 1 = 0;
let handleReturned = false;
let lastSend: SendOutcome = 'none';
let controlPhase: ControlPhase = 'idle';
let lastControl: ControlOutcome = 'none';
let controlResolvedAlive = false;

export const startOpen = () => {
  if (phase !== 'spawned') return;
  processAlive = true;
  setupOutcome = 'pending';
  childStops = 0;
  handleReturned = false;
  lastSend = 'none';
  controlPhase = 'idle';
  lastControl = 'none';
  phase = 'setup_pending';
};

export const setupSucceeds = () => {
  if (phase !== 'setup_pending' || setupOutcome !== 'pending' || !processAlive) return;
  setupOutcome = 'ok';
  phase = 'ready';
};

export const setupFails = () => {
  if (phase !== 'setup_pending' || setupOutcome !== 'pending' || !processAlive) return;
  setupOutcome = 'error';
  phase = 'failed';
  childStops = 1;
  handleReturned = false;
};

export const setupTimesOut = () => {
  if (phase !== 'setup_pending' || setupOutcome !== 'pending' || !processAlive) return;
  setupOutcome = 'timeout';
  phase = 'failed';
  childStops = 1;
  handleReturned = false;
};

export const processExitsDuringSetup = () => {
  if (phase !== 'setup_pending' || setupOutcome !== 'pending' || !processAlive) return;
  processAlive = false;
  setupOutcome = 'exit';
  phase = 'failed';
  childStops = 1;
  handleReturned = false;
};

export const processExitsAfterOpen = () => {
  if (phase !== 'ready' || !processAlive) return;
  processAlive = false;
};

export const returnHandle = () => {
  if (phase !== 'ready') return;
  handleReturned = true;
};

export const sendWhileAlive = () => {
  if (phase !== 'ready' || !processAlive || lastSend !== 'none') return;
  lastSend = 'started';
};

export const sendAfterExit = () => {
  if (phase !== 'ready' || processAlive || lastSend !== 'none') return;
  lastSend = 'process_ended';
};

export const beginControl = () => {
  if (phase !== 'ready' || !processAlive || controlPhase !== 'idle') return;
  controlPhase = 'pending';
  lastControl = 'none';
  controlResolvedAlive = false;
};

export const beginControlAfterExit = () => {
  if (phase !== 'ready' || processAlive || controlPhase !== 'idle') return;
  controlPhase = 'failed';
  lastControl = 'exit_error';
  controlResolvedAlive = false;
};

export const controlSucceeds = () => {
  if (controlPhase !== 'pending' || !processAlive) return;
  controlPhase = 'ok';
  lastControl = 'ok';
  controlResolvedAlive = true;
};

export const controlWorkError = () => {
  if (controlPhase !== 'pending' || !processAlive) return;
  controlPhase = 'failed';
  lastControl = 'work_error';
  controlResolvedAlive = true;
};

export const controlExits = () => {
  if (controlPhase !== 'pending') return;
  processAlive = false;
  controlPhase = 'failed';
  lastControl = 'exit_error';
  controlResolvedAlive = false;
};

export const controlTimesOut = () => {
  if (controlPhase !== 'pending' || !processAlive) return;
  controlPhase = 'failed';
  lastControl = 'timeout_error';
  controlResolvedAlive = true;
};

export const closeSession = () => {
  if (phase !== 'ready' && phase !== 'failed') return;
  if (childStops === 0) childStops = 1;
};

export const readyRequiresSetupSuccess = () => phase !== 'ready' || setupOutcome === 'ok';

export const failedSessionWasCleaned = () =>
  phase !== 'failed' || (childStops >= 1 && !handleReturned && setupOutcome !== 'pending');

export const handleOnlyAfterSetup = () => !handleReturned || phase === 'ready';

export const sendAfterExitIsProcessEnded = () =>
  lastSend !== 'process_ended' || (phase === 'ready' && !processAlive);

export const sendStartedOnlyAfterSetup = () => lastSend !== 'started' || phase === 'ready';

export const controlSuccessRequiresAlive = () => lastControl !== 'ok' || controlResolvedAlive;
export const controlExitErrorRequiresDead = () => lastControl !== 'exit_error' || !processAlive;

export const childStopsAtMostOnce = () => childStops <= 1;

export const setupOutcomeSettlesOnce = TLA.always(
  (before: { setupOutcome: SetupOutcome }) =>
    before.setupOutcome === 'pending' || setupOutcome === before.setupOutcome,
);

export const deadProcessNeverRevives = TLA.always(
  (before: { phase: Phase; processAlive: boolean }) =>
    before.processAlive || phase === 'spawned' || !processAlive,
);

export const failedNeverReopens = TLA.always(
  (before: { phase: Phase }) => before.phase !== 'failed' || phase === 'failed',
);

export const childStopCountNeverDecreases = TLA.always(
  (before: { childStops: 0 | 1 }) => childStops >= before.childStops,
);

export const terminalControlSettlesOnce = TLA.always(
  (before: { controlPhase: ControlPhase; lastControl: ControlOutcome }) => {
    if (before.controlPhase === 'idle' || before.controlPhase === 'pending') return true;
    return controlPhase === before.controlPhase && lastControl === before.lastControl;
  },
);

export const phaseStepRules = TLA.always((before: { phase: Phase; processAlive: boolean }) => {
  if (before.phase === 'spawned') return phase === 'spawned' || phase === 'setup_pending';
  if (before.phase === 'setup_pending')
    return phase === 'setup_pending' || phase === 'ready' || phase === 'failed';
  if (before.phase === 'ready') return phase === 'ready' && (before.processAlive || !processAlive);
  return phase === 'failed';
});
