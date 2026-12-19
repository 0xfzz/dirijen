import {
  buildPromptReference,
  MENTION_CONTEXT_ATTRIBUTE,
  MENTION_LABEL_ATTRIBUTE,
  MENTION_OWN_ATTRIBUTE,
} from '@dirijen/web-sdk';
import { useTouchOrCompact } from '@dirijen/web-sdk/client/hooks/use-compact-viewport';
import { Button, useToast } from '@dirijen/web-sdk/ui';
import { resolvePortalContainer } from '@dirijen/web-sdk/ui/utils';
import { At } from '@phosphor-icons/react';
import { type CSSProperties, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { mentionInComposer } from '@/lib/composer-mention.ts';
import { clampFloatingAnchor } from '@/lib/mention-anchor.ts';
import { clampMentionSnippet } from './code-preview-perf.ts';

interface SelectionTarget {
  readonly owner: Element;
  readonly label: string;
  readonly context: string | undefined;
  readonly text: string;
  readonly top: number;
  readonly left: number;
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

function shortMentionLabel(label: string): string {
  const parts = label.split(/[\\/]/).filter((part) => part !== '');
  return parts[parts.length - 1] ?? label;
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
  const { top, left } = clampFloatingAnchor(rect, { maxWidth: 208, height: 44 });
  return {
    owner,
    label,
    context: context === '' ? undefined : context,
    text,
    top,
    left,
  };
}

/**
 * Floating "Mention" pill that appears whenever the user highlights text inside
 * any preview element marked with `data-mention-label`.
 *
 * Portals into the highlighted element's active `<dialog data-modal-root>` (when
 * inside a mobile sheet) or `document.body` so the pill stays visible and interactive
 * above modal top layers.
 */
export function SelectionMentionAction() {
  const isTouchOrCompact = useTouchOrCompact();
  const toast = useToast();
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
        node.closest('[data-ui="selection-mention"], [data-ui="selection-mention-bar"]') !== null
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

  return createPortal(
    isTouchOrCompact ? (
      <div
        data-ui="selection-mention-bar"
        className="fixed inset-x-3 bottom-[max(0.75rem,env(safe-area-inset-bottom))] z-(--z-popover) flex items-center justify-between gap-2 rounded-xl border border-border bg-popover/95 px-3 py-2 text-popover-foreground shadow-elev-3 backdrop-blur-md"
      >
        <span className="min-w-0 truncate text-ui-xs text-muted-foreground">
          {shortMentionLabel(target.label)}
        </span>
        <div className="flex shrink-0 items-center gap-1.5">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onPointerDown={(event) => {
              pressingPillRef.current = true;
              event.preventDefault();
            }}
            onClick={() => {
              pressingPillRef.current = false;
              dismissed.current = markOf(activeSelectionRange());
              setTarget(null);
            }}
          >
            Dismiss
          </Button>
          <Button
            type="button"
            variant="default"
            size="sm"
            data-ui="selection-mention"
            className="gap-1.5"
            title={`Mention ${reference.detail}`}
            onPointerDown={(event) => {
              pressingPillRef.current = true;
              event.preventDefault();
            }}
            onMouseDown={(event) => {
              event.preventDefault();
            }}
            onClick={() => {
              pressingPillRef.current = false;
              dismissed.current = markOf(activeSelectionRange());
              mentionInComposer(reference);
              toast.push(`Added ${reference.name} to prompt`, 'info');
              setTarget(null);
            }}
          >
            <At size={13} aria-hidden="true" />
            <span>Mention</span>
          </Button>
        </div>
      </div>
    ) : (
      <Button
        type="button"
        variant="default"
        size="sm"
        className="fixed top-(--mention-top) left-(--mention-left) z-(--z-popover) max-w-[calc(100vw-24px)] gap-1.5 rounded-full shadow-elev-2"
        style={
          {
            '--mention-top': `${target.top}px`,
            '--mention-left': `${target.left}px`,
          } as CSSProperties
        }
        title={`Mention ${reference.detail}`}
        onPointerDown={(event) => {
          pressingPillRef.current = true;
          event.preventDefault();
        }}
        onMouseDown={(event) => {
          event.preventDefault();
        }}
        onClick={() => {
          pressingPillRef.current = false;
          dismissed.current = markOf(activeSelectionRange());
          mentionInComposer(reference);
          toast.push(`Added ${reference.name} to prompt`, 'info');
          setTarget(null);
        }}
        data-ui="selection-mention"
      >
        <At size={13} aria-hidden="true" />
        <span className="max-w-48 truncate">Mention {shortMentionLabel(target.label)}</span>
      </Button>
    ),
    resolvePortalContainer(target.owner),
  );
}
