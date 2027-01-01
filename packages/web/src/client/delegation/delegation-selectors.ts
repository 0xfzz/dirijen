/**
 * Pure views over the delegation list: what one chat's transcript and sidebar row
 * show.
 */
import { type DelegationDto, isDelegationPending, type Message } from '@dirijen/web-sdk';

const ROW_PREFIX = 'delegation:';

/** The task a synthetic transcript row stands for. */
export function delegationIdOf(message: Pick<Message, 'id'>): string | null {
  return message.id.startsWith(ROW_PREFIX) ? message.id.slice(ROW_PREFIX.length) : null;
}

const rowOf = (task: DelegationDto, seq: number): Message => ({
  id: `${ROW_PREFIX}${task.id}`,
  sessionId: task.sourceSessionId,
  seq,
  at: task.createdAt,
  role: 'system',
  blocks: [],
});

/** Where a task's row belongs in time; a waiting one is always last. */
const placeOf = (task: DelegationDto): number =>
  task.state === 'planned' ? Number.POSITIVE_INFINITY : task.createdAt;

/** A task that was removed before this chat's agent ever handed it over: nothing to show. */
const neverSent = (task: DelegationDto): boolean => task.state === 'canceled' && task.brief === '';

/**
 * Put a row for each task this chat sent after the last message that was there
 * when it was sent. A task still waiting for the agent stays at the end, where the
 * work on it is. With older history unloaded, tasks from before it wait too.
 */
export function mergeDelegationRows(
  messages: readonly Message[],
  delegations: readonly DelegationDto[],
  sessionId: string | undefined,
  hasOlder: boolean,
): readonly Message[] {
  const oldest = messages[0]?.at ?? 0;
  const sent = delegations
    .filter(
      (task) =>
        task.sourceSessionId === sessionId &&
        !neverSent(task) &&
        !(hasOlder && task.state !== 'planned' && task.createdAt < oldest),
    )
    .sort((a, b) => placeOf(a) - placeOf(b) || a.createdAt - b.createdAt);
  if (sent.length === 0) return messages;
  const merged: Message[] = [];
  let next = 0;
  const rowsUpTo = (at: number): void => {
    for (let task = sent[next]; task !== undefined && placeOf(task) < at; task = sent[next]) {
      merged.push(rowOf(task, merged.at(-1)?.seq ?? 0));
      next += 1;
    }
  };
  for (const message of messages) {
    rowsUpTo(message.at);
    merged.push(message);
  }
  rowsUpTo(Number.POSITIVE_INFINITY);
  for (const task of sent.slice(next)) merged.push(rowOf(task, merged.at(-1)?.seq ?? 0));
  return merged;
}

/** The task whose brief this user message is, when another chat sent it. */
export function delegationOfPrompt(
  delegations: readonly DelegationDto[],
  message: Pick<Message, 'role' | 'sessionId' | 'turnId'>,
): DelegationDto | undefined {
  if (message.role !== 'user' || message.turnId === undefined) return undefined;
  return delegations.find(
    (task) => task.targetSessionId === message.sessionId && task.turnId === message.turnId,
  );
}

export interface DelegationBadge {
  /** Tasks this chat sent that are open or whose result it has not used. */
  readonly sent: number;
  /** Who sent the newest pending task this chat is doing. */
  readonly fromSessionId: string | null;
  /** The chats on the other end, for the partner outline. */
  readonly partners: readonly string[];
}

export function delegationBadges(
  delegations: readonly DelegationDto[],
): ReadonlyMap<string, DelegationBadge> {
  const badges = new Map<string, { sent: number; fromSessionId: string | null; partners: string[] }>();
  const badge = (sessionId: string) => {
    const found = badges.get(sessionId) ?? { sent: 0, fromSessionId: null, partners: [] };
    badges.set(sessionId, found);
    return found;
  };
  for (const task of delegations) {
    // A task still waiting for the agent has not reached the other chat.
    if (task.state === 'planned' || neverSent(task) || !isDelegationPending(task)) continue;
    const source = badge(task.sourceSessionId);
    const target = badge(task.targetSessionId);
    source.sent += 1;
    source.partners.push(task.targetSessionId);
    target.fromSessionId = task.sourceSessionId;
    target.partners.push(task.sourceSessionId);
  }
  return badges;
}
