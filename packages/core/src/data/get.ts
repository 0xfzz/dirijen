/**
 * Nested reads without a path DSL.
 *
 * The old manifests used jq-lite path strings (`.message.content[0].text`) that had
 * to be parsed, stringly-typed, and un-debuggable. With the switch to TypeScript a
 * spec reads fields with a plain call:
 *
 *   get(line, 'message', 'content', 0, 'text')
 *
 * Same expressiveness, but type-checked at the call site and trivially testable.
 * Returns `undefined` for any missing link rather than throwing, because harness
 * output is untrusted JSON and a missing field is a normal event.
 */
export function get(root: unknown, ...path: Array<string | number>): unknown {
  let cursor: unknown = root;
  for (const key of path) {
    if (cursor === null || cursor === undefined) return undefined;
    if (typeof key === 'number') {
      if (!Array.isArray(cursor)) return undefined;
      cursor = cursor[key];
    } else {
      if (typeof cursor !== 'object' || Array.isArray(cursor)) return undefined;
      cursor = (cursor as Record<string, unknown>)[key];
    }
  }
  return cursor;
}

/** `get` + "only if it is a non-empty string" — the value of a `set` field. */
export const str = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined;

/** `get` + "only if it is a number". */
export const num = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;

/** Type guard for plain JSON object records (excludes `null` and arrays). */
export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** `get` + "only if it is an object". */
export const obj = (value: unknown): Record<string, unknown> | undefined =>
  isRecord(value) ? value : undefined;
