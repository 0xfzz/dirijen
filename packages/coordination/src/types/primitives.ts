/**
 * Coordination primitive vocabulary: branded ids, error codes, cost tiers,
 * participant/message/scope enums, caps, and lease claims.
 *
 * This module is re-exported from `../types.ts` so the public surface is
 * unchanged. It carries no transport, storage, or recipe logic.
 */

declare const participantIdBrand: unique symbol;
declare const messageIdBrand: unique symbol;
declare const leaseIdBrand: unique symbol;
declare const workspaceIdBrand: unique symbol;
declare const addressBrand: unique symbol;

export type ParticipantId = string & { readonly [participantIdBrand]: 'ParticipantId' };
export type MessageId = string & { readonly [messageIdBrand]: 'MessageId' };
export type LeaseId = string & { readonly [leaseIdBrand]: 'LeaseId' };
export type WorkspaceId = string & { readonly [workspaceIdBrand]: 'WorkspaceId' };
export type Address = string & { readonly [addressBrand]: 'Address' };

export const COORD_ERROR_CODES = [
  'INVALID_STATE',
  'UNAUTHORISED',
  'LEASE_REVOKED',
  'MAX_DEPTH_EXCEEDED',
  'CAP_EXCEEDED',
  'BUDGET_EXCEEDED',
  'COST_TIER_EXCEEDED',
  'MODEL_REQUIRED',
  'MODEL_NOT_FOUND',
  'MODEL_NOT_CATALOGED',
  'CATALOG_NO_MATCH',
  'PARTICIPANT_NOT_FOUND',
  'MESSAGE_NOT_FOUND',
  'WORKTREE_UNAVAILABLE',
  'WORKTREE_CONFLICT',
  'COMMIT_REJECTED',
  'TARGET_IN_OTHER_RUN',
  'ACTIVE_RECIPE_RUN',
  'VERSION_CONFLICT',
] as const;
export type CoordErrorCode = (typeof COORD_ERROR_CODES)[number];

/** Typed coordination failure; the CLI maps codes to deterministic exit codes. */
export class CoordError extends Error {
  readonly code: CoordErrorCode;
  /** What the caller should do about this cause, when the default for the code would mislead. */
  readonly nextStep?: string;

  constructor(code: CoordErrorCode, message: string, hint?: string, nextStep?: string) {
    super(hint === undefined || hint === '' ? message : `${message} ${hint}`);
    this.name = 'CoordError';
    this.code = code;
    if (nextStep !== undefined) this.nextStep = nextStep;
  }
}

export const COST_TIERS = ['free', 'economy', 'standard', 'frontier'] as const;
export type CostTier = (typeof COST_TIERS)[number];

export const COST_TIER_RANK: Readonly<Record<CostTier, number>> = {
  free: 0,
  economy: 1,
  standard: 2,
  frontier: 3,
};

export const PARTICIPANT_STATES = [
  'queued',
  'running',
  'waiting',
  'blocked',
  'completed',
  'failed',
  'cancelled',
] as const;
export type ParticipantState = (typeof PARTICIPANT_STATES)[number];

export const MESSAGE_KINDS = [
  'instruction',
  'question',
  'answer',
  'progress',
  'report',
  'escalation',
  'notice',
] as const;
export type MessageKind = (typeof MESSAGE_KINDS)[number];

export const MESSAGE_STATUSES = ['pending', 'delivered', 'answered', 'expired'] as const;
export type MessageStatus = (typeof MESSAGE_STATUSES)[number];

export const COORD_SCOPES = [
  'spawn',
  'message',
  'inbox',
  'report',
  'cancel-self',
  'cancel-child',
  'workspace-diff',
  'workspace-integrate',
  'journal-read',
  'state-read',
  'state-write',
  'catalog-write',
] as const;
export type CoordScope = (typeof COORD_SCOPES)[number];
export const ALL_COORD_SCOPES: readonly CoordScope[] = COORD_SCOPES;
/** Coordinators consume the human-authored catalog; they never author it. */
export const COORDINATOR_DEFAULT_SCOPES: readonly CoordScope[] = ALL_COORD_SCOPES.filter(
  (scope) => scope !== 'catalog-write',
);
/** Only catalog-author leases (host daemon / human CLI) may write or auto-select models. */
export function isCatalogAuthor(scopes: readonly CoordScope[]): boolean {
  return scopes.includes('catalog-write');
}

export const PARTICIPANT_DEFAULT_SCOPES: readonly CoordScope[] = [
  'message',
  'inbox',
  'report',
  'cancel-self',
  'journal-read',
  'state-read',
  'state-write',
];

export interface CoordCaps {
  readonly maxDepth: number;
  readonly maxConcurrent: number;
  readonly maxParticipants: number;
  readonly maxTurnsPerParticipant: number;
  readonly maxMessagesPerRoot: number;
  readonly turnTimeoutMs: number;
  readonly maxCostTier: CostTier;
  readonly allowUncatalogedModels: boolean;
  readonly maxTotalTurns?: number;
  readonly maxRunDurationMs?: number;
}

export const DEFAULT_COORD_CAPS: CoordCaps = {
  maxDepth: 2,
  maxConcurrent: 4,
  maxParticipants: 24,
  maxTurnsPerParticipant: 12,
  maxMessagesPerRoot: 200,
  turnTimeoutMs: 600_000,
  maxCostTier: 'frontier',
  allowUncatalogedModels: false,
};

export const PARTICIPANT_DEFAULT_CAPS: CoordCaps = {
  ...DEFAULT_COORD_CAPS,
  maxCostTier: 'standard',
  allowUncatalogedModels: false,
};

export const CAP_CEILINGS: Omit<CoordCaps, 'maxCostTier' | 'allowUncatalogedModels'> = {
  maxDepth: 4,
  maxConcurrent: 16,
  maxParticipants: 100,
  maxTurnsPerParticipant: 64,
  maxMessagesPerRoot: 2_000,
  turnTimeoutMs: 3_600_000,
};

export interface LeaseClaims {
  readonly leaseId: LeaseId;
  readonly subjectId: ParticipantId;
  readonly kind: 'coordinator' | 'participant';
  readonly rootId: ParticipantId;
  readonly parentId: ParticipantId | null;
  readonly depth: number;
  readonly scopes: readonly CoordScope[];
  readonly caps: CoordCaps;
  readonly expiresAt?: number;
}
