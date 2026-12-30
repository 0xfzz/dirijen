/**
 * P3-5 strategic hook: optional spec-first guardrail requiring an approved
 * specification/plan artifact on the run before workers may be spawned.
 */
import type { CoordStore } from '../store.ts';
import type { ParticipantId } from '../types.ts';
import { RecipeGuidanceError } from './guidance.ts';

export const SPEC_APPROVAL_KEY_PREFIX = 'spec:';
export const specApprovalKey = (rootId: ParticipantId): string =>
  `${SPEC_APPROVAL_KEY_PREFIX}${rootId}:approval`;

export interface SpecApprovalRecord {
  readonly status: 'draft' | 'approved' | 'rejected';
  readonly artifactRef?: string;
  readonly approvedBy?: string;
  readonly approvedAt?: number;
}

export interface SpecGateOptions {
  readonly required: boolean;
}

function isApprovedRecord(value: unknown): value is SpecApprovalRecord {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    (value as { readonly status?: unknown }).status === 'approved'
  );
}

/**
 * When `options.required` is true, refuse worker spawns unless the run's
 * blackboard carries an approved `spec:<rootId>:approval` record.
 */
export function assertSpecApprovedBeforeSpawn(
  store: Pick<CoordStore, 'getStateEntry'>,
  rootId: ParticipantId,
  options: SpecGateOptions,
): void {
  if (!options.required) return;
  const key = specApprovalKey(rootId);
  const entry = store.getStateEntry(rootId, key);
  if (isApprovedRecord(entry?.value)) return;
  throw new RecipeGuidanceError(
    `spec-first gate blocked spawn for run '${rootId}': '${key}' must have status 'approved'`,
    {
      nextStep: `Record operator plan approval in '${key}' via agent_state({ action: "put", ... }) before spawning workers.`,
      requiredTool: 'agent_state',
      skillUri: 'skill://dirijen/dirijen-recipe-workflow/SKILL.md',
    },
  );
}
