/**
 * The view of a live attention request that the inline card actually renders.
 *
 * A raw `AttentionRequest` carries the ask but not the facts the card must gate
 * on (which adapter is behind the session, so what it can deliver) or the result
 * of a previous answer. `AttentionRequestView` is the request plus those two
 * pieces of client-only context — kept as a separate type so the wire type stays
 * exactly core's, and widening `lookup` to return the view does not change the
 * `AttentionSlot` shape the shell consumes.
 */
import type { AttentionRequest } from '../../shared/api.ts';
import type { AnswerFeedback } from './acceptance.ts';
import type { AttentionCapabilities } from './capabilities.ts';

export interface AttentionRequestView extends AttentionRequest {
  /** The adapter's declared attention abilities, when they could be resolved. */
  capabilities?: AttentionCapabilities;
  /** The last acceptance/failure for this request, if it has been answered here. */
  feedback?: AnswerFeedback;
}
