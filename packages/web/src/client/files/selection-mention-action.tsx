import {
  buildPromptReference,
  MENTION_CONTEXT_ATTRIBUTE,
  MENTION_LABEL_ATTRIBUTE,
  MENTION_OWN_ATTRIBUTE,
} from '@dirijen/web-sdk';
import { useTouchOrCompact } from '@dirijen/web-sdk/client/hooks/use-compact-viewport';
import { defineSurface } from '@dirijen/web-sdk/ui';
import { resolvePortalContainer } from '@dirijen/web-sdk/ui/utils';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { clampFloatingAnchor, type FloatingAnchor } from '@/lib/mention-anchor.ts';
import { clampMentionSnippet } from './code-preview-perf.ts';
import { SelectionMentionBar } from './selection-mention-bar.tsx';
import { SelectionMentionPill } from './selection-mention-pill.tsx';

interface SelectionTarget {
  readonly owner: Element;
  readonly label: string;
  readonly context: string | undefined;
  readonly text: string;
  readonly anchor: FloatingAnchor;
}

interface SelectionMark {
  readonly anchor: Node | null;
  readonly anchorOffset: number;
  readonly focus: Node | null;
  readonly focusOffset: number;
}

interface ShadowSelectionRoot extends ShadowRoot {
  getSelection?: () => Selection | null;
}

const EXCLUDED_MENTION_SELECTORS = `[${MENTION_OWN_ATTRIBUTE}],button,input,textarea,select,[role="search"],.file-viewer-web-toolbar,.pdf-toolbar,[part~="toolbar"]`;

function elementFor(node: Node): Element | null {
  if (node instanceof Element) return node;
  if (typeof ShadowRoot !== 'undefined' && node instanceof ShadowRoot) return node.host;
  return node.parentElement;
}

function parentAcrossShadow(el: Element): Element | null {
  if (el.parentElement !== null) return el.parentElement;
  const root = el.getRootNode();
  if (typeof ShadowRoot !== 'undefined' && root instanceof ShadowRoot) {
    return root.host;
  }
  return null;
}

function closestAcrossShadow(start: Element | null, selector: string): Element | null {
  let current: Element | null = start;
  while (current !== null) {
    if (current.matches(selector)) return current;
    current = parentAcrossShadow(current);
  }
  return null;
}

function collectShadowRoots(root: Element, out: ShadowRoot[]): void {
  if (root.shadowRoot !== null) {
    out.push(root.shadowRoot);
    for (const child of root.shadowRoot.children) {
      collectShadowRoots(child, out);
    }
  }
  for (const child of root.children) {
    collectShadowRoots(child, out);
  }
}

function activeSelectionRange(): Range | null {
  const docSelection = document.getSelection();
  if (docSelection !== null && !docSelection.isCollapsed && docSelection.rangeCount > 0) {
    const range = docSelection.getRangeAt(0);
    const anchorEl = elementFor(range.commonAncestorContainer);
    // In Chromium/WebKit, selecting inside a ShadowRoot often leaves docSelection pointing at the shadow host.
    if (anchorEl?.shadowRoot == null) {
      return range;
    }
  }

  const shadowRoots: ShadowRoot[] = [];
  for (const owner of document.querySelectorAll(`[${MENTION_LABEL_ATTRIBUTE}]`)) {
    collectShadowRoots(owner, shadowRoots);
  }
  for (const sr of shadowRoots) {
    const shadowSel = (sr as ShadowSelectionRoot).getSelection?.();
    if (shadowSel !== null && shadowSel !== undefined && !shadowSel.isCollapsed && shadowSel.rangeCount > 0) {
      return shadowSel.getRangeAt(0);
    }
  }

  if (shadowRoots.length > 0 && docSelection !== null) {
    const composed = docSelection.getComposedRanges?.({ shadowRoots });
    const first = composed?.[0];
    if (first && !first.collapsed) {
      try {
        const range = document.createRange();
        range.setStart(first.startContainer, first.startOffset);
        range.setEnd(first.endContainer, first.endOffset);
        return range;
      } catch {
        // Cross-shadow static range where start/end are in different trees.
      }
    }
  }
  return null;
}

function markOf(range: Range | null): SelectionMark | null {
  if (range === null || range.collapsed) return null;
  return {
    anchor: range.startContainer,
    anchorOffset: range.startOffset,
    focus: range.endContainer,
    focusOffset: range.endOffset,
  };
}

function sameSelectionMark(a: SelectionMark | null, b: SelectionMark | null): boolean {
  if (a === null || b === null) return false;
  return (
    a.anchor === b.anchor &&
    a.anchorOffset === b.anchorOffset &&
    a.focus === b.focus &&
    a.focusOffset === b.focusOffset
  );
}

