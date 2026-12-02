import { At } from '@phosphor-icons/react';
import { type CSSProperties, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useToast } from '@/components/toast-provider.tsx';
import { Button } from '@/components/ui/button.tsx';
import { mentionInComposer } from '@/lib/composer-mention.ts';
import { clampFloatingAnchor } from '@/lib/mention-anchor.ts';
import { resolvePortalContainer } from '@/lib/utils.ts';
import {
  buildPromptReference,
  MENTION_CONTEXT_ATTRIBUTE,
  MENTION_LABEL_ATTRIBUTE,
  MENTION_OWN_ATTRIBUTE,
} from '../../shared/prompt-reference.ts';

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

function elementFor(node: Node): Element | null {
  if (node instanceof Element) return node;
  return node.parentElement;
}

function markOf(selection: Selection | null): SelectionMark | null {
  if (selection === null || selection.isCollapsed || selection.rangeCount === 0) return null;
  return {
    anchor: selection.anchorNode,
    anchorOffset: selection.anchorOffset,
    focus: selection.focusNode,
    focusOffset: selection.focusOffset,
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

function selectionTarget(selection: Selection | null): SelectionTarget | null {
  if (selection === null || selection.isCollapsed || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  const text = range.toString();
  if (text.trim() === '') return null;
  const element = elementFor(range.commonAncestorContainer);
  if (element === null) return null;
  if (element.closest(`[${MENTION_OWN_ATTRIBUTE}]`) !== null) return null;
  const owner = element.closest(`[${MENTION_LABEL_ATTRIBUTE}]`);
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
        const selection = document.getSelection();
        const mark = markOf(selection);
        if (mark === null) dismissed.current = null;
        if (sameSelectionMark(mark, dismissed.current)) {
          setTarget(null);
          return;
        }
        setTarget(selectionTarget(selection));
      });
    };
    const onPointerDown = (event: PointerEvent): void => {
      const node = event.target;
      if (node instanceof Element && node.closest('[data-ui="selection-mention"]') !== null) {
        pressingPillRef.current = true;
        return;
      }
      pressingPillRef.current = false;
      dismissed.current = markOf(document.getSelection());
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
    window.addEventListener('scroll', schedule, { passive: true, capture: true });
    window.addEventListener('resize', schedule);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener('selectionchange', schedule);
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('pointerup', onPointerUp);
      document.removeEventListener('pointercancel', onPointerUp);
      window.removeEventListener('scroll', schedule, { capture: true });
      window.removeEventListener('resize', schedule);
    };
  }, []);

  if (target === null) return null;
  const reference = buildPromptReference({
    kind: 'selection',
    label: target.label,
    context: target.context,
    text: target.text,
  });
  if (reference === null) return null;

  return createPortal(
    <Button
      type="button"
      variant="default"
      size="sm"
      className="fixed top-(--mention-top) left-(--mention-left) z-(--z-popover) max-w-[calc(100vw-24px)] gap-1.5 rounded-full shadow-raised touch-or-compact:min-h-8"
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
        dismissed.current = markOf(document.getSelection());
        mentionInComposer(reference);
        toast.push(`Added ${reference.name} to prompt`, 'info');
        setTarget(null);
      }}
      data-ui="selection-mention"
    >
      <At size={13} weight="bold" aria-hidden="true" />
      <span className="max-w-48 truncate">Mention {shortMentionLabel(target.label)}</span>
    </Button>,
    resolvePortalContainer(target.owner),
  );
}
