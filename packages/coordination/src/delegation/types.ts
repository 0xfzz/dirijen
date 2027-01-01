/**
 * A delegation is one task a chat hands to another chat that already exists. It is
 * its own record, not a run participant: a session can sit in only one run, while
 * any chat may delegate to any other, any number of times.
 */

import type { StreamItem } from '@dirijen/protocol';

export const DELEGATION_STATES = [
  'planned',
  'submitted',
  'working',
  'input_required',
  'completed',
  'failed',
  'canceled',
  'rejected',
] as const;

export type DelegationState = (typeof DELEGATION_STATES)[number];

export type DelegationEvent =
  | 'handOver'
  | 'start'
  | 'block'
  | 'resume'
  | 'complete'
  | 'fail'
  | 'cancel'
  | 'reject';

export interface Delegation {
  readonly id: string;
  readonly sourceSessionId: string;
  readonly targetSessionId: string;
  readonly clientRequestId: string;
  /** Empty while `planned`: the source chat's agent has not written it yet. */
  readonly brief: string;
  /** Offer the source chat to the target as a recall reference. */
  readonly includeContext: boolean;
  readonly state: DelegationState;
  /** The target turn doing the work, once the brief was sent. */
  readonly turnId: string | null;
  /** Target event sequence before the brief was sent; bounds every later history read. */
  readonly turnSeq: number | null;
  /** The turn's final reply, cut to `DELEGATION_RESULT_MAX_CHARS`. */
  readonly resultSummary: string | null;
  readonly resultTruncated: boolean;
  /** Why it failed or was rejected. */
  readonly error: string | null;
  /** When the source chat's next prompt carried the outcome. */
  readonly consumedAt: number | null;
  /** When the chat was named; reset to the hand-over once a planned task has its brief. */
  readonly createdAt: number;
  readonly updatedAt: number;
}

export type DelegationPatch = Partial<
  Pick<
    Delegation,
    | 'state'
    | 'brief'
    | 'includeContext'
    | 'turnId'
    | 'turnSeq'
    | 'resultSummary'
    | 'resultTruncated'
    | 'error'
    | 'consumedAt'
    | 'createdAt'
  >
>;

export interface DelegationFilter {
  /** Delegations this chat sent or received. */
  readonly sessionId?: string;
  readonly sourceSessionId?: string;
  readonly targetSessionId?: string;
  readonly states?: readonly DelegationState[];
  readonly unconsumed?: boolean;
  readonly limit?: number;
}

export interface DelegationStore {
  insertDelegation(row: Delegation): void;
  getDelegation(id: string): Delegation | null;
  getDelegationByRequest(clientRequestId: string): Delegation | null;
  /** Oldest first. */
  listDelegations(filter?: DelegationFilter): Delegation[];
  updateDelegation(id: string, patch: DelegationPatch, updatedAt: number): void;
}

export interface DelegationTargetSnapshot {
  /** A turn is starting, working or paused on a question. */
  readonly running: boolean;
  readonly blocked: boolean;
  /** An attention request is still unanswered. */
  readonly asking: boolean;
  readonly archived: boolean;
  readonly title: string | null;
}

export interface DelegationPromptOptions {
  readonly requestId: string;
  readonly contextSessionId?: string;
}

export interface DelegationSessionPort {
  /** `null` when the session does not exist. */
  snapshot(sessionId: string): Promise<DelegationTargetSnapshot | null>;
  lastSeq(sessionId: string): Promise<number>;
  history(sessionId: string, since: number): Promise<readonly StreamItem[]>;
  /** Start a turn now. Rejects when one is already running. */
  prompt(
    sessionId: string,
    text: string,
    opts: DelegationPromptOptions,
  ): Promise<{ readonly turnId: string }>;
  interrupt(sessionId: string): Promise<void>;
  /** Call `onChange` whenever a session's turn or attention state may have moved (`null` = any). */
  subscribe(onChange: (sessionId: string | null) => void): () => Promise<void>;
}

export interface DelegationHooks {
  afterDelegationCreated?(payload: { readonly delegation: Delegation }): Promise<void>;
  onDelegationSettled?(payload: { readonly delegation: Delegation }): Promise<void>;
}

export interface CreateDelegationInput {
  readonly sourceSessionId: string;
  readonly targetSessionId: string;
  readonly brief: string;
  readonly clientRequestId: string;
  readonly includeContext?: boolean;
}

export interface PlanDelegationInput {
  readonly sourceSessionId: string;
  readonly targetSessionId: string;
  readonly clientRequestId: string;
  readonly includeContext?: boolean;
}

export interface HandOverDelegationInput {
  readonly sourceSessionId: string;
  readonly targetSessionId: string;
  readonly brief: string;
}

export interface DelegationService {
  /**
   * The person named a chat: allow the source chat's agent one hand-over to it.
   * Returns the waiting task if one already exists for that pair.
   */
  plan(input: PlanDelegationInput): Promise<Delegation>;
  /** Give a planned task its brief and send it. Refuses a chat the person did not name. */
  handOver(input: HandOverDelegationInput): Promise<Delegation>;
  /** Chats the source agent may still hand over to; oldest first. */
  planned(sourceSessionId: string): Delegation[];
  /** Idempotent on `clientRequestId`. Sends now when the target is idle. */
  create(input: CreateDelegationInput): Promise<Delegation>;
  get(id: string): Delegation | null;
  /** A chat's tasks, or with no chat the newest tasks of all; oldest first. */
  list(sessionId?: string): Delegation[];
  /** Drops an unsent brief, or interrupts the one turn doing it. */
  cancel(id: string): Promise<Delegation>;
  /** Outcomes the source chat has not been given yet; marks them consumed. */
  takeResults(sourceSessionId: string): Delegation[];
  /** Undo `takeResults` when the prompt that carried them was not accepted. */
  releaseResults(ids: readonly string[]): void;
  subscribe(listener: (delegation: Delegation) => void): () => void;
  /** Pick up every open task after a restart. */
  recover(): Promise<void>;
  close(): Promise<void>;
}
