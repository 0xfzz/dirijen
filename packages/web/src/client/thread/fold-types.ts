/**
 * Types and helpers shared by the client live transcript fold.
 */
import type { Block, Message, StreamItem } from '@dirijen/web-sdk';

type AgentItem = Extract<StreamItem, { stream: 'agent' }>;
export type AgentEvent = AgentItem['event'];
export type RuntimeEvent = Extract<StreamItem, { stream: 'runtime' }>['event'];

export interface Where {
  seq: number;
  at: number;
  sessionId: string;
  turnId?: string | undefined;
  agentId?: string | undefined;
}

export type AnyBlock = Block | { type: string; [key: string]: unknown };

export function cloneMessageShell(message: Message): Message {
  return {
    ...message,
    blocks: message.blocks.slice(),
    ...(message.attachments ? { attachments: message.attachments.slice() } : {}),
    ...(message.sessionMentions ? { sessionMentions: message.sessionMentions.slice() } : {}),
    ...(message.promptReferences ? { promptReferences: message.promptReferences.slice() } : {}),
    ...(message.coordinationTargets ? { coordinationTargets: message.coordinationTargets.slice() } : {}),
  };
}

export interface Folder {
  /** The current working transcript. A fresh array each call, so React re-renders. */
  messages(): Message[];
  /** Retrieve accumulated state for a registered plugin thread event folder. */
  folderState(folderId: string): unknown;
  /** Fold one stream item. Items at or below the seed watermark must not be passed. */
  apply(item: StreamItem): void;
  /**
   * Fold a batch of stream items in order, as one frame.
   *
   * Equivalent to calling `apply` on each item in sequence, except the
   * copy-on-write shell clone is taken at most once per message per batch:
   * the shared `dirty` set is only reset by `messages()`, so every item in
   * the batch mutates the same cloned shell instead of re-cloning it.
   * Items at or below the seed watermark must not be passed (the caller
   * filters by its watermark, exactly as for `apply`).
   */
  applyBatch(items: readonly StreamItem[]): void;
  /**
   * Append a locally-echoed user message for an optimistic prompt submit
   * (remote-first: the bubble paints next frame, zero RTT). Returns its
   * local id (`local_<n>`). Reconciled away by the matching
   * `prompt.submitted`/`steer.sent` fold; discarded explicitly on failure.
   *
   * `clientRequestId` is the correlation id sent with the prompt: the fold
   * drops this bubble when the server echoes the same id, regardless of any
   * server text transform (attachment-only synthetic text, session-reference
   * digests, hook rewrites) that makes the submitted text differ.
   */
  appendLocalUserMessage(
    sessionId: string,
    text: string,
    attachments?: Message['attachments'],
    clientRequestId?: string,
    meta?: {
      readonly displayText?: string | undefined;
      readonly sessionMentions?: readonly NonNullable<Message['sessionMentions']>[number][] | undefined;
      readonly promptReferences?: readonly NonNullable<Message['promptReferences']>[number][] | undefined;
      readonly syntheticText?: boolean | undefined;
    },
  ): string;
  /** Remove a message appended by {@link appendLocalUserMessage}. */
  discardLocalMessage(id: string): boolean;
}

export function userTextOf(message: Message): string {
  const texts: string[] = [];
  for (const block of message.blocks) {
    if (block.type === 'text') texts.push(block.text);
  }
  return texts.join('\n');
}

/** Anchor comparison form: outer whitespace (a trailing newline is not a different prompt). */
export const anchorForm = (message: Message): string => userTextOf(message).trim();
