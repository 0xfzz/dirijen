import type { PromptTextSegment } from '@dirijen/web-sdk';

/** Serialize DOM child tree of `contentEditable` back to canonical prompt string + surviving chip ids. */
export function serializeEditorDom(root: Node): { text: string; presentIds: Set<string> } {
  const presentIds = new Set<string>();
  const walk = (node: Node): string => {
    if (node.nodeType === 3) {
      return (node.nodeValue ?? '').replace(/\u200B/g, '');
    }
    if (node.nodeType !== 1) return '';
    const el = node as HTMLElement;
    const mentionToken = el.getAttribute('data-mention-token');
    if (mentionToken !== null) {
      const mentionId = el.getAttribute('data-mention-id');
      if (mentionId) presentIds.add(mentionId);
      return mentionToken;
    }
    if (el.tagName === 'BR') {
      return el.getAttribute('data-trailing-br') === 'true' ? '' : '\n';
    }
    let out = '';
    const children = Array.from(el.childNodes);
    for (let i = 0; i < children.length; i += 1) {
      const child = children[i];
      if (!child) continue;
      if (
        child.nodeType === 1 &&
        ((child as HTMLElement).tagName === 'DIV' || (child as HTMLElement).tagName === 'P') &&
        out !== '' &&
        !out.endsWith('\n')
      ) {
        out += '\n';
      }
      out += walk(child);
    }
    return out;
  };
  return { text: walk(root), presentIds };
}

function nodeSerializedLength(node: Node): number {
  if (node.nodeType === 3) return (node.nodeValue ?? '').replace(/\u200B/g, '').length;
  if (node.nodeType !== 1) return 0;
  const el = node as HTMLElement;
  const token = el.getAttribute('data-mention-token');
  if (token !== null) return token.length;
  if (el.tagName === 'BR') return el.getAttribute('data-trailing-br') === 'true' ? 0 : 1;
  return serializeEditorDom(el).text.length;
}

/** Map a DOM `(node, offset)` inside `root` into a character offset in the serialized text. */
export function charOffsetFromDomPoint(root: HTMLElement, targetNode: Node, targetOffset: number): number {
  if (targetNode === root) {
    let total = 0;
    const count = Math.min(targetOffset, root.childNodes.length);
    for (let i = 0; i < count; i += 1) {
      const child = root.childNodes[i];
      if (child) total += nodeSerializedLength(child);
    }
    return total;
  }

  let running = 0;
  const walk = (container: Node): number | null => {
    for (const child of Array.from(container.childNodes)) {
      if (child === targetNode) {
        if (child.nodeType === 3) {
          const slice = (child.nodeValue ?? '').slice(0, targetOffset).replace(/\u200B/g, '');
          return running + slice.length;
        }
        if (child.nodeType === 1) {
          const el = child as HTMLElement;
          const token = el.getAttribute('data-mention-token');
          if (token !== null) return running + (targetOffset > 0 ? token.length : 0);
        }
        return running;
      }
      if (child.nodeType === 1) {
        const el = child as HTMLElement;
        if (el.getAttribute('data-mention-token') !== null) {
          if (el.contains(targetNode)) {
            return running + (el.getAttribute('data-mention-token') ?? '').length;
          }
          running += (el.getAttribute('data-mention-token') ?? '').length;
          continue;
        }
      }
      if (child.contains(targetNode)) {
        const found = walk(child);
        if (found !== null) return found;
      }
      running += nodeSerializedLength(child);
    }
    return null;
  };
  return walk(root) ?? serializeEditorDom(root).text.length;
}

export function domPointForCharOffset(root: HTMLElement, charOffset: number): { node: Node; offset: number } {
  const safeOffset = Math.max(0, charOffset);
  let remaining = safeOffset;
  const children = Array.from(root.childNodes);
  for (let i = 0; i < children.length; i += 1) {
    const child = children[i];
    if (!child) continue;
    if (child.nodeType === 3) {
      const len = (child.nodeValue ?? '').length;
      if (remaining <= len) return { node: child, offset: remaining };
      remaining -= len;
      continue;
    }
    if (child.nodeType === 1) {
      const el = child as HTMLElement;
      if (el.getAttribute('data-trailing-br') === 'true') continue;
      const len = nodeSerializedLength(el);
      if (remaining === 0) return { node: root, offset: i };
      if (remaining <= len) return { node: root, offset: i + 1 };
      remaining -= len;
    }
  }
  const trailingCount = children.filter(
    (c) => c.nodeType === 1 && (c as HTMLElement).getAttribute('data-trailing-br') === 'true',
  ).length;
  return { node: root, offset: Math.max(0, children.length - trailingCount) };
}

export function setDomSelectionRange(root: HTMLElement, start: number, end = start): void {
  const sel = root.ownerDocument.defaultView?.getSelection() ?? document.getSelection();
  if (!sel) return;
  const anchor = domPointForCharOffset(root, start);
  const focus = end === start ? anchor : domPointForCharOffset(root, end);
  try {
    const range = root.ownerDocument.createRange();
    range.setStart(anchor.node, anchor.offset);
    range.setEnd(focus.node, focus.offset);
    sel.removeAllRanges();
    sel.addRange(range);
  } catch {
    // Selection can fail cleanly on detached DOM nodes during teardown.
  }
}

export function domChildrenMatchSegments(
  root: HTMLElement,
  text: string,
  segments: readonly PromptTextSegment[],
): boolean {
  const serialized = serializeEditorDom(root);
  if (serialized.text !== text) return false;
  const mentionSegments = segments.filter(
    (seg): seg is Extract<PromptTextSegment, { kind: 'reference' }> => seg.kind === 'reference',
  );
  const hostSpans = Array.from(root.querySelectorAll<HTMLElement>('[data-mention-id]'));
  if (hostSpans.length !== mentionSegments.length) return false;
  for (let i = 0; i < mentionSegments.length; i += 1) {
    const seg = mentionSegments[i];
    const span = hostSpans[i];
    if (!seg || !span) return false;
    if (
      span.getAttribute('data-mention-id') !== seg.reference.id ||
      span.getAttribute('data-mention-token') !== seg.rawToken
    ) {
      return false;
    }
  }
  return true;
}
