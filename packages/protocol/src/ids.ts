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

export { isRecord } from './pure.ts';

type BrandedIdGuard<Id extends string> = (value: unknown) => value is Id;
type BrandedIdCaster<Id extends string> = (value: string) => Id;

/**
 * Branded-id constructors: the caller vouches the string is that kind of id
 * (it minted it, or read it from a trusted field). The matching guards check
 * only that a value is a non-empty string — runtime cannot tell brands apart.
 */
const brandedIdCaster =
  <Id extends string>(): BrandedIdCaster<Id> =>
  (value: string): Id =>
    value as Id;
const brandedIdGuard =
  <Id extends string>(): BrandedIdGuard<Id> =>
  (value: unknown): value is Id =>
    typeof value === 'string' && value.length > 0;

export const asSessionId = brandedIdCaster<SessionId>();
export const asTurnId = brandedIdCaster<TurnId>();
export const asAdapterId = brandedIdCaster<AdapterId>();
export const asRequestId = brandedIdCaster<RequestId>();
export const asTaskId = brandedIdCaster<TaskId>();
export const asAgentId = brandedIdCaster<AgentId>();

export const isSessionId = brandedIdGuard<SessionId>();
export const isTurnId = brandedIdGuard<TurnId>();
export const isAdapterId = brandedIdGuard<AdapterId>();
export const isRequestId = brandedIdGuard<RequestId>();
export const isTaskId = brandedIdGuard<TaskId>();
export const isAgentId = brandedIdGuard<AgentId>();
