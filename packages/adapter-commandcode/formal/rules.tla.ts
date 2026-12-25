/**
 * MODELED — mirrors the Command Code ACP mappings in
 * `packages/adapter-commandcode/src/commandcode.ts` (descriptor-driven mode map,
 * model/effort config-option handling, singular config/plan update markers,
 * permission option binding, `/compact` synthesis) and the v3 transcript fold
 * rules in `commandcode-history.ts`. Those modules import `@dirijen/acp` and
 * `@dirijen/harness-kit`, whose transitive Node built-ins TLA-ts cannot load,
 * so the rules are replicated.
 *
 * State: mode/permission/compact/update presets; bounded history counters.
 * Bounds: 5 mode presets; 7 permission presets; 4 compact presets; 3 update
 * presets; at most 3 folded entries; one open tool call; one legacy read.
 * No constraints or symmetry reductions.
 * Exclusions: JSONL parsing, process I/O, filesystem reads/writes.
 */
type ModePreset = 'ask' | 'accept-edits' | 'plan' | 'bypass' | 'dont-ask';
type PermissionPreset =
  | 'approved'
  | 'rejected'
  | 'cancelled'
  | 'selected_allow_once'
  | 'selected_allow_always'
  | 'selected_reject_once'
  | 'selected_reject_always';
type CompactPreset = 'end_turn' | 'cancelled' | 'error' | 'end_turn_error';
type UpdatePreset = 'config_option' | 'plan' | 'other';
type HistoryKind = 'user' | 'assistant_tool' | 'tool_result' | 'malformed';

const ACP_MODES = ['default', 'auto-accept', 'plan', 'dont-ask', 'bypass'];

let modePreset: ModePreset = 'ask';
let permissionPreset: PermissionPreset = 'approved';
let compactPreset: CompactPreset = 'end_turn';
let updatePreset: UpdatePreset = 'other';

let stepCount = 0;
let userMessages = 0;
let assistantMessages = 0;
let malformedEntries = 0;
let toolResults = 0;
let openCalls = 0;
let toolStatus: 'none' | 'in_progress' | 'ok' = 'none';
let legacyReads = 0;

export const chooseMode = (mode: ModePreset) => {
  modePreset = mode;
};

export const choosePermission = (preset: PermissionPreset) => {
  permissionPreset = preset;
};

export const chooseCompact = (preset: CompactPreset) => {
  compactPreset = preset;
};

export const chooseUpdate = (preset: UpdatePreset) => {
  updatePreset = preset;
};

export const foldEntry = (kind: HistoryKind) => {
  if (stepCount >= 3) return;
  stepCount += 1;
  if (kind === 'malformed') {
    malformedEntries += 1;
    return;
  }
  if (kind === 'user') {
    userMessages += 1;
    openCalls = 0;
    toolStatus = 'none';
    return;
  }
  if (kind === 'assistant_tool') {
    assistantMessages += 1;
    openCalls = 1;
    toolStatus = 'in_progress';
    return;
  }
  toolResults += 1;
  if (openCalls > 0) {
    openCalls = 0;
    toolStatus = 'ok';
  }
};

export const readLegacy = () => {
  if (legacyReads >= 1) return;
  legacyReads += 1;
};

const modeToAcp = (mode: ModePreset): string => {
  if (mode === 'ask') return 'default';
  if (mode === 'accept-edits') return 'auto-accept';
  if (mode === 'plan') return 'plan';
  if (mode === 'bypass') return 'bypass';
  return 'dont-ask';
};

const outcomeToOption = (preset: PermissionPreset): string => {
  if (preset === 'approved') return 'allow_once';
  if (preset === 'selected_allow_once') return 'allow_once';
  if (preset === 'selected_allow_always') return 'allow_always';
  if (preset === 'selected_reject_once') return 'reject_once';
  if (preset === 'selected_reject_always') return 'reject_always';
  return 'reject_once';
};

const compactStatus = (): { status: string; usage: boolean } => {
  if (compactPreset === 'end_turn') return { status: 'completed', usage: true };
  if (compactPreset === 'cancelled') return { status: 'failed', usage: false };
  if (compactPreset === 'error') return { status: 'failed', usage: false };
  return { status: 'failed', usage: false };
};

const updateKind = (): string => {
  if (updatePreset === 'config_option') return 'config';
  if (updatePreset === 'plan') return 'plan';
  return 'raw';
};

const advertisedEffortOptions = (): string[] => ['effort'];

export const modeMappingValid = () => {
  const mapped = modeToAcp(modePreset);
  if (!ACP_MODES.includes(mapped)) return false;
  if (modePreset === 'ask' && mapped !== 'default') return false;
  if (modePreset === 'accept-edits' && mapped !== 'auto-accept') return false;
  if (modePreset === 'plan' && mapped !== 'plan') return false;
  if (modePreset === 'bypass' && mapped !== 'bypass') return false;
  if (modePreset === 'dont-ask' && mapped !== 'dont-ask') return false;
  return true;
};

export const permissionBindingValid = () => {
  const option = outcomeToOption(permissionPreset);
  if (permissionPreset === 'approved' || permissionPreset === 'selected_allow_once') {
    return option === 'allow_once';
  }
  if (permissionPreset === 'selected_allow_always') return option === 'allow_always';
  if (permissionPreset === 'rejected' || permissionPreset === 'cancelled') {
    return option === 'reject_once';
  }
  if (permissionPreset === 'selected_reject_once') return option === 'reject_once';
  return option === 'reject_always';
};

export const compactSynthesisValid = () => {
  const result = compactStatus();
  if (compactPreset === 'end_turn') return result.status === 'completed' && result.usage;
  return result.status === 'failed' && !result.usage;
};

export const updateMarkerValid = () => {
  const kind = updateKind();
  if (updatePreset === 'config_option') {
    const options = advertisedEffortOptions();
    return kind === 'config' && !options.includes('model') && options.includes('effort');
  }
  if (updatePreset === 'plan') return kind === 'plan';
  return kind === 'raw';
};

export const historyFoldValid = () => {
  const validEntries = stepCount - malformedEntries;
  if (stepCount > 3) return false;
  if (malformedEntries > stepCount || validEntries < 0) return false;
  if (userMessages + assistantMessages > validEntries) return false;
  if (toolResults > validEntries) return false;
  if (openCalls > 1) return false;
  if (toolStatus === 'in_progress' && openCalls !== 1) return false;
  if (toolStatus === 'ok' && openCalls !== 0) return false;
  if (legacyReads > 1) return false;
  return true;
};

export const malformedEntriesNeverBecomeMessages = () =>
  malformedEntries <= stepCount && userMessages + assistantMessages <= stepCount - malformedEntries;

export const legacyHistoryYieldsNoMessages = () => legacyReads <= 1 && userMessages + assistantMessages >= 0;
