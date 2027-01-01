/**
 * Follows one delegation as far as its target session allows: send the brief when
 * the target is idle, then track that one turn to its end. Every look reads the
 * session afresh and applies what `state.ts` says, so the order and repeats of
 * the signals that prompt a look do not matter.
 */

import { errorMessage } from '@dirijen/protocol';
import type { DelegationRecords } from './records.ts';
import { type DelegationStep, isOpenDelegation, runningStep, submittedStep } from './state.ts';
import { findSentTurn, readDelegationTurn } from './turn-view.ts';
import type { Delegation, DelegationEvent, DelegationPatch, DelegationSessionPort } from './types.ts';

export const DELEGATION_RESULT_MAX_CHARS = 4000;

export const delegationRequestId = (delegation: Pick<Delegation, 'id'>): string =>
  `delegation:${delegation.id}`;

const clip = (reply: string): Pick<Delegation, 'resultSummary' | 'resultTruncated'> => ({
  resultSummary: reply === '' ? null : reply.slice(0, DELEGATION_RESULT_MAX_CHARS),
  resultTruncated: reply.length > DELEGATION_RESULT_MAX_CHARS,
});

interface StepEffect {
  readonly event: DelegationEvent;
  readonly patch: DelegationPatch;
}

/** The transition and stored fields a decided step stands for; `send` is I/O, not a transition. */
function stepEffect(step: DelegationStep): StepEffect | null {
  switch (step.kind) {
    case 'start':
      return { event: 'start', patch: { turnId: step.turnId } };
    case 'resume':
      return { event: 'resume', patch: step.turnId === undefined ? {} : { turnId: step.turnId } };
    case 'block':
      return { event: 'block', patch: {} };
    case 'complete':
      return { event: 'complete', patch: clip(step.reply) };
    case 'fail':
      return { event: 'fail', patch: { ...clip(step.reply), error: step.error } };
    case 'reject':
      return { event: 'reject', patch: { error: step.error } };
    default:
      return null;
  }
}

export function createDelegationFollower(
  port: DelegationSessionPort,
  records: DelegationRecords,
  isClosed: () => boolean,
): (id: string) => Promise<void> {
  const send = async (delegation: Delegation): Promise<Delegation> => {
    // Stored first: after a crash the history past this point says whether the send happened.
    const since = await port.lastSeq(delegation.targetSessionId);
    records.save(delegation.id, { turnSeq: since });
    try {
      const { turnId } = await port.prompt(delegation.targetSessionId, delegation.brief, {
        requestId: delegationRequestId(delegation),
        ...(delegation.includeContext ? { contextSessionId: delegation.sourceSessionId } : {}),
      });
      return await records.apply(delegation.id, 'start', { turnId });
    } catch (error) {
      // A turn that won the race keeps the task waiting; anything else is a refusal.
      const target = await port.snapshot(delegation.targetSessionId);
      if (target?.running === true) return records.require(delegation.id);
      return records.apply(delegation.id, 'reject', { error: errorMessage(error) });
    }
  };

  const decide = async (delegation: Delegation): Promise<DelegationStep> => {
    const { targetSessionId, turnSeq, turnId, state } = delegation;
    const target = await port.snapshot(targetSessionId);
    if (state === 'submitted') {
      const sentTurnId =
        turnSeq === null
          ? null
          : findSentTurn(await port.history(targetSessionId, turnSeq), delegationRequestId(delegation));
      return submittedStep({ target, sentTurnId });
    }
    if ((state !== 'working' && state !== 'input_required') || turnId === null) return { kind: 'none' };
    const items = target === null ? [] : await port.history(targetSessionId, turnSeq ?? 0);
    return runningStep(state, target, readDelegationTurn(items, turnId));
  };

  /** `false` when there is nothing further to do for now. */
  const step = async (delegation: Delegation): Promise<boolean> => {
    const decided = await decide(delegation);
    if (decided.kind === 'send') return (await send(delegation)).state === 'working';
    const effect = stepEffect(decided);
    if (effect === null) return false;
    return (await records.apply(delegation.id, effect.event, effect.patch)).state !== delegation.state;
  };

  return async (id) => {
    // start → block/resume → settle is the longest chain one look can walk.
    for (let hop = 0; hop < 4 && !isClosed(); hop += 1) {
      const delegation = records.require(id);
      if (!isOpenDelegation(delegation.state) || !(await step(delegation))) return;
    }
  };
}
