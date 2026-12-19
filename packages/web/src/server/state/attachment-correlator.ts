/**
 * Correlates optimistic UI prompt attachments with sequenced user message
 * events returned from `@dirijen/protocol`.
 */

import type {
  MessageAttachment,
  MessageCoordinationTarget,
  MessagePromptReference,
  MessageSessionMention,
} from '@dirijen/web-sdk';

export interface StoredTurnAttachmentRecord {
  attachments: MessageAttachment[];
  sessionMentions?: MessageSessionMention[];
  promptReferences?: MessagePromptReference[];
  coordinationTargets?: MessageCoordinationTarget[];
  syntheticText?: boolean;
}

export interface AttachmentCarrierMeta {
  promptAttachments?: Record<string, StoredTurnAttachmentRecord>;
  turnAttachments?: Record<string, StoredTurnAttachmentRecord>;
}

export interface PendingTurnEntry {
  afterSeq: number;
  text: string;
  attachments: MessageAttachment[];
  sessionMentions?: MessageSessionMention[];
  promptReferences?: MessagePromptReference[];
  coordinationTargets?: MessageCoordinationTarget[];
  syntheticText?: boolean;
  bound: boolean;
}

export function attachmentMapsOf(
  entry: AttachmentCarrierMeta,
): ReadonlyArray<Record<string, StoredTurnAttachmentRecord>> {
  const maps: Array<Record<string, StoredTurnAttachmentRecord>> = [];
  if (entry.promptAttachments) maps.push(entry.promptAttachments);
  if (entry.turnAttachments) maps.push(entry.turnAttachments);
  return maps;
}

export function isAttachmentReferencedInMeta(
  entries: Iterable<AttachmentCarrierMeta>,
  attachmentId: string,
): boolean {
  for (const entry of entries) {
    for (const map of attachmentMapsOf(entry)) {
      for (const turn of Object.values(map)) {
        if (turn.attachments.some((att) => att.id === attachmentId)) return true;
      }
    }
  }
  return false;
}

export function savePromptAttachmentRecord<M extends AttachmentCarrierMeta>(
  meta: Map<string, M>,
  sessionId: string,
  seq: number,
  list: readonly MessageAttachment[],
  syntheticText?: boolean,
  sessionMentions?: readonly MessageSessionMention[],
  promptReferences?: readonly MessagePromptReference[],
  coordinationTargets?: readonly MessageCoordinationTarget[],
): boolean {
  const normalizedMentions = (sessionMentions ?? []).filter((m) => m.sessionId !== '');
  const normalizedPromptRefs = (promptReferences ?? []).filter((ref) => ref.id !== '' && ref.name !== '');
  const normalizedTargets = (coordinationTargets ?? []).filter(
    (target) => target.referenceId !== '' && target.label !== '' && target.name !== '',
  );
  if (
    list.length === 0 &&
    !syntheticText &&
    normalizedMentions.length === 0 &&
    normalizedPromptRefs.length === 0 &&
    normalizedTargets.length === 0
  ) {
    return false;
  }
  const seqKey = String(seq);
  const prev = meta.get(sessionId) ?? ({} as M);
  if (prev.promptAttachments?.[seqKey]) return false;
  meta.set(sessionId, {
    ...prev,
    promptAttachments: {
      ...(prev.promptAttachments ?? {}),
      [seqKey]: {
        attachments: list.map((item) => ({ ...item })),
        ...(normalizedMentions.length > 0
          ? { sessionMentions: normalizedMentions.map((item) => ({ ...item })) }
          : {}),
        ...(normalizedPromptRefs.length > 0
          ? { promptReferences: normalizedPromptRefs.map((item) => ({ ...item })) }
          : {}),
        ...(normalizedTargets.length > 0
          ? { coordinationTargets: normalizedTargets.map((item) => ({ ...item })) }
          : {}),
        ...(syntheticText ? { syntheticText: true } : {}),
      },
    },
  });
  return true;
}

export function bindPendingPromptAttachments<M extends AttachmentCarrierMeta>(
  meta: Map<string, M>,
  pendingTurns: Map<string, PendingTurnEntry[]>,
  sessionId: string,
  seq: number,
  submittedText: string,
): { bound?: StoredTurnAttachmentRecord; changed: boolean } {
  const seqKey = String(seq);
  const prev = meta.get(sessionId);
  let bound = prev?.promptAttachments?.[seqKey];
  let changed = false;

  if (!bound) {
    const queue = pendingTurns.get(sessionId);
    if (queue && queue.length > 0) {
      const matchIdx = queue.findIndex((p) => !p.bound && seq > p.afterSeq && p.text === submittedText);
      if (matchIdx >= 0) {
        const matched = queue.splice(matchIdx, 1)[0];
        if (queue.length === 0) pendingTurns.delete(sessionId);
        if (matched) {
          matched.bound = true;
          changed = savePromptAttachmentRecord(
            meta,
            sessionId,
            seq,
            matched.attachments,
            matched.syntheticText,
            matched.sessionMentions,
            matched.promptReferences,
            matched.coordinationTargets,
          );
          bound = meta.get(sessionId)?.promptAttachments?.[seqKey];
        }
      }
    }
  }

  return { ...(bound ? { bound } : {}), changed };
}
