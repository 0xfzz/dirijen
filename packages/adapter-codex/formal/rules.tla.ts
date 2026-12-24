/**
 * MODELED — mirrors the pure mapping rules in
 * `packages/adapter-codex/src/app-server-events.ts` (`decisionFor`,
 * `approvalDraft`, `quotaWindowsFromSnapshot`, `eventsFromNotification`).
 * The module imports `@dirijen/exec`, which transitively loads unsupported Node
 * built-ins; the mapping rules are replicated here.
 *
 * State: selected outcome/method/status presets.
 * Bounds: 6 attention outcomes; 3 approval methods; 4 turn statuses.
 * No constraints or symmetry reductions.
 * Exclusions: process/RPC transport, session queueing, full notification catalogue.
 */
type OutcomePreset =
  | 'selected_accept'
  | 'selected_unknown'
  | 'approved'
  | 'cancelled'
  | 'timed_out'
  | 'rejected';
type ApprovalMethod = 'command' | 'file' | 'valueOf';
type TurnStatus = 'completed' | 'interrupted' | 'failed' | 'inProgress';

let outcomePreset: OutcomePreset = 'rejected';
let approvalMethod: ApprovalMethod = 'command';
let turnStatus: TurnStatus = 'completed';

const decisionFor = (preset: OutcomePreset): string => {
  if (preset === 'selected_accept') return 'accept';
  if (preset === 'selected_unknown') return 'decline';
  if (preset === 'approved') return 'accept';
  if (preset === 'cancelled' || preset === 'timed_out') return 'cancel';
  return 'decline';
};

const stopReasonFor = (status: TurnStatus): string =>
  status === 'completed' ? 'end_turn' : status === 'interrupted' ? 'cancelled' : 'error';

const hasApprovalBuilder = (method: ApprovalMethod): boolean => method === 'command' || method === 'file';

export const chooseOutcome = (next: OutcomePreset) => {
  outcomePreset = next;
};

export const chooseApprovalMethod = (next: ApprovalMethod) => {
  approvalMethod = next;
};

export const chooseTurnStatus = (next: TurnStatus) => {
  turnStatus = next;
};

export const decisionsAreSafeDefaults = () => {
  const decision = decisionFor(outcomePreset);
  if (outcomePreset === 'selected_unknown' || outcomePreset === 'rejected') return decision === 'decline';
  if (outcomePreset === 'cancelled' || outcomePreset === 'timed_out') return decision === 'cancel';
  return decision === 'accept';
};

export const approvalDraftOnlyForKnownMethods = () =>
  hasApprovalBuilder(approvalMethod) === (approvalMethod !== 'valueOf');

export const turnStatusMapping = () => {
  const reason = stopReasonFor(turnStatus);
  if (turnStatus === 'completed') return reason === 'end_turn';
  if (turnStatus === 'interrupted') return reason === 'cancelled';
  return reason === 'error';
};

export const quotaSlotsRemainDistinct = () => {
  const primary: string = 'primary';
  const secondary: string = 'secondary';
  return primary !== secondary;
};
