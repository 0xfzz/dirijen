/**
 * DIRECT — exercises `packages/runtime/src/store/attention.ts`
 * (`putAttentionInMemory`).
 *
 * State: request id (`r1|r2`), an existing in-memory request (`none|r1|r2`),
 * and whether the SQL upsert statement is available.
 * Bounds: two ids, 2×2 existing/upsert combinations.
 * Properties: the map contains the latest record; unrelated entries survive;
 * an upsert statement receives `(requestId, sessionId, serializedRecord)` once
 * and is optional when the DB is closed/read-only.
 * Exclusions: SQLite statement failure behavior, persistence order in the
 * store lifecycle (`store.tla.ts`).
 * @covers packages/runtime/src/store/attention.ts
 */
import type { PendingAttention } from '@dirijen/protocol';
import { putAttentionInMemory } from '../src/store/attention.ts';

type ReqId = 'r1' | 'r2';
type Prior = 'none' | 'r1' | 'r2';

let requestId: ReqId = 'r1';
let prior: Prior = 'none';
let upsertAvailable: 0 | 1 = 0;

export const chooseRequest = (id: ReqId, existing: Prior, upsert: 0 | 1) => {
  requestId = id;
  prior = existing;
  upsertAvailable = upsert;
};

const recordOf = (id: string): PendingAttention =>
  ({
    request: {
      id,
      sessionId: 's1',
      generation: 1,
      kind: 'permission',
      title: `title-${id}`,
      createdAt: 0,
      canDefer: false,
    },
    phase: 'pending',
  }) as unknown as PendingAttention;

export const attentionPutUpdatesMapAndUpsertArgs = () => {
  const map = new Map<string, PendingAttention>();
  if (prior !== 'none') map.set(prior, recordOf(prior));
  const calls: unknown[][] = [];
  const stmt =
    upsertAvailable === 1
      ? {
          run: (...args: unknown[]) => {
            calls.push(args);
          },
        }
      : null;
  const record = recordOf(requestId);
  putAttentionInMemory(map as unknown as Map<string, PendingAttention>, record, stmt as never);
  const expectedSize = prior !== 'none' && prior !== requestId ? 2 : 1;
  const stored = map.get(requestId);
  const argsOk =
    upsertAvailable === 0
      ? calls.length === 0
      : calls.length === 1 &&
        calls[0]?.[0] === requestId &&
        calls[0]?.[1] === 's1' &&
        calls[0]?.[2] === JSON.stringify(record);
  return map.size === expectedSize && stored?.request.title === `title-${requestId}` && argsOk;
};
