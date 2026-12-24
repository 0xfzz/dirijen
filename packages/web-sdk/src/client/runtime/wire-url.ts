/**
 * Pure URL query helpers shared by the browser wire transport and domain APIs.
 *
 * Kept free of the host `URLSearchParams` so the encoding rules can be modeled
 * and tested in environments that provide only standard globals. The output
 * matches the WHATWG `application/x-www-form-urlencoded` serializer used by
 * `URLSearchParams.toString()` for the scalar and repeated list values the wire
 * client emits.
 */

export type QueryScalar = string | number | boolean | undefined;

export type QueryValue = QueryScalar | readonly string[];

export type QueryParams = Readonly<Record<string, QueryValue>>;

/** Encode one query name/value the way `URLSearchParams.toString()` does. */
export function encodeQueryComponent(value: string): string {
  return encodeURIComponent(value)
    .replace(/[!'()~]/g, (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`)
    .replace(/%20/g, '+');
}

/**
 * Serialize query parameters; `undefined` entries are omitted, array entries
 * repeat the key in order, and an empty result returns `''` (no leading `?`).
 */
export function buildQueryString(params: QueryParams): string {
  const pairs: string[] = [];
  for (const [key, raw] of Object.entries(params)) {
    if (raw === undefined) continue;
    const encodedKey = encodeQueryComponent(key);
    if (Array.isArray(raw)) {
      for (const item of raw) {
        pairs.push(`${encodedKey}=${encodeQueryComponent(String(item))}`);
      }
      continue;
    }
    pairs.push(`${encodedKey}=${encodeQueryComponent(String(raw))}`);
  }
  return pairs.length === 0 ? '' : `?${pairs.join('&')}`;
}
