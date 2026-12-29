/**
 * Stable, persistence-compatible fingerprints for idempotent message payloads.
 *
 * Metadata reaches this package through an `unknown` contract. Canonicalization
 * therefore validates JSON values explicitly instead of allowing cycles,
 * BigInts, accessors, or class instances to escape as raw serialization errors.
 */
import { CoordError, type CoordMessage, type SendMessageInput } from '../types.ts';

export type MessagePayload = Pick<
  SendMessageInput,
  'rootId' | 'from' | 'to' | 'kind' | 'body' | 'threadId' | 'replyToId' | 'options' | 'meta'
>;

function invalidMetadata(reason: string): CoordError {
  return new CoordError('INVALID_STATE', `message meta must be stable JSON: ${reason}`);
}

function canonicalArray(value: readonly unknown[], ancestors: Set<object>, path: string): string {
  const items = value.map((item, index) => canonicalValue(item, ancestors, `${path}[${index}]`));
  for (let index = 0; index < value.length; index += 1) {
    if (!Object.hasOwn(value, index)) throw invalidMetadata(`${path}[${index}] is a sparse array entry`);
  }
  return `[${items.join(',')}]`;
}

function canonicalRecord(value: object, ancestors: Set<object>, path: string): string {
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    throw invalidMetadata(`${path} must be a plain object`);
  }
  const entries = Object.keys(value)
    .sort()
    .map(
      (key) =>
        `${JSON.stringify(key)}:${canonicalValue(Reflect.get(value, key), ancestors, `${path}.${key}`)}`,
    );
  return `{${entries.join(',')}}`;
}

function canonicalValue(value: unknown, ancestors: Set<object>, path: string): string {
  if (value === null) return 'null';
  if (typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw invalidMetadata(`${path} is not a finite number`);
    return Object.is(value, -0) ? '0' : String(value);
  }
  if (typeof value !== 'object') throw invalidMetadata(`${path} has unsupported type '${typeof value}'`);
  if (ancestors.has(value)) throw invalidMetadata(`${path} contains a cycle`);

  ancestors.add(value);
  try {
    if (Array.isArray(value)) return canonicalArray(value, ancestors, path);
    return canonicalRecord(value, ancestors, path);
  } catch (error) {
    if (error instanceof CoordError) throw error;
    throw invalidMetadata(`${path} could not be read safely`);
  } finally {
    ancestors.delete(value);
  }
}

/** Build a deterministic fingerprint over exactly the payload persisted for a sent message. */
export function messagePayloadFingerprint(input: MessagePayload | CoordMessage): string {
  const value: Record<string, unknown> = {
    from: input.from,
    to: input.to,
    kind: input.kind,
    body: input.body,
  };
  if (input.rootId !== undefined) value['rootId'] = input.rootId;
  if (input.threadId !== undefined) value['threadId'] = input.threadId;
  if (input.replyToId !== undefined) value['replyToId'] = input.replyToId;
  if (input.options !== undefined && input.options.length > 0) value['options'] = [...input.options];
  if (input.meta !== undefined) value['meta'] = input.meta;
  return canonicalValue(value, new Set<object>(), 'message');
}

/** Reusing a key for another payload is a caller error, never a silent alias. */
export function assertSameMessagePayload(
  existing: CoordMessage,
  input: MessagePayload,
  idempotencyKey: string,
): void {
  if (messagePayloadFingerprint(existing) !== messagePayloadFingerprint(input)) {
    throw new CoordError(
      'INVALID_STATE',
      `idempotencyKey '${idempotencyKey}' was already used for a different message payload`,
    );
  }
}
