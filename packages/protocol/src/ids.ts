/**
 * Structural type guards for values parsed back from durable storage.
 *
 * Persisted rows are untrusted input shaped like our own types: a torn write,
 * a hand-edited file, or a row from an older schema must be skipped loudly
 * (by the caller) rather than cast into the store and poison later reads.
 * These guards are deliberately shallow — they check the fields identity and
 * routing depend on, not every nested field.
 */

import type { AdapterId, AgentId, RequestId, SessionId, TaskId, TurnId } from './contract/api.ts';

/**
 * Branded-id constructors: the caller vouches the string is that kind of id
 * (it minted it, or read it from a trusted field). The matching guards check
 * only that a value is a non-empty string — runtime cannot tell brands apart.
 */
export function asSessionId(value: string): SessionId {
  return value as SessionId;
}
export function asTurnId(value: string): TurnId {
  return value as TurnId;
}
export function asAdapterId(value: string): AdapterId {
  return value as AdapterId;
}
export function asRequestId(value: string): RequestId {
  return value as RequestId;
}
export function asTaskId(value: string): TaskId {
  return value as TaskId;
}
export function asAgentId(value: string): AgentId {
  return value as AgentId;
}

export function isSessionId(value: unknown): value is SessionId {
  return typeof value === 'string' && value.length > 0;
}
export function isTurnId(value: unknown): value is TurnId {
  return typeof value === 'string' && value.length > 0;
}
export function isAdapterId(value: unknown): value is AdapterId {
  return typeof value === 'string' && value.length > 0;
}
export function isRequestId(value: unknown): value is RequestId {
  return typeof value === 'string' && value.length > 0;
}
export function isTaskId(value: unknown): value is TaskId {
  return typeof value === 'string' && value.length > 0;
}
export function isAgentId(value: unknown): value is AgentId {
  return typeof value === 'string' && value.length > 0;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
