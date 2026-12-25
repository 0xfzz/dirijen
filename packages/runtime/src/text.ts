/**
 * Shared pure text/search helpers used by the store index, recall search,
 * digest rendering, transcript projection, and view compilation.
 *
 * One implementation per concept keeps tokenisation, excerpting, and value
 * stringification identical regardless of which path asks for it.
 */
import { isRecord } from '@dirijen/protocol';

export interface StringifyValueOptions {
  /** Replacement for `null`; defaults to the empty string. */
  readonly nullText?: string;
}

/** Stringify any JSON-ish value without throwing on cycles or bigints. */
export function stringifyValue(value: unknown, options: StringifyValueOptions = {}): string {
  if (typeof value === 'string') return value;
  if (value === null) return options.nullText ?? '';
  if (value === undefined) return '';
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
    return String(value);
  }
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

export const EXCERPT_RADIUS = 80;
export const EXCERPT_MAX_CHARS = 220;

/** One search excerpt: ±80 chars around the earliest term hit, whitespace collapsed, capped. */
export function excerptAround(text: string, terms: readonly string[]): string {
  const lower = text.toLowerCase();
  let at = -1;
  let length = 0;
  for (const term of terms) {
    if (term === '') continue;
    const found = lower.indexOf(term.toLowerCase());
    if (found >= 0 && (at === -1 || found < at)) {
      at = found;
      length = term.length;
    }
  }
  const centre = Math.max(at, 0);
  const start = Math.max(0, centre - EXCERPT_RADIUS);
  const end = Math.min(text.length, centre + Math.max(length, EXCERPT_RADIUS) + EXCERPT_RADIUS);
  const collapsed = text.slice(start, end).replace(/\s+/g, ' ').trim().slice(0, EXCERPT_MAX_CHARS).trimEnd();
  return `${start > 0 ? '…' : ''}${collapsed}${end < text.length ? '…' : ''}`;
}

export interface QueryTermOptions {
  /** Minimum term length; defaults to 2. */
  readonly minLength?: number;
  /** Maximum terms returned; defaults to 12. */
  readonly maxTerms?: number;
  /** Lowercase terms; defaults to true. */
  readonly lowercase?: boolean;
}

/** Raw word tokens from arbitrary text (letters, digits, underscore). */
export function extractQueryWords(text: string): string[] {
  return text.match(/[\p{L}\p{N}_]+/gu) ?? [];
}

/** Lowercase, unique, ordered query terms (recall default: length ≥ 2, ≤ 12). */
export function queryTerms(text: string, options: QueryTermOptions = {}): string[] {
  const minLength = options.minLength ?? 2;
  const maxTerms = options.maxTerms ?? 12;
  const lowercase = options.lowercase ?? true;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const word of extractQueryWords(text)) {
    const term = lowercase ? word.toLowerCase() : word;
    if (term.length < minLength || seen.has(term)) continue;
    seen.add(term);
    out.push(term);
    if (out.length >= maxTerms) break;
  }
  return out;
}

/** Query terms plus camelCase/underscore identifier parts (lowercase, unique, ordered). */
export function expandedQueryTerms(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const add = (term: string): void => {
    const normalized = term.toLowerCase();
    if (normalized === '' || seen.has(normalized)) return;
    seen.add(normalized);
    out.push(normalized);
  };
  for (const word of extractQueryWords(text)) {
    add(word);
    const parts = word
      .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
      .split(/[_\s]+/)
      .filter((part) => part !== '');
    if (parts.length > 1) for (const part of parts) add(part);
  }
  return out;
}

/**
 * Terms compiled into a keyword view matcher: prefer terms of length ≥ 2, and
 * fall back to every token when the query contains only single characters.
 */
export function patternQueryTerms(text: string): string[] {
  const words = queryTerms(text, { minLength: 1, maxTerms: Number.MAX_SAFE_INTEGER });
  const useful = words.filter((term) => term.length >= 2);
  return useful.length > 0 ? useful : words;
}

export interface MeaningfulInputOptions {
  /** Whether an empty array counts as meaningful (transcript merge treats it so). */
  readonly emptyArrayIsMeaningful?: boolean;
}

/** Whether a tool input/value carries anything beyond an empty object/array. */
export function hasMeaningfulInput(value: unknown, options: MeaningfulInputOptions = {}): boolean {
  if (value === undefined) return false;
  if (isRecord(value)) return Object.keys(value).length > 0;
  if (Array.isArray(value)) return options.emptyArrayIsMeaningful === true ? true : value.length > 0;
  return true;
}
