/**
 * Valibot-backed structural guards, decoders, and typed validation errors for
 * persisted rows.
 *
 * Persisted rows are untrusted input shaped like our own types: a torn write,
 * a hand-edited file, or a row from an older schema must be skipped loudly (by
 * the caller) rather than cast into the store and poison later reads. Schemas
 * cover every required field and present optional field of the protocol
 * records they guard; see `store-validators-schemas.ts`.
 */
import { isRecord, type PendingAttention, type Session, type StreamItem } from '@dirijen/protocol';
import * as v from 'valibot';
import { pendingAttentionSchema, sessionRecordSchema, streamItemSchema } from './store-validators-schemas.ts';

type Schema = v.GenericSchema<unknown, unknown> | v.GenericSchema<unknown>;

export interface RecordValidationIssue {
  readonly path: string;
  readonly message: string;
}

/** Typed rejection for malformed persisted rows. */
export class RecordValidationError extends Error {
  readonly code = 'INVALID_RECORD' as const;
  readonly recordKind: string;
  readonly issues: readonly RecordValidationIssue[];

  constructor(recordKind: string, issues: readonly RecordValidationIssue[]) {
    const summary = issues.map((issue) => `${issue.path}: ${issue.message}`).join('; ') || 'invalid record';
    super(`${recordKind} record failed validation: ${summary}`);
    this.name = 'RecordValidationError';
    this.recordKind = recordKind;
    this.issues = issues;
  }
}

export type RecordParseResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: RecordValidationError };

function formatIssuePath(issue: { readonly path?: readonly unknown[] | undefined }): string {
  if (issue.path === undefined || issue.path.length === 0) return '$';
  const parts: string[] = [];
  for (const segment of issue.path) {
    if (typeof segment === 'object' && segment !== null && 'key' in segment) {
      const key = (segment as { key?: unknown }).key;
      if (typeof key === 'string' || typeof key === 'number') parts.push(String(key));
    }
  }
  return parts.length > 0 ? parts.join('.') : '$';
}

interface IssueLike {
  readonly message: string;
  readonly path?: readonly unknown[] | undefined;
  readonly issues?: readonly IssueLike[] | undefined;
}

function flattenIssues(issues: readonly IssueLike[], out: RecordValidationIssue[]): void {
  for (const issue of issues) {
    if (issue.issues !== undefined && issue.issues.length > 0) {
      flattenIssues(issue.issues, out);
      continue;
    }
    out.push({ path: formatIssuePath(issue), message: issue.message });
  }
}

function parseWithSchema<T>(kind: string, schema: Schema, value: unknown): RecordParseResult<T> {
  const parsed = v.safeParse(schema, value);
  if (parsed.success) return { ok: true, value: parsed.output as T };
  const issues: RecordValidationIssue[] = [];
  flattenIssues(parsed.issues as readonly IssueLike[], issues);
  const unique: RecordValidationIssue[] = [];
  const seen = new Set<string>();
  for (const issue of issues) {
    const key = `${issue.path}|${issue.message}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(issue);
  }
  return {
    ok: false,
    error: new RecordValidationError(
      kind,
      unique.length > 0 ? unique : [{ path: '$', message: 'invalid record' }],
    ),
  };
}

export function isSessionRecord(value: unknown): value is Session {
  return v.safeParse(sessionRecordSchema, value).success;
}

export function isStreamItemRecord(value: unknown): value is StreamItem {
  return v.safeParse(streamItemSchema, value).success;
}

export function isPendingAttentionRecord(value: unknown): value is PendingAttention {
  return v.safeParse(pendingAttentionSchema, value).success;
}

function normalizeSessionCandidate(value: unknown): Record<string, unknown> | undefined {
  if (!isRecord(value)) return undefined;
  const candidate: Record<string, unknown> = { ...value };
  delete candidate['handoffFrom'];
  const fill = (key: string, fallback: unknown): void => {
    if (candidate[key] === undefined) candidate[key] = fallback;
  };
  fill('parentSessionId', null);
  fill('nativeId', null);
  fill('forkFrom', null);
  fill('commands', []);
  fill('availableModes', []);
  fill('availableEfforts', []);
  fill('lastSeq', 0);
  fill('pendingAttention', []);
  fill('generation', 0);
  fill('preAuthorized', false);
  fill('onNoAnswer', 'deny');
  fill('preAuthorize', null);
  return candidate;
}

/**
 * Decode a persisted session, supplying defaults for fields added after older
 * records were written; malformed data yields a typed rejection.
 */
export function parseSessionRecord(value: unknown): RecordParseResult<Session> {
  const candidate = normalizeSessionCandidate(value);
  if (candidate === undefined) {
    return {
      ok: false,
      error: new RecordValidationError('session', [{ path: '$', message: 'expected an object' }]),
    };
  }
  return parseWithSchema<Session>('session', sessionRecordSchema, candidate);
}

/** Decode a persisted session, returning undefined when malformed. */
export function decodeSessionRecord(value: unknown): Session | undefined {
  const parsed = parseSessionRecord(value);
  return parsed.ok ? parsed.value : undefined;
}

/** Decode a persisted attention record, defaulting fields added after older records. */
export function parsePendingAttentionRecord(value: unknown): RecordParseResult<PendingAttention> {
  if (!isRecord(value)) {
    return {
      ok: false,
      error: new RecordValidationError('attention', [{ path: '$', message: 'expected an object' }]),
    };
  }
  const request = value['request'];
  const candidate: Record<string, unknown> = { ...value };
  if (isRecord(request) && request['canDefer'] === undefined) {
    candidate['request'] = { ...request, canDefer: false };
  }
  return parseWithSchema<PendingAttention>('attention', pendingAttentionSchema, candidate);
}

/** Decode a persisted attention record, returning undefined when malformed. */
export function decodePendingAttentionRecord(value: unknown): PendingAttention | undefined {
  const parsed = parsePendingAttentionRecord(value);
  return parsed.ok ? parsed.value : undefined;
}

/** Decode a persisted stream item, defaulting agent lineage on legacy log rows. */
export function parseStreamItemRecord(value: unknown): RecordParseResult<StreamItem> {
  if (!isRecord(value)) {
    return {
      ok: false,
      error: new RecordValidationError('stream-item', [{ path: '$', message: 'expected an object' }]),
    };
  }
  const candidate: Record<string, unknown> =
    value['stream'] === 'agent' && value['parentSessionId'] === undefined
      ? { ...value, parentSessionId: null }
      : value;
  return parseWithSchema<StreamItem>('stream-item', streamItemSchema, candidate);
}

/** Decode a persisted stream item, returning undefined when malformed. */
export function decodeStreamItemRecord(value: unknown): StreamItem | undefined {
  const parsed = parseStreamItemRecord(value);
  return parsed.ok ? parsed.value : undefined;
}
