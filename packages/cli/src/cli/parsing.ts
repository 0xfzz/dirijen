/**
 * Pure CLI input-parsing and output helpers shared by the CLI commands, the
 * `dirijen agent` commands, and the recall MCP adapter.
 *
 * One owner per grammar: counts, line ranges, JSON flags/values, view requests,
 * positionals, and JSON printing. No host/OS imports.
 */
import {
  ATTENTION_KINDS,
  type AttentionKind,
  errorMessage,
  type SessionViewKind,
  type SessionViewOptions,
} from '@dirijen/protocol';

export const VIEW_KINDS: readonly SessionViewKind[] = ['full', 'brief', 'adaptive', 'transposed'];

export interface PositionalSource {
  positional(index: number): string | undefined;
}

export interface OutputSink {
  out(line: string): void;
}

/** Strict non-negative integer (string flag value or numeric MCP argument). */
export function parseCount(flag: string, value: string | number | undefined): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value === 'number') {
    if (Number.isSafeInteger(value) && value >= 0) return value;
    throw new Error(`--${flag} must be a non-negative integer, got '${value}'`);
  }
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(`--${flag} must be a non-negative integer, got '${value}'`);
  }
  const count = Number(trimmed);
  if (!Number.isSafeInteger(count)) {
    throw new Error(`--${flag} must be a non-negative integer, got '${value}'`);
  }
  return count;
}

export function parseLineRange(
  raw: string | undefined,
  flag = 'lines',
): { start: number; end: number } | undefined {
  if (raw === undefined) return undefined;
  const match = /^\s*(\d+)\s*(?:-\s*(\d+))?\s*$/.exec(raw);
  if (!match) throw new Error(`--${flag} must be a line or range like 10-20 (got '${raw}')`);
  const start = Number(match[1]);
  const end = match[2] !== undefined ? Number(match[2]) : start;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 1 || end < start) {
    throw new Error(`--${flag} must be a positive line range (got '${raw}')`);
  }
  return { start, end };
}

export function parseViewKind(raw: string | undefined, fallback: SessionViewKind): SessionViewKind {
  if (raw === undefined) return fallback;
  if ((VIEW_KINDS as readonly string[]).includes(raw)) return raw as SessionViewKind;
  throw new Error(`--view must be one of: ${VIEW_KINDS.join(', ')} (got '${raw}')`);
}

export function parseAttentionKind(value: string | undefined): AttentionKind | undefined {
  if (value === undefined) return undefined;
  if ((ATTENTION_KINDS as readonly string[]).includes(value)) return value as AttentionKind;
  throw new Error(`unknown attention kind '${value}' (expected: ${ATTENTION_KINDS.join(', ')})`);
}

export interface ViewRequestInput {
  readonly view?: string | undefined;
  readonly grep?: string | undefined;
  readonly query?: string | undefined;
  readonly lines?: string | undefined;
  readonly contextLines?: string | number | undefined;
  readonly cursor?: string | undefined;
  readonly maxTokens?: string | number | undefined;
}

export interface ViewRequestOptions {
  /** View kind used when `view` is omitted (defaults to adaptive with grep/query, else brief). */
  readonly fallbackView?: SessionViewKind;
}

export interface ParsedViewRequest {
  /** True when view/grep/lines/max-tokens (not query alone) were supplied. */
  readonly hasViewFlags: boolean;
  readonly view: SessionViewKind;
  readonly options: SessionViewOptions;
}

/** Parse and validate the shared recall/read/MCP view options in one place. */
export function parseViewRequest(
  input: ViewRequestInput,
  options: ViewRequestOptions = {},
): ParsedViewRequest {
  const contextLines = parseCount('context-lines', input.contextLines);
  const cursor = input.cursor !== undefined && input.cursor.trim() !== '' ? input.cursor.trim() : undefined;
  const hasViewFlags =
    input.view !== undefined ||
    input.grep !== undefined ||
    input.lines !== undefined ||
    contextLines !== undefined ||
    cursor !== undefined ||
    input.maxTokens !== undefined;
  const fallback =
    options.fallbackView ??
    (input.grep !== undefined || (input.query !== undefined && input.query !== '') ? 'adaptive' : 'brief');
  const view = parseViewKind(input.view, fallback);
  const lines = parseLineRange(input.lines);
  const maxTokens = parseCount('max-tokens', input.maxTokens);
  const viewOptions: SessionViewOptions = {
    view,
    ...(input.grep !== undefined ? { grep: input.grep } : {}),
    ...(input.query !== undefined ? { query: input.query } : {}),
    ...(lines !== undefined ? { lines } : {}),
    ...(contextLines !== undefined ? { contextLines } : {}),
    ...(cursor !== undefined ? { cursor } : {}),
    ...(maxTokens !== undefined ? { maxTokens } : {}),
  };
  return { hasViewFlags, view, options: viewOptions };
}

export type JsonParseResult =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly error: string };

/** Parse a JSON value without throwing; callers map failures to their error type. */
export function parseJson(raw: string): JsonParseResult {
  try {
    return { ok: true, value: JSON.parse(raw) };
  } catch (error) {
    return { ok: false, error: errorMessage(error) };
  }
}

export type JsonObjectFlagParse =
  | { readonly ok: true; readonly value: Record<string, unknown> }
  | { readonly ok: false; readonly error: string };

/** Parse a `--flag <json>` value that must be a JSON object. */
export function parseJsonObjectFlagValue(
  raw: string | undefined,
  flag: string,
): JsonObjectFlagParse | undefined {
  if (raw === undefined) return undefined;
  const parsed = parseJson(raw);
  if (!parsed.ok) {
    return { ok: false, error: `--${flag} must be valid JSON object: ${parsed.error}` };
  }
  const value = parsed.value;
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return { ok: false, error: `--${flag} must be a JSON object` };
  }
  return { ok: true, value: value as Record<string, unknown> };
}

export function requiredPositional(source: PositionalSource, index: number, usage: string): string {
  const value = source.positional(index);
  if (!value) throw new Error(`usage: dirijen ${usage}`);
  return value;
}

/** Every positional from `startIndex` on (a query may be several words). */
export function restPositionals(source: PositionalSource, startIndex: number): string[] {
  const words: string[] = [];
  for (
    let index = startIndex, value = source.positional(index);
    value !== undefined;
    index += 1, value = source.positional(index)
  ) {
    words.push(value);
  }
  return words;
}

export function printJson(sink: OutputSink, value: unknown): void {
  sink.out(JSON.stringify(value, null, 2));
}
