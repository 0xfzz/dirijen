/**
 * Canonical coordination selectors shared by every coordination view, store,
 * and lineage hook. Pending-message semantics, participant indexes, child
 * grouping, tone classes, and lineage derivation live here exactly once.
 */

import { channelSlug, isChannelAddress } from '@dirijen/web-sdk';
import type {
  CoordChannelSummaryDto,
  CoordJournalEventDto,
  CoordMessageDto,
  CoordParticipantDto,
} from '@dirijen/web-sdk/client';
import type { ParticipantIndex } from './activity-model.ts';
import type { CoordinationTone } from './registry-core.ts';

export interface CoordinationLineageMeta {
  readonly participant: CoordParticipantDto;
  readonly parentSessionId: string | null;
  readonly pendingAsks: number;
}

export interface CoordinationLineage {
  readonly bySessionId: ReadonlyMap<string, CoordinationLineageMeta>;
  readonly parentSessionBySessionId: ReadonlyMap<string, string>;
  readonly blockedByRootId: ReadonlyMap<string, number>;
}

export const EMPTY_COORDINATION_LINEAGE: CoordinationLineage = {
  bySessionId: new Map(),
  parentSessionBySessionId: new Map(),
  blockedByRootId: new Map(),
};

/** Pending human-waiting messages: questions/escalations not yet resolved. */
export function isAttentionMessageKind(kind: string): boolean {
  return kind === 'question' || kind === 'escalation';
}

export function isPendingMessage(message: CoordMessageDto): boolean {
  return (
    isAttentionMessageKind(message.kind) && (message.status === 'pending' || message.status === 'delivered')
  );
}

/** Agents shown in the roster: every run participant except the viewer's own root session. */
/** Keys the server writes for its own bookkeeping; they are not shared state for people to read. */
const INTERNAL_STATE_KEY_PREFIXES = ['recipe:'] as const;

export function isInternalStateKey(key: string): boolean {
  return INTERNAL_STATE_KEY_PREFIXES.some((prefix) => key.startsWith(prefix));
}

export function selectRoster(
  participants: readonly CoordParticipantDto[],
  selfId: string | undefined,
): readonly CoordParticipantDto[] {
  return participants.filter((participant) => participant.id !== selfId);
}

export function pendingMessages(messages: readonly CoordMessageDto[]): readonly CoordMessageDto[] {
  return messages.filter(isPendingMessage).sort((a, b) => a.createdAt - b.createdAt);
}

export function selectPendingInbox(state: {
  readonly messages: readonly CoordMessageDto[];
}): readonly CoordMessageDto[] {
  return pendingMessages(state.messages);
}

export function selectParticipantEvents(
  state: { readonly events: readonly CoordJournalEventDto[] },
  participantId: string,
): readonly CoordJournalEventDto[] {
  return state.events.filter((event) => event.subjectId === participantId);
}

export function selectChildrenByParent(
  participants: readonly CoordParticipantDto[],
): ReadonlyMap<string | null, readonly CoordParticipantDto[]> {
  const map = new Map<string | null, CoordParticipantDto[]>();
  for (const participant of participants) {
    const key = participant.parentId;
    const list = map.get(key) ?? [];
    list.push(participant);
    map.set(key, list);
  }
  return map;
}

export function selectPendingCountByAddress(
  messages: readonly CoordMessageDto[],
): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  for (const message of messages) {
    if (!isPendingMessage(message)) continue;
    counts.set(message.from, (counts.get(message.from) ?? 0) + 1);
  }
  return counts;
}

export function selectChannels(messages: readonly CoordMessageDto[]): readonly CoordChannelSummaryDto[] {
  const map = new Map<
    string,
    { slug: string; address: string; messageCount: number; lastMessageAt: number; participants: Set<string> }
  >();
  for (const msg of messages) {
    if (!isChannelAddress(msg.to)) continue;
    const slug = channelSlug(msg.to);
    const existing = map.get(slug);
    if (existing === undefined) {
      map.set(slug, {
        slug,
        address: msg.to,
        messageCount: 1,
        lastMessageAt: msg.createdAt,
        participants: new Set([msg.from]),
      });
    } else {
      existing.messageCount += 1;
      if (msg.createdAt > existing.lastMessageAt) existing.lastMessageAt = msg.createdAt;
      existing.participants.add(msg.from);
    }
  }
  return [...map.values()]
    .map((entry) => ({
      slug: entry.slug,
      address: entry.address,
      messageCount: entry.messageCount,
      lastMessageAt: entry.lastMessageAt,
      participants: [...entry.participants],
    }))
    .sort((a, b) => b.lastMessageAt - a.lastMessageAt);
}

export function toneClass(tone: CoordinationTone): string {
  if (tone === 'info') return 'text-info';
  if (tone === 'success') return 'text-positive';
  if (tone === 'warning') return 'text-warning';
  if (tone === 'danger') return 'text-destructive';
  return 'text-muted-foreground';
}

export function selectCoordinationLineage(participants: readonly CoordParticipantDto[]): CoordinationLineage {
  const byId = new Map(participants.map((participant) => [participant.id, participant]));
  const bySessionId = new Map<string, CoordinationLineageMeta>();
  const parentSessionBySessionId = new Map<string, string>();
  const pendingByAddress = new Map<string, number>();
  const blockedByRootId = new Map<string, number>();
  for (const participant of participants) {
    if (participant.state !== 'blocked') continue;
    pendingByAddress.set(participant.address, (pendingByAddress.get(participant.address) ?? 0) + 1);
    blockedByRootId.set(participant.rootId, (blockedByRootId.get(participant.rootId) ?? 0) + 1);
  }
  for (const participant of participants) {
    if (participant.sessionId === null) continue;
    const parentParticipant = participant.parentId !== null ? byId.get(participant.parentId) : undefined;
    const parentSessionId =
      parentParticipant?.sessionId !== undefined && parentParticipant.sessionId !== null
        ? parentParticipant.sessionId
        : null;
    bySessionId.set(participant.sessionId, {
      participant,
      parentSessionId,
      pendingAsks: pendingByAddress.get(participant.address) ?? 0,
    });
    if (parentSessionId !== null && parentSessionId !== participant.sessionId) {
      parentSessionBySessionId.set(participant.sessionId, parentSessionId);
    }
  }
  return { bySessionId, parentSessionBySessionId, blockedByRootId };
}

export function selectParticipantByRef(
  index: ParticipantIndex,
  ref: string | null | undefined,
): CoordParticipantDto | undefined {
  return index.resolve(ref);
}

export function selectPendingMessagesForAddress(
  messages: readonly CoordMessageDto[],
  address: string,
): readonly CoordMessageDto[] {
  return pendingMessages(messages).filter((message) => message.from === address || message.to === address);
}

export function countActiveDescendants(
  participantId: string,
  participants: readonly CoordParticipantDto[],
): number {
  const childrenByParent = selectChildrenByParent(participants);
  let count = 0;
  const stack = [...(childrenByParent.get(participantId) ?? [])];
  while (stack.length > 0) {
    const next = stack.pop();
    if (next === undefined) continue;
    if (next.state === 'cancelled' || next.state === 'completed' || next.state === 'failed') continue;
    count += 1;
    stack.push(...(childrenByParent.get(next.id) ?? []));
  }
  return count;
}
