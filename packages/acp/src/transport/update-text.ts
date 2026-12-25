/**
 * Canonical text extraction from ACP `session/update` frames.
 *
 * ACP carries text in two vendor-compatible wraps that wrappers had each copied:
 * bare `content` strings/blocks, nested `{ content: { text } }` blocks, and
 * `rawOutput` (tool output). Keeping the walk here means ACP wrappers agree on
 * what a frame says without importing harness vocabulary.
 */
import { obj, str } from '@dirijen/harness-kit';

/** Every non-empty text carried by an ACP update, in content order. */
export function textsFromAcpUpdate(record: Record<string, unknown>): string[] {
  const texts: string[] = [];
  const push = (value: unknown): void => {
    const text = str(value);
    if (text) texts.push(text);
    const rec = obj(value);
    if (rec) {
      const own = str(rec['text']) ?? str(obj(rec['content'])?.['text']) ?? str(rec['output']);
      if (own) texts.push(own);
    }
  };
  if (Array.isArray(record['content'])) {
    for (const item of record['content']) {
      push(item);
      push(obj(item)?.['content']);
    }
  } else {
    push(record['content']);
  }
  push(record['rawOutput']);
  return texts;
}

/** The extracted texts joined with `separator` (`'\n'`, or `''` for chunk streams). */
export function textFromAcpUpdate(record: Record<string, unknown>, separator = '\n'): string {
  return textsFromAcpUpdate(record).join(separator);
}
