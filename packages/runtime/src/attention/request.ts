/**
 * How an adapter's draft becomes the request core tracks: core assigns the
 * identity, the generation and the clock facts.
 */

import type { AttentionRequest, AttentionRequestDraft } from '@dirijen/protocol';
import { attentionExpiry } from './deadline.ts';

export interface RaiseInput {
  sessionId: string;
  generation: number;
  adapterId: string;
  parentSessionId: string | null;
  /** Built by the adapter; core assigns id, sessionId, generation, createdAt. */
  draft: AttentionRequestDraft;
  /** The wait bound that will apply; stamped as `expiresAt` so a UI can count down. */
  timeoutMs?: number;
}

export function buildAttentionRequest(input: RaiseInput, id: string, createdAt: number): AttentionRequest {
  const expiresAt = attentionExpiry({
    createdAt,
    behaviour: input.draft.behaviour,
    timeoutMs: input.timeoutMs,
    declared: input.draft.expiresAt,
  });
  return {
    ...input.draft,
    id: input.draft.id ?? id,
    sessionId: input.sessionId,
    generation: input.generation,
    createdAt,
    ...(expiresAt !== undefined ? { expiresAt } : {}),
    canDefer: input.draft.canDefer ?? false,
  } as AttentionRequest;
}
