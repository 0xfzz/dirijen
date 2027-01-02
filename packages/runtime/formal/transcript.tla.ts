/**
 * DIRECT — exercises `packages/runtime/src/transcript.ts` (`project`).
 *
 * State: `items` (bounded event stream), `nextSeq`, `nextAt`.
 * Bounds: at most 3 stream items; turns `turn_1|turn_2`; one tool/request id;
 * answer outcome `rejected|approved`; no event after the 3rd.
 * Assumption: attention answers/expiry follow a matching permission request.
 * Properties: projected message seqs increase; a non-rolled-back stream with a
 * tool event has exactly one `tool_call` block for `t1` whose status matches the
 * latest tool result; a non-rolled-back stream with a permission request has
 * exactly one attention block for `r1` matching the latest answer/expiry;
 * `TLA.always` rollback cuts projection at turn start.
 * No constraints or symmetry reductions.
 * Exclusions: persistence log replay, UI selection/copy isolation, compaction folding.
 */

import type { StreamItem } from '@dirijen/protocol';
import { TLA } from 'tla-ts';
import { project } from '../src/transcript.ts';

type RuntimeItem = Extract<StreamItem, { stream: 'runtime' }>;
type AgentItem = Extract<StreamItem, { stream: 'agent' }>;
type TurnId = 'turn_1' | 'turn_2';
type AgentWho = 'main' | 'sub';
type ToolStatus = 'ok' | 'failed';
type OutcomePreset = 'rejected' | 'approved';

let items: StreamItem[] = [];
let nextSeq = 1;
let nextAt = 1;

const runtime = (event: RuntimeItem['event']): StreamItem => ({
  stream: 'runtime',
  seq: nextSeq,
  at: nextAt,
  sessionId: 's1',
  event,
});
const agent = (turnId: TurnId, event: AgentItem['event']): StreamItem => ({
  stream: 'agent',
  seq: nextSeq,
  at: nextAt,
  sessionId: 's1',
  adapterId: 'a1',
  parentSessionId: null,
  turnId,
  event,
});
const add = (item: StreamItem): void => {
  items = [...items, item];
  nextSeq += 1;
  nextAt += 1;
};
const hasRequest = () => {
  for (const item of items) {
    if (
      item.stream === 'agent' &&
      item.event.type === 'permission.request' &&
      item.event.request.id === 'r1'
    ) {
      return true;
    }
  }
  return false;
};

export const submitPrompt = (turnId: TurnId) => {
  if (items.length >= 3) return;
  add(runtime({ type: 'prompt.submitted', sessionId: 's1', turnId, text: 'a' }));
};

export const textDelta = (turnId: TurnId, who: AgentWho) => {
  if (items.length >= 3) return;
  const event: AgentItem['event'] =
    who === 'sub' ? { type: 'text.delta', text: 'a', agentId: 'sub1' } : { type: 'text.delta', text: 'a' };
  add(agent(turnId, event));
};

export const toolCall = (turnId: TurnId) => {
  if (items.length >= 3) return;
  add(agent(turnId, { type: 'tool.call', id: 't1', name: 'shell' }));
};

export const toolResult = (turnId: TurnId, status: ToolStatus) => {
  if (items.length >= 3) return;
  add(agent(turnId, { type: 'tool.result', id: 't1', status }));
};

export const permissionRequest = (turnId: TurnId) => {
  if (items.length >= 3 || hasRequest()) return;
  add(
    agent(turnId, {
      type: 'permission.request',
      request: {
        id: 'r1',
        sessionId: 's1',
        generation: 1,
        kind: 'permission',
        title: 't',
        createdAt: nextAt,
        canDefer: true,
      },
    }),
  );
};

export const answerAttention = (preset: OutcomePreset) => {
  if (items.length >= 3 || !hasRequest()) return;
  add(
    runtime({
      type: 'attention.answered',
      sessionId: 's1',
      requestId: 'r1',
      outcome: preset === 'rejected' ? { type: 'rejected' } : { type: 'approved' },
      by: 'user',
    }),
  );
};

