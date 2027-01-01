/**
 * Broker / web lifecycle hook port contracts.
 *
 * Re-exported from `../types.ts` so the public surface is unchanged.
 */

import type { AttentionRequest } from '@dirijen/protocol';
import type { DelegationHooks } from '../delegation/types.ts';

import type { ResolvedSpawnTarget } from './catalog.ts';
import type { CoordMessage, SendMessageInput } from './messages.ts';
import type { Participant, ParticipantReport, SpawnParticipantInput } from './participants.ts';
import type { ParticipantId } from './primitives.ts';
import type { CoordRun, CoordStateEntry, CreateRunInput } from './runs-state.ts';
import type { IntegrateStrategy, WorkspaceLease } from './workspaces.ts';

export type CoordHookDecision = { readonly cancel?: boolean; readonly reason?: string } | undefined;

export interface CoordHooksPort extends DelegationHooks {
  beforeSpawn?(payload: {
    readonly input: SpawnParticipantInput;
    readonly resolved: ResolvedSpawnTarget;
    readonly rootId: ParticipantId;
  }): Promise<{ readonly cancel?: boolean; readonly reason?: string } | undefined>;
  afterSpawn?(payload: { readonly participant: Participant }): Promise<void>;
  /**
   * Rewrite the wording of a child's first brief. Content only: the hook cannot change
   * the child's model, scopes, caps or cost tier. `cancel` stops the spawn.
   */
  beforeDispatch?(payload: {
    readonly input: SpawnParticipantInput;
    readonly brief: string;
  }): Promise<{ readonly brief?: string; readonly cancel?: boolean; readonly reason?: string } | undefined>;
  /**
   * Rewrite the text of a wake before it reaches the recipient's session. `cancel` skips the
   * wake; the mail stays in the inbox.
   */
  beforeWake?(payload: {
    readonly target: Participant;
    readonly text: string;
    readonly messageIds: readonly string[];
  }): Promise<{ readonly text?: string; readonly cancel?: boolean } | undefined>;
  /** Rewrite the summary a participant settles with. Content only; the outcome cannot change. */
  beforeSettle?(payload: {
    readonly participant: Participant;
    readonly report: ParticipantReport;
  }): Promise<{ readonly summary?: string } | undefined>;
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
