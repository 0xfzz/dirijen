/**
 * Presentation of sequenced user messages and live runtime stream items with
 * stored attachment/prompt-reference metadata.
 */

import type { Message as CoreMessage, Session as CoreSession, StreamItem } from '@dirijen/protocol';
import type { Message as WebMessage, Session as WebSession } from '@dirijen/web-sdk';
import type { StoredTurnAttachmentRecord } from '../state/attachment-correlator.ts';
import type { StoredSessionMeta } from '../state/schemas.ts';
import { mergeMessagePromptReferences, recoverLegacyPromptBlocks } from './decoration.ts';

export function decorateMessages(
  messages: readonly CoreMessage[],
  entry: StoredSessionMeta | undefined,
): WebMessage[] {
  const bySeq = entry?.promptAttachments;
  const legacyTurns = entry?.turnAttachments;

  const turnIdCounts = new Map<string, number>();
  if (legacyTurns) {
    for (const message of messages) {
      if (message.role === 'user' && message.turnId) {
        turnIdCounts.set(message.turnId, (turnIdCounts.get(message.turnId) ?? 0) + 1);
      }
    }
  }

  return messages.map((message) => {
    if (message.role !== 'user') return message;
    const recovery = recoverLegacyPromptBlocks(message.blocks);
    const bySeqInfo = bySeq?.[String(message.seq)];
    // Legacy turnId lookups are skipped whenever a turnId collided across restarts.
    const legacyInfo =
      bySeqInfo === undefined &&
      legacyTurns !== undefined &&
      message.turnId !== undefined &&
      turnIdCounts.get(message.turnId) === 1
        ? legacyTurns[message.turnId]
        : undefined;
    const info = bySeqInfo ?? legacyInfo;
    const recoveredReferences = recovery.references;
    if (!info && recoveredReferences.length === 0) return message;
    const attachments = info?.attachments ?? [];
    const promptReferences = mergeMessagePromptReferences(info?.promptReferences ?? [], recoveredReferences);
    const visibleText = recovery.blocks.some((block) => block.type !== 'text' || block.text.trim() !== '');
    const syntheticText =
      info?.syntheticText === true ||
      (recoveredReferences.length > 0 &&
        !visibleText &&
        (attachments.length > 0 || promptReferences.length > 0));
    return {
      ...message,
      ...(recovery.blocks !== message.blocks ? { blocks: recovery.blocks } : {}),
      ...(attachments.length > 0 ? { attachments } : {}),
      ...(info?.sessionMentions && info.sessionMentions.length > 0
        ? { sessionMentions: info.sessionMentions }
        : {}),
      ...(promptReferences.length > 0 ? { promptReferences } : {}),
      ...(info?.coordinationTargets && info.coordinationTargets.length > 0
        ? { coordinationTargets: info.coordinationTargets }
        : {}),
      ...(syntheticText ? { syntheticText: true } : {}),
    };
  });
}

export interface StreamItemDecorationDeps {
  readonly meta: Map<string, StoredSessionMeta>;
  readonly stateFor: (sessionId: string, rawState: CoreSession['state']) => WebSession['state'];
  readonly resolvePromptAttachmentsForEvent: (
    sessionId: string,
    seq: number,
    submittedText: string,
  ) => { bound?: StoredTurnAttachmentRecord; changed: boolean };
  readonly schedulePersist: () => void;
}

export function decorateStreamItem(item: StreamItem, deps: StreamItemDecorationDeps): StreamItem {
  const { meta, stateFor, resolvePromptAttachmentsForEvent, schedulePersist } = deps;
  if (
    item.stream === 'runtime' &&
    (item.event.type === 'prompt.submitted' || item.event.type === 'steer.sent') &&
    item.sessionId
  ) {
    const { bound: boundTurn, changed: boundChanged } = resolvePromptAttachmentsForEvent(
      item.sessionId,
      item.seq,
      item.event.text,
    );
    let changed = boundChanged;

    if (item.event.type === 'prompt.submitted') {
      const latest = meta.get(item.sessionId);
      if (latest && (!latest.unreadTurn || latest.seen !== false)) {
        meta.set(item.sessionId, { ...latest, seen: false, unreadTurn: true });
        changed = true;
      }
    }
    if (changed) schedulePersist();

    if (
      boundTurn &&
      (boundTurn.attachments.length > 0 ||
        boundTurn.syntheticText ||
        (boundTurn.sessionMentions?.length ?? 0) > 0 ||
        (boundTurn.promptReferences?.length ?? 0) > 0 ||
        (boundTurn.coordinationTargets?.length ?? 0) > 0)
    ) {
      return {
        ...item,
        event: {
          ...item.event,
          ...(boundTurn.attachments.length > 0 ? { attachments: boundTurn.attachments } : {}),
          ...(boundTurn.sessionMentions && boundTurn.sessionMentions.length > 0
            ? { sessionMentions: boundTurn.sessionMentions }
            : {}),
          ...(boundTurn.promptReferences && boundTurn.promptReferences.length > 0
            ? { promptReferences: boundTurn.promptReferences }
            : {}),
          ...(boundTurn.coordinationTargets && boundTurn.coordinationTargets.length > 0
            ? { coordinationTargets: boundTurn.coordinationTargets }
            : {}),
          ...(boundTurn.syntheticText ? { syntheticText: true } : {}),
        } as typeof item.event,
      };
    }
    return item;
  }
  if (item.stream === 'runtime' && item.event.type === 'session.state' && item.sessionId) {
    const nextState = stateFor(item.sessionId, item.event.state);
    if (nextState !== item.event.state) {
      return {
        ...item,
        event: {
          ...item.event,
          state: nextState as typeof item.event.state,
        },
      };
    }
  }
  return item;
}
