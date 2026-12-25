/**
 * Narrow DOM adapter port for jumping from the inspector to a live attention
 * card mounted in the transcript. Keeping the query behind an injectable port
 * lets non-DOM renderers and tests supply their own focus/document adapter via
 * `OverviewPanel`'s `focusAttention` prop.
 */
import { browserAttentionDocument } from './attention-focus-dom.ts';

export interface AttentionFocusChild {
  focus(options?: { preventScroll?: boolean }): void;
}

export interface AttentionFocusElement {
  scrollIntoView(options: { behavior: 'smooth'; block: 'center' }): void;
  querySelector(selector: string): AttentionFocusChild | null;
}

export interface AttentionFocusDocument {
  querySelector(selector: string): AttentionFocusElement | null;
}

export function attentionRequestSelector(requestId: string): string {
  const escaped =
    typeof CSS !== 'undefined' && typeof CSS.escape === 'function' ? CSS.escape(requestId) : requestId;
  return `[data-attention-id="${escaped}"]`;
}

export function focusAttentionRequestInDom(
  requestId: string,
  doc: AttentionFocusDocument | null = browserAttentionDocument(),
): void {
  if (doc === null) return;
  const element = doc.querySelector(attentionRequestSelector(requestId));
  if (element === null) return;
  element.scrollIntoView({ behavior: 'smooth', block: 'center' });
  const focusable = element.querySelector(
    'button:not([disabled]), textarea:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])',
  );
  focusable?.focus({ preventScroll: true });
}
