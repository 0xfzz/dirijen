/**
 * Reads one delegated turn out of a session's event history.
 */

import type { StreamItem } from '@dirijen/protocol';
import { isFatalTurnError } from '../policy/outcome.ts';
import type { DelegationTurnView } from './state.ts';

/** The turn whose `prompt.submitted` carries `requestId`, if the brief was already sent. */
export function findSentTurn(items: readonly StreamItem[], requestId: string): string | null {
  for (const item of items) {
    if (item.stream !== 'runtime' || item.event.type !== 'prompt.submitted') continue;
    if (item.event.clientRequestId === requestId) return item.event.turnId;
  }
  return null;
}

interface TurnAccumulator {
  done: boolean;
  stopReason: string | null;
  error: string | null;
  /** Everything the turn said. */
  text: string;
  /** What it said after its last tool call: the answer, without the narration. */
  tail: string;
  followUpTurnId: string | null;
  seen: boolean;
}

function readRuntimeItem(
  acc: TurnAccumulator,
  event: Extract<StreamItem, { stream: 'runtime' }>['event'],
  turnId: string,
): void {
  if (event.type !== 'prompt.submitted') return;
  if (event.turnId === turnId) acc.seen = true;
  else if (acc.seen) acc.followUpTurnId ??= event.turnId;
}

function readAgentItem(acc: TurnAccumulator, event: Extract<StreamItem, { stream: 'agent' }>['event']): void {
  // A subagent's words are not this turn's answer.
  if ('agentId' in event && event.agentId !== undefined) return;
  if (event.type === 'text.delta') {
    acc.text += event.text;
    acc.tail += event.text;
  } else if (event.type === 'tool.call') {
    acc.tail = '';
  } else if (event.type === 'turn.completed') {
    acc.done = true;
    acc.stopReason = event.stopReason;
  } else if (event.type === 'error' && isFatalTurnError(event)) {
    acc.error = event.message;
  }
}

export function readDelegationTurn(items: readonly StreamItem[], turnId: string): DelegationTurnView {
  const acc: TurnAccumulator = {
    done: false,
    stopReason: null,
    error: null,
    text: '',
    tail: '',
    followUpTurnId: null,
    seen: false,
  };
  for (const item of items) {
    if (item.stream === 'runtime') readRuntimeItem(acc, item.event, turnId);
    else if (item.turnId === turnId) readAgentItem(acc, item.event);
  }
  return {
    done: acc.done,
    stopReason: acc.stopReason,
    error: acc.error,
    reply: acc.tail.trim() !== '' ? acc.tail.trim() : acc.text.trim(),
    followUpTurnId: acc.followUpTurnId,
  };
}
