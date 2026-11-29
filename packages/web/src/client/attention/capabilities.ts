/**
 * Capability gating for attention UI (PLAN §7 FR-5, ch. 9 §9.2.2).
 *
 * The rule the whole card set obeys: **never offer a control the harness cannot
 * deliver.** An adapter declares, as data, whether a real ask/answer channel
 * exists (`structured`), which kinds it emits, which outcomes it accepts, and who
 * remembers an "always allow" (`persistence`). A card is drawn from that data —
 * not from a guess about which harness is behind the session.
 *
 * `AttentionCapabilities` is derived from `AdapterSummary['attention']` rather
 * than re-declared: `src/shared/api.ts` is types-only and does not re-export the
 * name, and a second copy of a core shape is a second thing to keep in step.
 */
import type { AdapterSummary } from '../../shared/api.ts';
import type { AttentionKind, AttentionOutcomeType } from './contract.ts';

export type AttentionCapabilities = AdapterSummary['attention'];

export type Persistence = AttentionCapabilities['persistence'];

/** The scope wording an "always allow" control must use, one per persistence. */
export const PERSISTENCE_LABEL: Record<Persistence, string> = {
  none: 'this harness cannot remember',
  session: 'this session',
  project: 'this project',
  global: 'every session',
};

/** The verb for an `allow_always` control, keyed by who remembers it. */
export function alwaysAllowLabel(persistence: Persistence): string {
  switch (persistence) {
    case 'session':
      return 'Allow for this session';
    case 'project':
      return 'Allow for this project';
    case 'global':
      return 'Always allow';
    case 'none':
      // There is nothing to label: `none` must not offer the control at all.
      return 'Always allow';
  }
}

/** A plain-English sentence explaining where an "always allow" lands. */
export function persistenceExplanation(persistence: Persistence): string {
  switch (persistence) {
    case 'session':
      return 'If you allow this for the session, the harness forgets it when the session ends.';
    case 'project':
      return 'If you always allow this, the harness saves the rule for this project.';
    case 'global':
      return 'If you always allow this, the harness saves the rule for every session.';
    case 'none':
      return 'This harness cannot save an "always allow" decision, so only one-off answers are offered.';
  }
}

/**
 * Resolved gating facts for one request.
 *
 * `known: false` means no adapter capability could be resolved (e.g. the adapter
 * list has not loaded yet). The honest default is the permissive one for the
 * *answer* controls: core only emits a request it can deliver (§9.3), so a
 * missing capability is a UI gap, not evidence that answering is impossible.
 */
export interface AttentionGates {
  /** Does an adapter capability exist at all? */
  known: boolean;
  /** Is there a real ask/answer channel? When false, answers are not offered. */
  structured: boolean;
  kinds: readonly AttentionKind[];
  outcomes: readonly AttentionOutcomeType[];
  persistence: Persistence;
  /** May an "always allow" control be offered? `none` means no. */
  canRemember: boolean;
  /** Does this adapter emit this kind at all? */
  supportsKind: (kind: AttentionKind) => boolean;
  /** Does this adapter accept this outcome at all? */
  supportsOutcome: (type: AttentionOutcomeType) => boolean;
}

const PERMISSIVE_OUTCOMES: readonly AttentionOutcomeType[] = [
  'selected',
  'answers',
  'submitted',
  'approved',
  'rejected',
  'cancelled',
  'deferred',
];

export function gatesFor(capabilities: AttentionCapabilities | undefined): AttentionGates {
  const known = capabilities !== undefined;
  const kinds = capabilities?.kinds ?? [];
  const outcomes = capabilities?.outcomes ?? PERMISSIVE_OUTCOMES;
  const persistence = capabilities?.persistence ?? 'none';

  return {
    known,
    structured: capabilities?.structured ?? true,
    kinds,
    outcomes,
    persistence,
    canRemember: persistence !== 'none',
    supportsKind: (kind) => !known || kinds.length === 0 || kinds.includes(kind),
    supportsOutcome: (type) => !known || outcomes.length === 0 || outcomes.includes(type),
  };
}

/** Whether a control for `type` may be drawn — the one question every card asks. */
export function canOffer(gates: AttentionGates, type: AttentionOutcomeType): boolean {
  if (!gates.structured) return false;
  return gates.supportsOutcome(type);
}
