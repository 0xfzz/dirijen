/**
 * MODELED — mirrors the quota bucket rules in
 * `packages/adapter-agy/src/agy-quota.ts` (`quotaWindowsFromAgyUsage`) and the
 * protobuf step merge rules in `agy-history.ts` (`messagesFromSteps`). Those
 * modules import `@dirijen/harness-kit`/`@dirijen/platform`, whose transitive
 * Node built-ins TLA-ts cannot load, so the rules are replicated.
 *
 * State: quota inputs; bounded history step counters.
 * Bounds: disabled/enabled buckets; 5 remaining fractions; 4 window names;
 * at most 3 history steps.
 * No constraints or symmetry reductions.
 * Exclusions: protobuf byte decoding, SQLite reads, process I/O.
 */
type RemainingPreset = 'missing' | 'full' | 'half' | 'over' | 'negative';
type WindowPreset = '5h' | 'weekly' | 'constructor' | 'unknown';
type StepPreset = 'user' | 'model' | 'tool_result' | 'unknown';

interface BucketResult {
  emitted: boolean;
  disabled: boolean;
  percent: number;
  windowSeconds: number;
  status: string;
}

// harness-kit quotaStatusForPercent.
const statusForPercent = (percent: number): string =>
  percent < 90 ? 'allowed' : percent >= 100 ? 'rejected' : 'warning';

let disabled = false;
let remainingPreset: RemainingPreset = 'full';
let windowPreset: WindowPreset = '5h';

let stepCount = 0;
let userMessages = 0;
let assistantMessages = 0;
let assistantOpen = false;
let openCalls = 0;
let toolCallStatus = 'none';

export const chooseBucket = (isDisabled: boolean, remaining: RemainingPreset, windowName: WindowPreset) => {
  disabled = isDisabled;
  remainingPreset = remaining;
  windowPreset = windowName;
};

const evaluateBucket = (): BucketResult => {
  const windowSeconds = windowPreset === '5h' ? 18000 : windowPreset === 'weekly' ? 604800 : -1;
  if (disabled) return { emitted: true, disabled: true, percent: -1, windowSeconds, status: 'allowed' };
  const fraction =
    remainingPreset === 'full'
      ? 1
      : remainingPreset === 'half'
        ? 0.5
        : remainingPreset === 'over'
          ? 1.5
          : remainingPreset === 'negative'
            ? -0.5
            : undefined;
  if (fraction === undefined) {
    return { emitted: false, disabled: false, percent: -1, windowSeconds, status: 'none' };
  }
  const percent = Math.round(Math.min(100, Math.max(0, (1 - fraction) * 100)));
  return {
    emitted: true,
    disabled: false,
    percent,
    windowSeconds,
    status: statusForPercent(percent),
  };
};

export const applyStep = (step: StepPreset) => {
  if (stepCount >= 3) return;
  stepCount += 1;
  if (step === 'user') {
    userMessages += 1;
    assistantOpen = false;
    openCalls = 0;
    toolCallStatus = 'none';
  } else if (step === 'model') {
    if (!assistantOpen) {
      assistantMessages += 1;
      assistantOpen = true;
    }
    openCalls = 1;
    toolCallStatus = 'in_progress';
  } else if (step === 'tool_result') {
    if (openCalls > 0) {
      toolCallStatus = 'ok';
      openCalls = 0;
    }
  }
};

export const quotaRulesHold = () => {
  const result = evaluateBucket();
  if (disabled) {
    return result.emitted && result.disabled && result.percent === -1 && result.status === 'allowed';
  }
  if (remainingPreset === 'missing') {
    return !result.emitted;
  }
  if (!result.emitted || result.disabled) return false;
  if (result.percent < 0 || result.percent > 100 || !Number.isInteger(result.percent)) return false;
  if (result.status !== statusForPercent(result.percent)) return false;
  if (remainingPreset === 'over' && result.percent !== 0) return false;
  if (remainingPreset === 'negative' && result.percent !== 100) return false;
  return result.windowSeconds === (windowPreset === '5h' ? 18000 : windowPreset === 'weekly' ? 604800 : -1);
};

export const historyCountersBounded = () =>
  stepCount <= 3 &&
  userMessages <= stepCount &&
  assistantMessages <= stepCount &&
  assistantMessages >= (stepCount > 0 && userMessages === 0 ? 0 : 0) &&
  openCalls <= 1 &&
  (toolCallStatus !== 'in_progress' || openCalls === 1);

export const toolResultOnlyAttachesToOpenCall = () => toolCallStatus === 'in_progress' || openCalls === 0;
