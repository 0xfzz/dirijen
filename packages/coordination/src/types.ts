/**
 * Coordination primitive contracts (bricks P1–P9).
 *
 * This module is the public vocabulary above `@dirijen/protocol`: branded ids,
 * message/event envelopes, lease claims, resource caps, catalog profiles, and
 * port interfaces. It carries no transport, storage, or recipe logic.
 */

import type { AttentionOutcome, AttentionRequest } from '@dirijen/protocol';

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

export type CoordErrorCode =
  | 'INVALID_STATE'
  | 'UNAUTHORISED'
  | 'LEASE_REVOKED'
  | 'MAX_DEPTH_EXCEEDED'
  | 'CAP_EXCEEDED'
  | 'COST_TIER_EXCEEDED'
  | 'MODEL_REQUIRED'
  | 'MODEL_NOT_FOUND'
  | 'MODEL_NOT_CATALOGED'
  | 'CATALOG_NO_MATCH'
  | 'PARTICIPANT_NOT_FOUND'
  | 'MESSAGE_NOT_FOUND'
  | 'WORKTREE_UNAVAILABLE'
  | 'WORKTREE_CONFLICT'
  | 'TARGET_IN_OTHER_RUN'
  | 'VERSION_CONFLICT';

/** Typed coordination failure; the CLI maps codes to deterministic exit codes. */
export class CoordError extends Error {
  readonly code: CoordErrorCode;

  constructor(code: CoordErrorCode, message: string, hint?: string) {
    super(hint === undefined || hint === '' ? message : `${message} ${hint}`);
    this.name = 'CoordError';
    this.code = code;
  }
}

export type CostTier = 'free' | 'economy' | 'standard' | 'frontier';

export const COST_TIER_RANK: Readonly<Record<CostTier, number>> = {
  free: 0,
  economy: 1,
  standard: 2,
  frontier: 3,
};

export type ParticipantState =
  | 'queued'
  | 'running'
  | 'waiting'
  | 'blocked'
  | 'completed'
  | 'failed'
  | 'cancelled';

export type MessageKind =
  | 'instruction'
  | 'question'
  | 'answer'
  | 'progress'
  | 'report'
  | 'escalation'
  | 'notice';

export type MessageStatus = 'pending' | 'delivered' | 'answered' | 'expired';

export type CoordScope =
  | 'spawn'
  | 'message'
  | 'inbox'
  | 'report'
  | 'cancel-self'
  | 'cancel-child'
  | 'workspace-diff'
  | 'workspace-integrate'
  | 'journal-read'
  | 'state-read'
  | 'state-write'
  | 'catalog-write';

export const ALL_COORD_SCOPES: readonly CoordScope[] = [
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
];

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
  allowUncatalogedModels: true,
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

export interface ParticipantArtifact {
  readonly label: string;
  readonly path: string;
}

export interface ParticipantReport {
  readonly outcome: 'succeeded' | 'failed' | 'blocked';
  readonly summary: string;
  readonly artifacts?: readonly ParticipantArtifact[];
}