function selectionTarget(range: Range | null): SelectionTarget | null {
  if (range === null || range.collapsed) return null;
  const text = range.toString();
  if (text.trim() === '') return null;
  const element = elementFor(range.commonAncestorContainer);
  if (element === null) return null;
  if (closestAcrossShadow(element, EXCLUDED_MENTION_SELECTORS) !== null) return null;
  const owner = closestAcrossShadow(element, `[${MENTION_LABEL_ATTRIBUTE}]`);
  if (owner === null) return null;
  const label = owner.getAttribute(MENTION_LABEL_ATTRIBUTE)?.trim() ?? '';
  if (label === '') return null;
  const context = owner.getAttribute(MENTION_CONTEXT_ATTRIBUTE)?.trim() ?? '';
  const rect = range.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) return null;
  const anchor = clampFloatingAnchor(rect, { maxWidth: 320, height: 44 });
  return {
    owner,
    label,
    context: context === '' ? undefined : context,
    text,
    anchor,
  };
}

export const SelectionMentionAction = defineSurface('selection.mentionAction', SelectionMentionActionView);

/**
 * Floating "Mention" pill that appears whenever the user highlights text inside
 * any preview element marked with `data-mention-label`.
 *
 * Portals into the highlighted element's active `<dialog data-modal-root>` (when
 * inside a mobile sheet) or `document.body` so the pill stays visible and interactive
 * above modal top layers.
 */
function SelectionMentionActionView() {
  const isTouchOrCompact = useTouchOrCompact();
  const [target, setTarget] = useState<SelectionTarget | null>(null);
  const dismissed = useRef<SelectionMark | null>(null);
  const pressingPillRef = useRef(false);

  useEffect(() => {
    let frame = 0;
    const schedule = (): void => {
      if (pressingPillRef.current) return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (pressingPillRef.current) return;
        const range = activeSelectionRange();
        const mark = markOf(range);
        if (mark === null) dismissed.current = null;
        if (sameSelectionMark(mark, dismissed.current)) {
          setTarget(null);
          return;
        }
        setTarget(selectionTarget(range));
      });
    };
    const onPointerDown = (event: PointerEvent): void => {
      const node = event.target;
      if (
        node instanceof Element &&
        node.closest(
          '[data-ui="selection-mention"], [data-ui="selection-mention-pill"], [data-ui="selection-mention-bar"]',
        ) !== null
      ) {
        pressingPillRef.current = true;
        return;
      }
      pressingPillRef.current = false;
      dismissed.current = markOf(activeSelectionRange());
      cancelAnimationFrame(frame);
      setTarget(null);
    };
    const onPointerUp = (): void => {
      if (pressingPillRef.current) {
        setTimeout(() => {
          pressingPillRef.current = false;
        }, 0);
        return;
      }
      schedule();
    };
    document.addEventListener('selectionchange', schedule);
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('pointerup', onPointerUp);
    document.addEventListener('pointercancel', onPointerUp);
    document.addEventListener('touchend', schedule, { passive: true });
    document.addEventListener('keyup', schedule);
    window.addEventListener('scroll', schedule, { passive: true, capture: true });
    window.addEventListener('resize', schedule);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener('selectionchange', schedule);
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('pointerup', onPointerUp);
      document.removeEventListener('pointercancel', onPointerUp);
      document.removeEventListener('touchend', schedule);
      document.removeEventListener('keyup', schedule);
      window.removeEventListener('scroll', schedule, { capture: true });
      window.removeEventListener('resize', schedule);
    };
  }, []);

  if (target === null) return null;
  const reference = buildPromptReference({
    kind: 'selection',
    label: target.label,
    context: target.context,
    text: clampMentionSnippet(target.text),
  });
  if (reference === null) return null;

  const dismiss = (): void => {
    dismissed.current = markOf(activeSelectionRange());
    setTarget(null);
  };

  if (isTouchOrCompact) {
    return createPortal(
      <SelectionMentionBar
        reference={reference}
        onClear={dismiss}
        containerDataUi="selection-mention-bar"
        mentionButtonDataUi="selection-mention"
        clearAriaLabel="Dismiss selection mention"
        floating
      />,
      resolvePortalContainer(target.owner) ?? document.body,
    );
  }

  return (
    <SelectionMentionPill
      reference={reference}
      anchor={target.anchor}
      portalTarget={target.owner}
      onClear={dismiss}
      containerDataUi="selection-mention-pill"
      buttonDataUi="selection-mention"
      clearAriaLabel="Dismiss selection mention"
    />
  );
}
