/**
 * Coordination run and blackboard/CAS state store contracts.
 *
 * Re-exported from `../types.ts` so the public surface is unchanged.
 */
import type { ParticipantId } from './primitives.ts';

export const COORD_RUN_STATES = ['active', 'completed', 'failed', 'cancelled'] as const;
export type CoordRunState = (typeof COORD_RUN_STATES)[number];

export interface CoordRun {
  readonly id: ParticipantId;
  readonly originSessionId: string | null;
  /** The chat whose agent opened this run. Set by the server, never from a request. */
  readonly creatorSessionId?: string;
  readonly cwd: string;
  readonly kind?: string;
  readonly title?: string;
  readonly state: CoordRunState;
  readonly meta?: Readonly<Record<string, unknown>>;
  readonly deadlineAt: number | null;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface CreateRunInput {
  readonly id?: ParticipantId;
  readonly originSessionId?: string | null;
  readonly creatorSessionId?: string;
  readonly cwd: string;
  readonly kind?: string;
  readonly title?: string;
  readonly meta?: Readonly<Record<string, unknown>>;
  readonly deadlineAt?: number | null;
}

export interface UpdateRunInput {
  readonly kind?: string;
  readonly title?: string;
  readonly state?: CoordRunState;
  readonly meta?: Readonly<Record<string, unknown>>;
  readonly deadlineAt?: number | null;
}

export interface RunPort {
  create(input: CreateRunInput): Promise<CoordRun>;
  get(id: ParticipantId): Promise<CoordRun | null>;
  list(filter?: {
    readonly cwd?: string;
    readonly kind?: string;
    readonly state?: CoordRunState;
    readonly limit?: number;
  }): Promise<CoordRun[]>;
  update(id: ParticipantId, patch: UpdateRunInput): Promise<CoordRun>;
  close(
    id: ParticipantId,
    state?: Exclude<CoordRunState, 'active'>,
    opts?: { readonly cancelActive?: boolean; readonly reason?: string },
  ): Promise<CoordRun>;
}

// ─── P10 · Run Store (Blackboard / CAS) ────────────────────────────────────

export interface CoordStateEntry {
  readonly rootId: ParticipantId;
  readonly key: string;
  readonly value: unknown;
  readonly version: number;
  readonly updatedBy: string;
  readonly updatedAt: number;
}

export interface StateStorePort {
  get(rootId: ParticipantId, key: string): Promise<CoordStateEntry | null>;
  put(
    rootId: ParticipantId,
    key: string,
    value: unknown,
    opts?: { readonly expectedVersion?: number; readonly updatedBy?: string },
  ): Promise<CoordStateEntry>;
  list(
    rootId: ParticipantId,
    opts?: { readonly prefix?: string; readonly limit?: number },
  ): Promise<CoordStateEntry[]>;
  delete(
    rootId: ParticipantId,
    key: string,
    opts?: { readonly expectedVersion?: number; readonly updatedBy?: string },
  ): Promise<boolean>;
}
