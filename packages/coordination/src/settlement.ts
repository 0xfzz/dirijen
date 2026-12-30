/**
 * Single participant settlement pipeline.
 *
 * Owns the state transition, journal events (`participant.cancelled`,
 * `participant.turn.failed`, `participant.settled`), `hooks.onSettled` /
 * `afterCancel`, parent wakeup, failure cascades, queued-brief cleanup,
 * eviction/session cleanup, authority revocation, and slot-free notification.
 * All termination entry paths (cancel, fail/timeout, session-deleted,
 * dependency-failure, boot reconciliation, report settlement, and cascades)
 * delegate here with policy options that preserve their observable contracts.
 */
import type { Dirijen } from '@dirijen/protocol';
import type { JournalService } from './journal.ts';
import { isDurableWake, type ParentWakeService } from './parent-wake.ts';
import {
  isActiveWorkerSlot,
  isTerminalParticipantState,
  type ParticipantTransitionPatch,
  transitionParticipant,
} from './participant/fsm.ts';
import type { CoordStore } from './store.ts';
import type {
  AuthorityPort,
  CoordHooksPort,
  MailboxPort,
  Participant,
  ParticipantId,
  ParticipantReport,
  ParticipantState,
} from './types.ts';

export type SettlementSource = 'explicit_cli' | 'implicit_turn_end' | 'error' | 'timeout' | 'cancel';

export interface SettlementDeps {
  readonly store: CoordStore;
  readonly journal: Pick<JournalService, 'append'>;
  readonly mailbox: Pick<MailboxPort, 'expire'>;
  readonly hooks?: CoordHooksPort;
  readonly parentWake?: ParentWakeService;
  readonly authority?: Pick<AuthorityPort, 'revoke'>;
  readonly dirijen?: Dirijen;
  readonly now: () => number;
  readonly isClosed?: () => boolean;
  readonly evictParticipant?: (participantId: ParticipantId, sessionId?: string | null) => void;
  readonly clearSessionToken?: (sessionId: string) => void;
  readonly clearParticipantTimers?: (participantId: ParticipantId) => void;
  readonly onSlotFreed?: (rootId: ParticipantId) => Promise<void>;
  readonly warn?: (message: string) => void;
}

export interface SettlementEvents {
  readonly cancelled?: { readonly reason?: string } | false;
  readonly turnFailed?: { readonly message: string; readonly reason?: string } | false;
  readonly settled:
    | {
        readonly outcome: ParticipantReport['outcome'];
        readonly reason?: string;
        readonly summary?: string;
        readonly error?: string;
        readonly source?: 'explicit_cli' | 'implicit_turn_end';
      }
    | false;
}

export interface SettlementCleanup {
  readonly expireAsks?: boolean;
  readonly clearQueuedBrief?: 'before' | 'after' | 'inside-transaction';
  readonly evict?: {
    readonly before?: 'with-session' | 'without-session';
    readonly after?: 'with-session' | 'without-session';
    readonly afterIfTerminal?: boolean;
  };
  readonly clearTimers?: boolean;
  readonly interruptSession?: { readonly warn?: boolean };
  readonly revokeAuthority?: 'before' | 'after';
  readonly clearSessionToken?: boolean;
  readonly requireActiveSnapshot?: boolean;
  readonly abortIfClosed?: boolean;
}

export interface SettlementHookOptions {
  readonly source: SettlementSource;
  readonly onlyIfTerminal?: boolean;
  readonly afterCancel?: { readonly reason?: string };
}

export interface SettlementWakeOptions {
  readonly summaryLine: (participant: Participant) => string;
  readonly timing?: 'before-hook' | 'after-hook';
  /** The participant already mailed its parent a report; wake from that report instead of adding a notice. */
  readonly viaReport?: boolean;
}

export interface SettlementCascadeOptions {
  readonly reason: string;
  readonly whenState?: ParticipantState;
}

