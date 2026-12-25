/**
 * Lease issuance and authority port contracts.
 *
 * Re-exported from `../types.ts` so the public surface is unchanged.
 */
import type { CoordCaps, CoordScope, LeaseClaims, ParticipantId } from './primitives.ts';

export interface IssueLeaseInput {
  readonly subjectId: ParticipantId;
  readonly kind: 'coordinator' | 'participant';
  readonly rootId?: ParticipantId;
  readonly parentId?: ParticipantId | null;
  readonly depth?: number;
  readonly scopes?: readonly CoordScope[];
  readonly caps?: Partial<CoordCaps>;
  readonly expiresAt?: number;
}

export interface AuthorityAction {
  readonly scope: CoordScope;
  readonly target?: {
    readonly participantId?: ParticipantId;
    readonly parentId?: ParticipantId | null;
  };
}

export interface AuthorityPort {
  issue(input: IssueLeaseInput): Promise<{ token: string; claims: LeaseClaims }>;
  verify(token: string): Promise<LeaseClaims | null>;
  authorize(claims: LeaseClaims, action: AuthorityAction): void;
  revoke(subjectId: ParticipantId): Promise<void>;
}
