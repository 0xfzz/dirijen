/**
 * MODELED — mirrors the one-shot lifecycle in `packages/cli/src/run-once.ts`
 * (`runOnce`): create the runtime, read and apply the optional policy file
 * BEFORE creating a session, then prompt/collect/close in a `try/finally`.
 * Direct import is blocked because `@dirijen/platform` (its filesystem context) and
 * `@dirijen/runtime` transitively import `node:readline`, which TLA-ts cannot
 * load, so the lifecycle and close-on-throw rules are abstracted here.
 *
 * State: `runtime` (`absent|open|closed`), `withPolicyFile`, `policyPhase`,
 * `session`, `eventsCollected`, `failureStep`, `finished`, `outcome`.
 * Bounds: one runtime, one policy file read with ok/empty/invalid outcomes,
 * one session lifecycle with success or a throw at each modeled step.
 * No constraints or symmetry reductions.
 * Exclusions: `readJsonFile`/`readPolicyRules` JSON shape parsing details (the
 * empty-or-invalid outcome is an input), `createDirijen` construction failures
 * (nothing to close), runtime/adapter behavior, `assistantText` aggregation,
 * result construction fields (`nativeId`, `stopReason` fallback), `AbortSignal`
 * forwarding, `onNoAnswer` defaulting.
 */
import { TLA } from 'tla-ts';

type Runtime = 'absent' | 'open' | 'closed';
type PolicyPhase = 'none' | 'pending' | 'applied' | 'skipped' | 'failed';
type SessionPhase = 'none' | 'created' | 'prompted' | 'collected';
type FailureStep = 'none' | 'policy' | 'create' | 'prompt' | 'collect' | 'events';
type Outcome = 'none' | 'ok' | 'error';
type PolicyRead = 'ok' | 'empty' | 'invalid';

let runtime: Runtime = 'absent';
let withPolicyFile = false;
let policyPhase: PolicyPhase = 'none';
let session: SessionPhase = 'none';
let eventsCollected = false;
let failureStep: FailureStep = 'none';
let finished = false;
let outcome: Outcome = 'none';

export const createRuntime = (policyFile: boolean) => {
  if (runtime !== 'absent') return;
  runtime = 'open';
  withPolicyFile = policyFile;
  policyPhase = policyFile ? 'pending' : 'skipped';
};

export const readPolicy = (result: PolicyRead) => {
  if (runtime !== 'open' || !withPolicyFile || policyPhase !== 'pending' || failureStep !== 'none') {
    return;
  }
  if (result === 'ok') {
    policyPhase = 'applied';
    return;
  }
  policyPhase = 'failed';
  failureStep = 'policy';
};

export const createSession = () => {
  if (runtime !== 'open' || failureStep !== 'none' || session !== 'none') return;
  if (policyPhase !== 'applied' && policyPhase !== 'skipped') return;
  session = 'created';
};

export const createSessionThrows = () => {
  if (runtime !== 'open' || failureStep !== 'none' || session !== 'none') return;
  if (policyPhase !== 'applied' && policyPhase !== 'skipped') return;
  failureStep = 'create';
};

export const promptSession = () => {
  if (runtime !== 'open' || failureStep !== 'none' || session !== 'created') return;
  session = 'prompted';
};

export const promptThrows = () => {
  if (runtime !== 'open' || failureStep !== 'none' || session !== 'created') return;
  failureStep = 'prompt';
};

export const collectMessages = () => {
  if (runtime !== 'open' || failureStep !== 'none' || session !== 'prompted') return;
  session = 'collected';
};

export const collectThrows = () => {
  if (runtime !== 'open' || failureStep !== 'none' || session !== 'prompted') return;
  failureStep = 'collect';
};

export const collectEvents = () => {
  if (runtime !== 'open' || failureStep !== 'none' || session !== 'collected' || eventsCollected) {
    return;
  }
  eventsCollected = true;
};

export const eventsThrow = () => {
  if (runtime !== 'open' || failureStep !== 'none' || session !== 'collected' || eventsCollected) {
    return;
  }
  failureStep = 'events';
};