export const expireAttention = () => {
  if (items.length >= 3 || !hasRequest()) return;
  add(runtime({ type: 'attention.expired', sessionId: 's1', requestId: 'r1' }));
};

export const rollback = (turnId: TurnId) => {
  if (items.length >= 3) return;
  add(runtime({ type: 'session.rolledBack', sessionId: 's1', turnId }));
};

const projected = () => project(items);

export const projectedMessageSeqsIncrease = () => {
  const messages = projected();
  for (let i = 1; i < messages.length; i += 1) {
    const prev = messages[i - 1];
    const current = messages[i];
    if (prev === undefined || current === undefined || current.seq <= prev.seq) return false;
  }
  return true;
};

const hasToolEvent = () => {
  for (const item of items) {
    if (
      item.stream === 'agent' &&
      (item.event.type === 'tool.call' ||
        item.event.type === 'tool.result' ||
        item.event.type === 'tool.progress') &&
      item.event.id === 't1'
    ) {
      return true;
    }
  }
  return false;
};

const hasRollback = () => {
  for (const item of items) {
    if (item.stream === 'runtime' && item.event.type === 'session.rolledBack') return true;
  }
  return false;
};

const latestToolStatus = (): string => {
  let status = 'in_progress';
  for (const item of items) {
    if (item.stream === 'agent' && item.event.type === 'tool.result' && item.event.id === 't1') {
      status = item.event.status;
    }
  }
  return status;
};

export const oneToolBlockPerId = () => {
  const messages = projected();
  let count = 0;
  for (const message of messages) {
    for (const block of message.blocks) {
      if (block.type === 'tool_call' && block.id === 't1') count += 1;
    }
  }
  if (!hasRollback() && hasToolEvent()) return count === 1;
  return count <= 1;
};

export const toolBlocksReflectLatestStatus = () => {
  const messages = projected();
  const expected = latestToolStatus();
  let count = 0;
  for (const message of messages) {
    for (const block of message.blocks) {
      if (block.type !== 'tool_call' || block.id !== 't1') continue;
      count += 1;
      if (block.status !== expected) return false;
    }
  }
  if (!hasRollback() && hasToolEvent()) return count === 1;
  return count <= 1;
};

const latestAttentionOutcomeType = (): string | undefined => {
  let found: string | undefined;
  for (const item of items) {
    if (item.stream !== 'runtime') continue;
    if (item.event.type === 'attention.answered' && item.event.requestId === 'r1') {
      found = item.event.outcome.type;
    }
    if (item.event.type === 'attention.expired' && item.event.requestId === 'r1') {
      found = 'cancelled';
    }
  }
  return found;
};

export const attentionBlocksMatchLatestOutcome = () => {
  const messages = projected();
  const expected = latestAttentionOutcomeType();
  let count = 0;
  for (const message of messages) {
    for (const block of message.blocks) {
      if (block.type !== 'attention' || block.requestId !== 'r1') continue;
      count += 1;
      if (expected === undefined) {
        if (block.outcome !== undefined) return false;
      } else if (block.outcome?.type !== expected) {
        return false;
      }
    }
  }
  if (count > 1) return false;
  if (!hasRequest() || hasRollback()) return true;
  return count === 1;
};

export const rollbackCutsProjection = TLA.always((before: { items: StreamItem[] }) => {
  const last = items[items.length - 1];
  if (last === undefined || last.stream !== 'runtime' || last.event.type !== 'session.rolledBack') {
    return true;
  }
  const turnId = last.event.turnId;
  let cut: number | undefined;
  for (const item of before.items) {
    if (item.stream === 'runtime' && item.event.type === 'prompt.submitted' && item.event.turnId === turnId) {
      cut = item.seq;
    }
  }
  if (cut === undefined) return true;
  const messages = projected();
  for (const message of messages) {
    if (message.seq >= cut) return false;
  }
  return true;
});
