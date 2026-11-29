/**
 * Rendering untrusted data as data.
 *
 * Agent output is untrusted (PLAN §8), so nothing here builds HTML: a value is
 * serialized to a string and handed to React as a child, which makes it a text
 * node. There is no `dangerouslySetInnerHTML` anywhere in this package.
 */

/** Stable, readable JSON for an unknown value. Never throws, never trims content. */
export function stringifyUnknown(value: unknown): string {
  if (value === undefined) return '';
  if (typeof value === 'string') return value;
  try {
    const text = JSON.stringify(value, null, 2);
    return text === undefined ? String(value) : text;
  } catch {
    // A value JSON cannot serialize still has to be shown, not dropped.
    return String(value);
  }
}

/** One line for a badge/heading; collapses whitespace and clips very long text. */
export function inlinePreview(value: unknown, limit = 160): string {
  const text = stringifyUnknown(value).replace(/\s+/g, ' ').trim();
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}