export interface SettleParticipantRequest {
  readonly participantId: ParticipantId;
  readonly nextState: 'failed' | 'cancelled' | 'completed' | 'blocked';
  readonly transform?: (current: Participant) => ParticipantTransitionPatch | null;
  readonly skipIfTerminal?: boolean;
  readonly throwIfMissing?: boolean;
  readonly cleanup?: SettlementCleanup;
  readonly events: SettlementEvents;
  readonly hook?: SettlementHookOptions;
  readonly wakeParent?: SettlementWakeOptions;
  readonly cascade?: SettlementCascadeOptions;
  readonly slotFree?: boolean;
  /** Side effects after transition/cleanup but before journal events (e.g. implicit report mailbox). */
  readonly beforeEvents?: (updated: Participant) => Promise<void> | void;
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function expireParticipantAsks(
  deps: Pick<SettlementDeps, 'store' | 'mailbox'>,
  participant: Participant,
): Promise<void> {
  const pending = deps.store.listMessages({
    from: participant.address,
    rootId: participant.rootId,
    status: ['pending', 'delivered'],
    kind: ['question', 'escalation'],
  });
  for (const msg of pending) {
    await deps.mailbox.expire(msg.id);
  }
}

export async function wakeParentOnSettlement(
  deps: Pick<SettlementDeps, 'store' | 'parentWake'>,
  participant: Participant,
  summaryLine: string,
  options: { readonly eventSeq?: number; readonly viaReport?: boolean } = {},
): Promise<void> {
  if (participant.wakeParentOnEvent === false || participant.parentId === null) return;
  const parent = deps.store.getParticipant(participant.parentId);
  if (parent === null) return;
  const wake = deps.parentWake;
  if (wake === undefined) return;
  if (isDurableWake(wake)) await wake.notifySettlement(participant, parent, summaryLine, options);
  else wake.wakeForParticipant(parent, summaryLine, options.eventSeq);
}

type SyncCleanupDeps = Pick<
  SettlementDeps,
  'store' | 'evictParticipant' | 'clearSessionToken' | 'clearParticipantTimers'
>;

function runBeforeCleanupSync(
  deps: SyncCleanupDeps,
  request: SettleParticipantRequest,
  initial: Participant | null,
): boolean {
  const cleanup = request.cleanup ?? {};
  if (cleanup.evict?.before !== undefined) {
    const sessionArg = cleanup.evict.before === 'with-session' ? (initial?.sessionId ?? null) : undefined;
    deps.evictParticipant?.(request.participantId, sessionArg);
  }
  if (
    cleanup.requireActiveSnapshot === true &&
    (initial === null || isTerminalParticipantState(initial.state))
  ) {
    return false;
  }
  if (cleanup.clearTimers === true) {
    deps.clearParticipantTimers?.(request.participantId);
  }
  if (cleanup.clearQueuedBrief === 'before') {
    deps.store.setQueuedBrief(request.participantId, null);
  }
  if (cleanup.clearSessionToken === true && initial?.sessionId !== null && initial?.sessionId !== undefined) {
    deps.clearSessionToken?.(initial.sessionId);
  }
  return true;
}

async function runBeforeCleanupAsync(
  deps: SettlementDeps,
  request: SettleParticipantRequest,
  initial: Participant | null,
): Promise<boolean> {
  const cleanup = request.cleanup ?? {};
  if (
    cleanup.interruptSession !== undefined &&
    deps.dirijen !== undefined &&
    initial !== null &&
    initial.sessionId !== null
  ) {
    try {
      await deps.dirijen.sessions.interrupt(initial.sessionId);
    } catch (error) {
      if (cleanup.interruptSession.warn === true) {
        deps.warn?.(`[dirijen] cascade interrupt of '${initial.id}' failed: ${formatError(error)}`);
      }
    }
  }
  if (cleanup.expireAsks === true && initial !== null) {
    await expireParticipantAsks(deps, initial);
  }
  if (cleanup.revokeAuthority === 'before' && deps.authority !== undefined) {
    await deps.authority.revoke(request.participantId);
  }
  if (cleanup.abortIfClosed === true && deps.isClosed?.() === true) {
    return false;
  }
  return true;
}

function transitionAndPostCleanup(
  deps: Pick<SettlementDeps, 'store' | 'evictParticipant'>,
  request: SettleParticipantRequest,
): Participant | null {
  const cleanup = request.cleanup ?? {};
  const runTransition = () => {
    const tx = transitionParticipant(
      deps.store,
      request.participantId,
      request.nextState,
      request.transform,
      {
        ...(request.skipIfTerminal !== undefined ? { skipIfTerminal: request.skipIfTerminal } : {}),
        ...(request.throwIfMissing !== undefined ? { throwIfMissing: request.throwIfMissing } : {}),
      },
    );
    if (tx !== null && cleanup.clearQueuedBrief === 'inside-transaction') {
      deps.store.setQueuedBrief(tx.updated.id, null);
    }
    return tx;
  };
  const tx =
    cleanup.clearQueuedBrief === 'inside-transaction'
      ? deps.store.transaction(runTransition)
      : runTransition();
  if (tx === null) return null;
  const updated = tx.updated;
  if (cleanup.clearQueuedBrief === 'after') {
    deps.store.setQueuedBrief(updated.id, null);
  }
  if (
    cleanup.evict?.after !== undefined &&
    (cleanup.evict.afterIfTerminal !== true || isTerminalParticipantState(updated.state))
  ) {
    const sessionArg = cleanup.evict.after === 'with-session' ? updated.sessionId : undefined;
    deps.evictParticipant?.(updated.id, sessionArg);
  }
  return updated;
}

/**
 * Synchronous transition phase. Exposed so a batch caller (queued dependency
 * failure/promotion) can keep multiple transitions inside its outer store
 * transaction, then run `completeSettlement` for each outcome.
 */
export function applySettlementTransition(
  deps: SyncCleanupDeps,
  request: SettleParticipantRequest,
): Participant | null {
  const initial = deps.store.getParticipant(request.participantId);
  if (!runBeforeCleanupSync(deps, request, initial)) return null;
  return transitionAndPostCleanup(deps, request);
}

/** Async post-transition phase: events, hooks, wake, cascade, slot-free. */
export async function completeSettlement(
  deps: SettlementDeps,
  request: SettleParticipantRequest,
  updated: Participant,
): Promise<Participant> {
  const cleanup = request.cleanup ?? {};
  if (cleanup.revokeAuthority === 'after' && deps.authority !== undefined) {
    await deps.authority.revoke(updated.id);
  }
  await request.beforeEvents?.(updated);

  if (request.events.cancelled !== undefined && request.events.cancelled !== false) {
    const cancelled = request.events.cancelled;
    await deps.journal.append({
      type: 'participant.cancelled',
      rootId: updated.rootId,
      subjectId: updated.id,
      data: {
        participantId: updated.id,
        ...(cancelled.reason !== undefined ? { reason: cancelled.reason } : {}),
      },
    });
  }
  if (request.events.turnFailed !== undefined && request.events.turnFailed !== false) {
    const turnFailed = request.events.turnFailed;
    await deps.journal.append({
      type: 'participant.turn.failed',
      rootId: updated.rootId,
      subjectId: updated.id,
      data: {
        participantId: updated.id,
        ...(turnFailed.reason !== undefined ? { reason: turnFailed.reason } : {}),
        message: turnFailed.message,
      },
    });
  }
  let settledEventSeq: number | undefined;
  if (request.events.settled !== false) {
    const settled = request.events.settled;
    const event = await deps.journal.append({
      type: 'participant.settled',
      rootId: updated.rootId,
      subjectId: updated.id,
      data: {
        participantId: updated.id,
        state: updated.state,
        outcome: settled.outcome,
        ...(settled.reason !== undefined ? { reason: settled.reason } : {}),
        ...(settled.summary !== undefined ? { summary: settled.summary } : {}),
        ...(settled.error !== undefined ? { error: settled.error } : {}),
        ...(settled.source !== undefined ? { source: settled.source } : {}),
      },
    });
    settledEventSeq = event.seq;
  }

  const wake = async (): Promise<void> => {
    if (request.wakeParent === undefined) return;
    await wakeParentOnSettlement(deps, updated, request.wakeParent.summaryLine(updated), {
      ...(settledEventSeq !== undefined ? { eventSeq: settledEventSeq } : {}),
      ...(request.wakeParent.viaReport === true ? { viaReport: true } : {}),
    });
  };
  const runHook = async (): Promise<void> => {
    if (request.hook === undefined) return;
    if (request.hook.onlyIfTerminal === true && !isTerminalParticipantState(updated.state)) return;
    await deps.hooks?.onSettled?.({ participant: updated, source: request.hook.source });
    if (request.hook.afterCancel !== undefined) {
      await deps.hooks?.afterCancel?.({
        participant: updated,
        ...(request.hook.afterCancel.reason !== undefined ? { reason: request.hook.afterCancel.reason } : {}),
      });
    }
  };

  if (request.wakeParent?.timing === 'after-hook') {
    await runHook();
    await wake();
  } else {
    await wake();
    await runHook();
  }

  if (
    request.cascade !== undefined &&
    (request.cascade.whenState === undefined || updated.state === request.cascade.whenState)
  ) {
    await cascadeChildrenOnFailure(deps, updated, request.cascade.reason);
  }

  if (
    request.slotFree === true &&
    !isActiveWorkerSlot(updated) &&
    deps.onSlotFreed !== undefined &&
    deps.isClosed?.() !== true
  ) {
    await deps.onSlotFreed(updated.rootId);
  }
  return updated;
}

/** Async full pipeline used by every non-batched termination entry path. */
export async function settleParticipant(
  deps: SettlementDeps,
  request: SettleParticipantRequest,
): Promise<Participant | null> {
  const initial = deps.store.getParticipant(request.participantId);
  if (!runBeforeCleanupSync(deps, request, initial)) return null;
  const proceed = await runBeforeCleanupAsync(deps, request, initial);
  if (!proceed) return null;
  const updated = transitionAndPostCleanup(deps, request);
  if (updated === null) return null;
  return completeSettlement(deps, request, updated);
}

async function cascadeChildrenOnFailure(
  deps: SettlementDeps,
  parent: Participant,
  reason: string,
): Promise<void> {
  const children = deps.store.listParticipants({ rootId: parent.rootId, parentId: parent.id });
  for (const child of children) {
    if (isTerminalParticipantState(child.state)) continue;
    await settleParticipant(deps, {
      participantId: child.id,
      nextState: 'cancelled',
      transform: () => ({ error: reason, updatedAt: deps.now() }),
      skipIfTerminal: true,
      cleanup: {
        requireActiveSnapshot: true,
        interruptSession: { warn: true },
        expireAsks: true,
        clearQueuedBrief: 'after',
        evict: { after: 'with-session' },
      },
      events: {
        cancelled: { reason },
        settled: { outcome: 'failed', reason },
      },
      hook: { source: 'error' },
      cascade: { reason },
    });
  }
}
