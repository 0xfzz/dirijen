/**
 * Participant, spawn/attach, watch/settle, and attention bridge contracts.
 *
 * Re-exported from `../types.ts` so the public surface is unchanged.
 */
import type { AttentionOutcome, AttentionRequest } from '@dirijen/protocol';

import type { CatalogMatchInput } from './catalog.ts';
import type { CoordMessage } from './messages.ts';
import type {
  Address,
  CoordCaps,
  CoordScope,
  CostTier,
  LeaseClaims,
  MessageId,
  ParticipantId,
  ParticipantState,
} from './primitives.ts';
import type { WorkspaceLease } from './workspaces.ts';

export interface ParticipantArtifact {
  readonly label: string;
  readonly path: string;
}

export interface ParticipantReport {
  readonly outcome: 'succeeded' | 'failed' | 'blocked';
  readonly summary: string;
  readonly artifacts?: readonly ParticipantArtifact[];
}

export interface Participant {
  readonly id: ParticipantId;
  readonly address: Address;
  readonly rootId: ParticipantId;
  readonly parentId: ParticipantId | null;
  readonly depth: number;
  readonly role: string;
  readonly name?: string;
  readonly sessionId: string | null;
  readonly profileId?: string;
  readonly adapterId: string | null;
  readonly model: string | null;
  readonly effort?: string;
  readonly costTier?: CostTier;
  readonly cwd: string;
  readonly state: ParticipantState;
  readonly turnCount: number;
  readonly caps?: CoordCaps;
  readonly autoSettle?: 'on_turn_end' | 'explicit_only';
  readonly wakeParentOnEvent?: boolean;
  readonly workspace?: WorkspaceLease;
  readonly report?: ParticipantReport;
  readonly reportSource?: 'explicit_cli' | 'implicit_turn_end';
  readonly error?: string;
  readonly dependsOn?: readonly ParticipantId[];
  readonly onDepFailure?: 'fail' | 'cancel' | 'run_anyway';
  readonly inspectParticipantIds?: readonly ParticipantId[];
  readonly meta?: Readonly<Record<string, unknown>>;
  readonly createdAt: number;
  readonly updatedAt: number;
}

// ─── P1 · Participant ──────────────────────────────────────────────────────

export interface SpawnParticipantInput {
  readonly profileId?: string;
  readonly match?: CatalogMatchInput;
  readonly adapterId?: string;
  readonly model?: string | null;
  readonly maxCostTier?: CostTier;
  readonly cwd: string;
  readonly role: string;
  readonly name?: string;
  /** Initial brief dispatched as Turn 1. Optional when `deferPrompt` is true. */
  readonly brief?: string;
  /** Create participant + session + lease in `waiting` state without dispatching Turn 1. */
  readonly deferPrompt?: boolean;
  /** Retry-stable key so repeated spawn attempts in one root return the existing participant. */
  readonly rootId?: ParticipantId;
  readonly parentId?: ParticipantId;
  readonly effort?: string;
  readonly permissionMode?: string;
  readonly workspaceMode?: 'shared' | 'isolated' | 'readonly';
  readonly includeDirty?: boolean;
  readonly baseRef?: string;
  readonly fromParticipantId?: ParticipantId;
  readonly dependsOn?: readonly ParticipantId[];
  readonly onDepFailure?: 'fail' | 'cancel' | 'run_anyway';
  readonly inspectParticipantIds?: readonly ParticipantId[];
  readonly scopes?: readonly CoordScope[];
  readonly caps?: Partial<CoordCaps>;
  readonly autoSettle?: 'on_turn_end' | 'explicit_only';
  /** Wake the parent session on settlement; defaults to true unless set to false. */
  readonly wakeParentOnEvent?: boolean;
  readonly idempotencyKey?: string;
  readonly meta?: Readonly<Record<string, unknown>>;
  readonly env?: Record<string, string>;
}

export interface AttachParticipantInput {
  readonly sessionId?: string;
  readonly cwd?: string;
  readonly role: string;
  readonly name?: string;
  readonly rootId?: ParticipantId;
  readonly parentId?: ParticipantId;
  /** Session whose existing participant should be used as the parent when `parentId` is omitted. */
  readonly parentSessionId?: string;
  readonly autoSettle?: 'on_turn_end' | 'explicit_only';
}

/** A person binds a run whose coordinating session is gone to a new session. */
export interface AdoptRunInput {
  readonly rootId: ParticipantId;
  readonly sessionId: string;
  /** Who adopted, for the journal; the host fills this from the authenticated person. */
  readonly actor?: string;
}

export interface ParticipantPort {
  spawn(input: SpawnParticipantInput, callerClaims?: LeaseClaims): Promise<Participant>;
  attach(input: AttachParticipantInput, callerClaims?: LeaseClaims): Promise<Participant>;
  get(id: ParticipantId): Promise<Participant | null>;
  resolve(idOrName: string, rootId?: ParticipantId): Promise<Participant | null>;
  list(filter?: {
    readonly rootId?: ParticipantId;
    readonly parentId?: ParticipantId | null;
    readonly role?: string;
    readonly state?: ParticipantState;
  }): Promise<Participant[]>;
  prompt(id: ParticipantId, text: string, opts?: { readonly onBusy?: 'queue' | 'steer' }): Promise<void>;
  cancel(id: ParticipantId, reason?: string, opts?: { readonly cascade?: boolean }): Promise<void>;
  close(id: ParticipantId, opts?: { readonly closeSession?: boolean }): Promise<void>;
}

// ─── P7 · Watch & Settle ───────────────────────────────────────────────────

export interface WatchPort {
  watch(participantId: ParticipantId): Promise<void>;
  recordReport(input: {
    readonly participantId: ParticipantId;
    readonly outcome: 'succeeded' | 'failed' | 'blocked';
    readonly summary: string;
    readonly artifacts?: readonly ParticipantArtifact[];
  }): Promise<Participant>;
  settleIfTerminal(participantId: ParticipantId): Promise<Participant | null>;
}

// ─── P8 · Attention Bridge ─────────────────────────────────────────────────

export interface AttentionBridgePort {
  escalate(participantId: ParticipantId, request: AttentionRequest): Promise<CoordMessage>;
  resolve(messageId: MessageId, outcome: AttentionOutcome): Promise<void>;
}