export interface WorkspaceLease {
  readonly id: WorkspaceId;
  readonly participantId: ParticipantId;
  readonly rootCwd: string;
  readonly worktreePath: string;
  readonly branch: string;
  readonly baseCommit: string;
  readonly seededSkillPath?: string;
  readonly createdAt: number;
  readonly integratedAt: number | null;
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

export type CoordRunState = 'active' | 'completed' | 'failed' | 'cancelled';

export interface CoordRun {
  readonly id: ParticipantId;
  readonly originSessionId: string | null;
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

export interface CoordMessage {
  readonly id: MessageId;
  readonly seq: number;
  readonly rootId?: ParticipantId;
  readonly from: Address;
  readonly to: Address;
  readonly threadId?: string;
  readonly replyToId?: MessageId;
  readonly kind: MessageKind;
  readonly status: MessageStatus;
  readonly body: string;
  readonly options?: readonly string[];
  readonly answer?: string;
  readonly meta?: Readonly<Record<string, unknown>>;
  readonly createdAt: number;
  readonly resolvedAt: number | null;
}

export interface CoordEvent {
  readonly seq: number;
  readonly type: string;
  readonly rootId?: ParticipantId;
  readonly subjectId?: string;
  readonly data: Record<string, unknown>;
  readonly ts: number;
}

export interface SendMessageInput {
  readonly from: Address;
  readonly to: Address;
  readonly rootId?: ParticipantId;
  readonly kind: MessageKind;
  readonly body: string;
  readonly threadId?: string;
  readonly replyToId?: MessageId;
  readonly options?: readonly string[];
  readonly meta?: Readonly<Record<string, unknown>>;
  readonly idempotencyKey?: string;
}

export interface ReplyInput {
  readonly answer: string;
  readonly detail?: string;
  /** Defaults to the question's recipient (`question.to`). */
  readonly from?: Address;
}

export interface InboxFilter {
  readonly to: Address;
  readonly rootId?: ParticipantId;
  readonly afterSeq?: number;
  readonly status?: readonly MessageStatus[];
  readonly kind?: readonly MessageKind[];
  readonly threadId?: string;
  readonly replyToId?: MessageId;
  readonly limit?: number;
  readonly markDelivered?: boolean;
}

export interface WaitForMessageInput {
  readonly to: Address;
  readonly rootId?: ParticipantId;
  readonly afterSeq?: number;
  readonly kind?: readonly MessageKind[];
  readonly threadId?: string;
  readonly replyToId?: MessageId;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
}

export interface ReadEventsInput {
  readonly afterSeq?: number;
  /** Return events strictly older than this seq (Activity history pagination). */
  readonly beforeSeq?: number;
  /** When true with `limit`, return the latest `limit` events in ascending seq order. */
  readonly tail?: boolean;
  readonly rootId?: ParticipantId;
  readonly types?: readonly string[];
  readonly subjectId?: string;
  readonly limit?: number;
}

export interface EventReadResult {
  readonly headSeq: number;
  readonly events: CoordEvent[];
  readonly truncated: boolean;
}

export interface WaitInput {
  readonly afterSeq: number;
  readonly rootId?: ParticipantId;
  readonly types?: readonly string[];
  readonly subjectId?: string;
  readonly subjectIds?: readonly string[];
  readonly mode?: 'any' | 'all' | { readonly quorum: number };
  /**
   * Event types that always resolve the wait within root, ignoring `types` and
   * `subjectId` filters (e.g. questions/escalations interrupting an agent wait).
   */
  readonly interruptTypes?: readonly string[];
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
}

export interface WaitResult {
  readonly settled: boolean;
  readonly headSeq: number;
  readonly events: CoordEvent[];
  readonly truncated: boolean;
}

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

export interface MailboxPort {
  send(input: SendMessageInput): Promise<CoordMessage>;
  reply(messageId: MessageId, input: ReplyInput): Promise<CoordMessage>;
  get(id: MessageId): Promise<CoordMessage | null>;
  inbox(filter: InboxFilter): Promise<CoordMessage[]>;
  ack(ids: readonly MessageId[], recipient: Address): Promise<number>;
  waitForMessage(input: WaitForMessageInput): Promise<CoordMessage | null>;
  expire(messageId: MessageId): Promise<void>;
}

export interface WaitPort {
  wait(input: WaitInput): Promise<WaitResult>;
}

export interface JournalPort extends WaitPort {
  append(input: {
    type: string;
    rootId?: ParticipantId;
    subjectId?: string;
    data?: Record<string, unknown>;
  }): Promise<CoordEvent>;
  read(input?: ReadEventsInput): Promise<EventReadResult>;
  head(): Promise<number>;
  subscribe(listener: (event: CoordEvent) => void): () => void;
}

// ─── P9 · Agent Catalog ────────────────────────────────────────────────────

export interface AgentCatalogEntry {
  readonly id: string;
  readonly title: string;
  readonly adapterId: string;
  readonly model: string | null;
  readonly effort?: string;
  readonly permissionMode?: string;
  readonly costTier: CostTier;
  readonly capabilities: readonly string[];
  readonly goodFor: string;
  readonly avoidFor?: string;
  readonly priority: number;
  readonly enabled: boolean;
  readonly source: 'workspace' | 'user' | 'db';
  readonly updatedAt: number;
}

export interface ResolvedCatalogEntry extends AgentCatalogEntry {
  readonly adapterInstalled: boolean;
  readonly adapterAuthenticated: boolean;
  readonly modelStatus: 'verified' | 'unverified' | 'missing' | 'fixed';
  readonly contextWindow?: number;
  readonly ready: boolean;
  readonly unavailableReason?: string;
}

export interface CatalogMatchInput {
  readonly capabilities: readonly string[];
  readonly maxCostTier?: CostTier;
  readonly preferredCostTier?: CostTier;
  readonly adapterId?: string;
  readonly excludeProfiles?: readonly string[];
}

export interface ResolvedSpawnTarget {
  readonly profileId?: string;
  readonly adapterId: string;
  readonly model: string | null;
  readonly costTier: CostTier;
  readonly effort?: string;
  readonly permissionMode?: string;
}

export interface DiscoveredAdapterModel {
  readonly id: string;
  readonly name?: string;
  readonly contextWindow?: number;
  readonly catalogProfileIds: readonly string[];
}

export interface DiscoveredAdapterInfo {
  readonly adapterId: string;
  readonly adapterName: string;
  readonly selectable: boolean;
  readonly ready: boolean;
  readonly models: readonly DiscoveredAdapterModel[];
}

export interface CatalogPort {
  list(opts?: {
    readonly cwd?: string;
    readonly onlyReady?: boolean;
    readonly capability?: string;
    readonly maxCostTier?: CostTier;
  }): Promise<ResolvedCatalogEntry[]>;
  get(id: string, opts?: { readonly cwd?: string }): Promise<ResolvedCatalogEntry | null>;
  recommend(match: CatalogMatchInput, opts?: { readonly cwd?: string }): Promise<ResolvedCatalogEntry>;
  resolveSpawnTarget(input: {
    readonly profileId?: string;
    readonly match?: CatalogMatchInput;
    readonly adapterId?: string;
    readonly model?: string | null;
    readonly maxCostTier?: CostTier;
    readonly cwd: string;
    readonly claims: LeaseClaims;
  }): Promise<ResolvedSpawnTarget>;
  upsert(
    entry: Omit<AgentCatalogEntry, 'source' | 'updatedAt'>,
    opts?: { readonly scope?: 'db' | 'user' | 'workspace'; readonly cwd?: string },
  ): Promise<AgentCatalogEntry>;
  remove(
    id: string,
    opts?: { readonly scope?: 'db' | 'user' | 'workspace'; readonly cwd?: string },
  ): Promise<boolean>;
  discoverAdapterModels(): Promise<readonly DiscoveredAdapterInfo[]>;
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

// ─── P6 · Workspace Lease ──────────────────────────────────────────────────

export type IntegrateStrategy = 'merge' | 'patch' | 'cherry-pick' | 'discard';

export interface WorkspacePort {
  create(input: {
    readonly rootCwd: string;
    readonly participantId: ParticipantId;
    readonly rootId: ParticipantId;
    readonly slug: string;
    readonly includeDirty?: boolean;
    readonly baseRef?: string;
    readonly fromParticipantId?: ParticipantId;
    readonly readonly?: boolean;
  }): Promise<WorkspaceLease>;
  diff(
    lease: WorkspaceLease,
    opts?: { readonly stat?: boolean },
  ): Promise<{ readonly stat: string; readonly patch: string; readonly untracked: readonly string[] }>;
  integrate(
    lease: WorkspaceLease,
    opts: {
      readonly strategy: IntegrateStrategy;
      readonly keepConflict?: boolean;
      readonly keepWorktree?: boolean;
      readonly dryRun?: boolean;
    },
  ): Promise<{
    readonly status: 'integrated' | 'discarded' | 'conflict';
    readonly dryRun?: boolean;
    readonly message?: string;
  }>;
  discard(lease: WorkspaceLease): Promise<void>;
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

// ─── Broker / Web Hook Port ────────────────────────────────────────────────

export type CoordHookDecision = { readonly cancel?: boolean; readonly reason?: string } | undefined;

export interface CoordHooksPort {
  beforeSpawn?(payload: {
    readonly input: SpawnParticipantInput;
    readonly resolved: ResolvedSpawnTarget;
    readonly rootId: ParticipantId;
  }): Promise<{ readonly cancel?: boolean; readonly reason?: string } | undefined>;
  afterSpawn?(payload: { readonly participant: Participant }): Promise<void>;
  beforeMessage?(payload: {
    readonly input: SendMessageInput;
  }): Promise<{ readonly cancel?: boolean; readonly reason?: string } | undefined>;
  afterMessage?(payload: { readonly message: CoordMessage }): Promise<void>;
  beforeIntegrate?(payload: {
    readonly participant: Participant;
    readonly lease: WorkspaceLease;
    readonly strategy: IntegrateStrategy;
  }): Promise<{ readonly cancel?: boolean; readonly reason?: string } | undefined>;
  afterIntegrate?(payload: {
    readonly participant: Participant;
    readonly lease: WorkspaceLease;
    readonly strategy: IntegrateStrategy;
    readonly status: 'integrated' | 'discarded' | 'conflict';
  }): Promise<void>;
  onSettled?(payload: {
    readonly participant: Participant;
    readonly source: 'explicit_cli' | 'implicit_turn_end' | 'error' | 'timeout' | 'cancel';
  }): Promise<void>;
  beforeCancel?(payload: {
    readonly participant: Participant;
    readonly reason?: string;
    readonly cascade?: boolean;
  }): Promise<{ readonly cancel?: boolean; readonly reason?: string } | undefined>;
  afterCancel?(payload: { readonly participant: Participant; readonly reason?: string }): Promise<void>;
  beforeEscalate?(payload: {
    readonly participant: Participant;
    readonly request: AttentionRequest;
  }): Promise<{ readonly cancel?: boolean; readonly reason?: string } | undefined>;
  beforeRunCreate?(payload: { readonly input: CreateRunInput }): Promise<CoordHookDecision>;
  afterRunCreate?(payload: { readonly run: CoordRun }): Promise<void>;
  onRunClosed?(payload: { readonly run: CoordRun }): Promise<void>;
  beforeStateWrite?(payload: {
    readonly rootId: ParticipantId;
    readonly key: string;
    readonly value: unknown;
    readonly updatedBy?: string;
    readonly expectedVersion?: number;
  }): Promise<CoordHookDecision>;
  afterStateWrite?(payload: { readonly entry: CoordStateEntry }): Promise<void>;
  beforeStateDelete?(payload: {
    readonly rootId: ParticipantId;
    readonly key: string;
    readonly expectedVersion?: number;
  }): Promise<CoordHookDecision>;
  afterStateDelete?(payload: {
    readonly rootId: ParticipantId;
    readonly key: string;
    readonly deleted: boolean;
  }): Promise<void>;
}