/** The `finally` block: always closes the runtime once the body returned or threw. */
export const closeRuntime = () => {
  if (runtime !== 'open') return;
  if (failureStep === 'none' && !(session === 'collected' && eventsCollected)) return;
  runtime = 'closed';
};

export const deliverSuccess = () => {
  if (
    runtime !== 'closed' ||
    failureStep !== 'none' ||
    session !== 'collected' ||
    !eventsCollected ||
    finished
  ) {
    return;
  }
  finished = true;
  outcome = 'ok';
};

export const deliverError = () => {
  if (runtime !== 'closed' || failureStep === 'none' || finished) return;
  finished = true;
  outcome = 'error';
};

export const policyBeforeSession = () =>
  session === 'none' || policyPhase === 'applied' || (policyPhase === 'skipped' && !withPolicyFile);

export const policyFailureBlocksSession = () =>
  failureStep !== 'policy' || (policyPhase === 'failed' && session === 'none' && !eventsCollected);

export const policyPhaseMatchesPolicyFile = () => {
  if (policyPhase === 'pending' || policyPhase === 'applied') return withPolicyFile && runtime !== 'absent';
  if (policyPhase === 'failed') return withPolicyFile;
  if (policyPhase === 'skipped') return !withPolicyFile && runtime !== 'absent';
  return runtime === 'absent';
};

export const failureHaltsAtItsStep = () => {
  if (failureStep === 'policy') return policyPhase === 'failed' && session === 'none' && !eventsCollected;
  if (failureStep === 'create') return session === 'none' && !eventsCollected;
  if (failureStep === 'prompt') return session === 'created' && !eventsCollected;
  if (failureStep === 'collect') return session === 'prompted' && !eventsCollected;
  if (failureStep === 'events') return session === 'collected' && !eventsCollected;
  return true;
};

export const finishedRequiresClosedRuntime = () => !finished || runtime === 'closed';

export const outcomeRequiresFinished = () => outcome === 'none' || finished;

export const successRequiresAllSteps = () =>
  outcome !== 'ok' ||
  (runtime === 'closed' &&
    failureStep === 'none' &&
    session === 'collected' &&
    eventsCollected &&
    (policyPhase === 'applied' || policyPhase === 'skipped'));

export const errorRequiresFailureAndClose = () =>
  outcome !== 'error' || (finished && runtime === 'closed' && failureStep !== 'none');

export const failureNeverDeliversSuccess = () => failureStep === 'none' || outcome !== 'ok';

export const closedWithoutFailureRequiresCompletedBody = () =>
  runtime !== 'closed' || failureStep !== 'none' || (session === 'collected' && eventsCollected);

export const policyPhaseOnlyAdvances = TLA.always((before: { policyPhase: PolicyPhase }) => {
  if (
    before.policyPhase === 'applied' ||
    before.policyPhase === 'failed' ||
    before.policyPhase === 'skipped'
  ) {
    return policyPhase === before.policyPhase;
  }
  if (before.policyPhase === 'pending') {
    return policyPhase === 'pending' || policyPhase === 'applied' || policyPhase === 'failed';
  }
  return true;
});

export const sessionProgressNeverRegresses = TLA.always((before: { session: SessionPhase }) => {
  if (before.session === 'created') {
    return session === 'created' || session === 'prompted' || session === 'collected';
  }
  if (before.session === 'prompted') return session === 'prompted' || session === 'collected';
  if (before.session === 'collected') return session === 'collected';
  return true;
});

export const collectedEventsNeverClear = TLA.always(
  (before: { eventsCollected: boolean }) => !before.eventsCollected || eventsCollected,
);

export const runtimeNeverReopens = TLA.always(
  (before: { runtime: Runtime }) => before.runtime !== 'closed' || runtime === 'closed',
);

export const failureStepNeverChanges = TLA.always(
  (before: { failureStep: FailureStep }) =>
    before.failureStep === 'none' || failureStep === before.failureStep,
);

export const finishedNeverClears = TLA.always(
  (before: { finished: boolean }) => !before.finished || finished,
);

export const failureFreezesBody = TLA.always(
  (before: { failureStep: FailureStep; session: SessionPhase; eventsCollected: boolean }) =>
    before.failureStep === 'none' ||
    (session === before.session && eventsCollected === before.eventsCollected),
);
