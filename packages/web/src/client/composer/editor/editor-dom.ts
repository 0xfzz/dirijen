import type { PromptTextSegment } from '@dirijen/web-sdk';

/**
 * A browser keeps a last `<br>` in a block it has emptied so the caret has a line.
 * It draws nothing, so it is not a newline the user typed.
 */
function isPlaceholderBreak(el: HTMLElement): boolean {
  return el.getAttribute('data-trailing-br') === 'true' || el.parentNode?.lastChild === el;
}

/** Characters that would fuse with a token and stop it being recognised. */
const GLUES_BEFORE = /[\w@]$/;
const GLUES_AFTER = /^[\w:@-]/;

const isChip = (node: Node | null): boolean =>
  node !== null && node.nodeType === 1 && (node as HTMLElement).hasAttribute('data-mention-token');

/** The nearest sibling that holds something; browsers leave empty text nodes behind. */
function neighbour(node: Node, side: 'previousSibling' | 'nextSibling'): Node | null {
  let found = node[side];
  while (found !== null && found.nodeType === 3 && found.nodeValue === '') found = found[side];
  return found;
}

/**
 * Put a space wherever typing or deleting left text touching a chip, which would
 * otherwise turn the chip back into raw `@token` text. Edits the text nodes in
 * place, so the browser keeps the caret where the user is typing.
 */
export function keepChipsApart(root: HTMLElement): void {
  for (const chip of Array.from(root.querySelectorAll<HTMLElement>('[data-mention-token]'))) {
    const before = neighbour(chip, 'previousSibling');
    const after = neighbour(chip, 'nextSibling');
    if (before?.nodeType === 3 && GLUES_BEFORE.test(before.nodeValue ?? '')) {
      (before as Text).appendData(' ');
    }
    if (isChip(after)) chip.after(' ');
    else if (after?.nodeType === 3 && GLUES_AFTER.test(after.nodeValue ?? ''))
      (after as Text).insertData(0, ' ');
  }
}

/**
 * Replace `[start, end)` with `chunk` (a paste, a newline, a cut), spacing it from
 * any chip it would otherwise touch.
 */
export function spliceBesideChips(
  text: string,
  segments: readonly PromptTextSegment[],
  { start, end }: { readonly start: number; readonly end: number },
  chunk: string,
): { text: string; caret: number } {
  const head = text.slice(0, start);
  const tail = text.slice(end);
  const chipBefore = segments.some((seg) => seg.kind === 'reference' && seg.end === start);
  const chipAfter = segments.some((seg) => seg.kind === 'reference' && seg.start === end);
  const lead = chipBefore && GLUES_AFTER.test(`${chunk}${tail}`) ? ' ' : '';
  const trail = chipAfter && GLUES_BEFORE.test(`${head}${lead}${chunk}`) ? ' ' : '';
  return { text: `${head}${lead}${chunk}${trail}${tail}`, caret: start + lead.length + chunk.length };
}

/** Where `caret` belongs after the text changed around it: it stays with its neighbours. */
export function carryCaret(before: string, after: string, caret: number): number {
  const shortest = Math.min(before.length, after.length);
  let head = 0;
  while (head < shortest && before[head] === after[head]) head += 1;
  if (caret <= head) return caret;
  let tail = 0;
  while (tail < shortest - head && before[before.length - 1 - tail] === after[after.length - 1 - tail])
    tail += 1;
  if (caret >= before.length - tail) return caret + after.length - before.length;
  return Math.min(caret, after.length - tail);
}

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
    if (el.tagName === 'BR') return isPlaceholderBreak(el) ? '' : '\n';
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
  if (el.tagName === 'BR') return isPlaceholderBreak(el) ? 0 : 1;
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
