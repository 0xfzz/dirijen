/**
 * `CoordinationPort`: the one typed surface a custom orchestrator or workflow is
 * written against. A workflow is a plain async function over this port, so the
 * same code runs in process (a host, a test), over the broker (an agent or CLI),
 * and inside a plugin, with the same authority checks on every path.
 */

import type {
  Address,
  CoordMessage,
  CoordRun,
  CoordRunState,
  Participant,
  ParticipantArtifact,
  ParticipantId,
  SendMessageInput,
  SpawnParticipantInput,
  StateStorePort,
} from '../types.ts';

/** Bumped when a port method changes shape; the broker handshake compares it. */
export const COORDINATION_PORT_VERSION = 1;

export interface OpenRunInput {
  readonly cwd: string;
  readonly id?: ParticipantId;
  readonly title?: string;
  readonly kind?: string;
  readonly deadlineAt?: number;
}

export interface AskInput {
  /** Sender address; required in process, taken from the lease over the broker. */
  readonly from?: Address;
  readonly to: Address;
  readonly body: string;
  readonly options?: readonly string[];
  readonly rootId?: ParticipantId;
  readonly timeoutMs?: number;
}

export interface ReceiveInput {
  /** Recipient address; required in process, taken from the lease over the broker. */
  readonly to?: Address;
  readonly rootId?: ParticipantId;
  /** Only messages after this message seq; omitted means unread mail only. */
  readonly afterSeq?: number;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
}

export interface JoinOptions {
  /** `all` (default) waits for every participant; `any` returns once one has settled. */
  readonly mode?: 'all' | 'any';
  readonly timeoutMs?: number;
  readonly rootId?: ParticipantId;
  readonly signal?: AbortSignal;
}

export interface ReportInput {
  /** Required in process; over the broker the lease names the reporting participant. */
  readonly participantId?: ParticipantId;
  readonly outcome: 'succeeded' | 'failed' | 'blocked';
  readonly summary: string;
  readonly artifacts?: readonly ParticipantArtifact[];
}

export interface CoordinationPort {
  readonly version: number;
  openRun(input: OpenRunInput): Promise<CoordRun>;
  closeRun(id: ParticipantId, state?: Exclude<CoordRunState, 'active'>): Promise<CoordRun>;
  spawn(input: SpawnParticipantInput): Promise<Participant>;
  /** Store mail and wake the recipient per the delivery policy. */
  send(input: SendMessageInput): Promise<CoordMessage>;
  /** Send a question and wait for its answer; `null` when no answer arrives in time. */
  ask(input: AskInput): Promise<CoordMessage | null>;
  /** Wait for the next unread message; `null` on timeout. */
  receive(input: ReceiveInput): Promise<CoordMessage | null>;
  /**
   * Wait until participants have settled. Reads stored state first and uses events
   * only as a wake-up, so a settlement that happened before the call is never missed.
   */
  join(ids: readonly ParticipantId[], opts?: JoinOptions): Promise<readonly Participant[]>;
  report(input: ReportInput): Promise<Participant>;
  /** Run blackboard with compare-and-set writes. */
  readonly state: StateStorePort;
}
