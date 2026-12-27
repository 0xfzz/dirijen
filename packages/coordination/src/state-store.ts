/**
 * P10 — Run Store (Scoped Blackboard & Optimistic CAS).
 *
 * Root-scoped durable key-value/JSON store with monotonic per-key version
 * numbers, optimistic Compare-And-Swap (`expectedVersion`), size caps, and
 * compact journal notifications (`state.updated` / `state.deleted`).
 */

import { errorMessage } from '@dirijen/protocol';
import type { JournalService } from './journal.ts';
import {
  type RecipeGuidanceLookup,
  type RecipeGuidanceLookupForCwd,
  resolveRecipeLookup,
  validateRecipeStatePut,
} from './recipes/guidance.ts';
import { assertRecipeStateDeleteAllowed, emitRecipeStepEvent } from './recipes/run-guardrails.ts';
import type { CoordStore } from './store.ts';
import {
  CoordError,
  type CoordHooksPort,
  type CoordStateEntry,
  type ParticipantId,
  type StateStorePort,
} from './types.ts';

export const MAX_STATE_KEY_LENGTH = 256;
export const MAX_STATE_VALUE_BYTES = 256 * 1024;
export const MAX_STATE_ENTRIES_PER_ROOT = 1000;

export interface StateStoreOptions {
  readonly store: CoordStore;
  readonly journal: JournalService;
  readonly hooks?: CoordHooksPort;
  readonly now?: () => number;
  /** Tier-aware recipe lookup (or cwd resolver) for custom recipe state guardrails. */
  readonly recipes?: RecipeGuidanceLookup | RecipeGuidanceLookupForCwd;
  /** Max UTF-16 key length (default 256). */
  readonly maxKeyLength?: number;
  /** Max serialized value bytes (default 256 KiB). */
  readonly maxValueBytes?: number;
  /** Max entries per run root (default 1000). */
  readonly maxEntriesPerRoot?: number;
}

interface ResolvedStateLimits {
  readonly maxKeyLength: number;
  readonly maxValueBytes: number;
  readonly maxEntriesPerRoot: number;
}

function resolveStateLimits(opts: StateStoreOptions): ResolvedStateLimits {
  return {
    maxKeyLength: Math.max(1, Math.floor(opts.maxKeyLength ?? MAX_STATE_KEY_LENGTH)),
    maxValueBytes: Math.max(1, Math.floor(opts.maxValueBytes ?? MAX_STATE_VALUE_BYTES)),
    maxEntriesPerRoot: Math.max(1, Math.floor(opts.maxEntriesPerRoot ?? MAX_STATE_ENTRIES_PER_ROOT)),
  };
}

function assertValidKey(key: string, limits: ResolvedStateLimits): string {
  const trimmed = key.trim();
  if (trimmed === '' || trimmed.length > limits.maxKeyLength) {
    throw new CoordError('INVALID_STATE', `state key must be 1..${limits.maxKeyLength} characters`);
  }
  if (/[\0\r\n]/.test(trimmed)) {
    throw new CoordError('INVALID_STATE', 'state key must not contain control characters');
  }
  return trimmed;
}

function serializeValue(value: unknown, limits: ResolvedStateLimits): string {
  let encoded: string;
  try {
    encoded = JSON.stringify(value === undefined ? null : value);
  } catch (error) {
    throw new CoordError('INVALID_STATE', `state value must be JSON-serializable: ${errorMessage(error)}`);
  }
  if (encoded === undefined) encoded = 'null';
  if (encoded.includes('\0')) {
    throw new CoordError('INVALID_STATE', 'state value must not contain NUL bytes');
  }
  if (Buffer.byteLength(encoded, 'utf8') > limits.maxValueBytes) {
    throw new CoordError('CAP_EXCEEDED', `state value exceeds ${limits.maxValueBytes} bytes`);
  }
  return encoded;
}

function assertRecipeStatePut(
  store: CoordStore,
  rootId: ParticipantId,
  key: string,
  value: unknown,
  lookup: RecipeGuidanceLookup | undefined,
): void {
  const run = typeof store.getRun === 'function' ? store.getRun(rootId) : null;
  const existingState = store.getStateEntry(rootId, key);
  validateRecipeStatePut({
    rootId,
    key,
    value,
    ...(existingState !== null ? { existingValue: existingState.value } : {}),
    ...(run?.meta !== undefined ? { runMeta: run.meta } : {}),
    ...(run?.kind !== undefined ? { runKind: run.kind } : {}),
    ...(run?.state !== undefined ? { runState: run.state } : {}),
    ...(lookup !== undefined ? { lookup } : {}),
  });
}

export function createStateStore(opts: StateStoreOptions): StateStorePort {
  const { store, journal, hooks } = opts;
  const now = opts.now ?? (() => Date.now());
  const limits = resolveStateLimits(opts);
  const lookup = opts.recipes;

  const get: StateStorePort['get'] = async (rootId: ParticipantId, key: string) => {
    const validKey = assertValidKey(key, limits);
    return store.getStateEntry(rootId, validKey);
  };

  const put: StateStorePort['put'] = async (
    rootId: ParticipantId,
    key: string,
    value: unknown,
    putOpts = {},
  ): Promise<CoordStateEntry> => {
    const validKey = assertValidKey(key, limits);
    const valueJson = serializeValue(value, limits);
    const normalizedValue = JSON.parse(valueJson) as unknown;
    assertRecipeStatePut(
      store,
      rootId,
      validKey,
      normalizedValue,
      resolveRecipeLookup(
        lookup,
        typeof store.getRun === 'function' ? (store.getRun(rootId)?.cwd ?? '') : '',
      ),
    );
    if (
      putOpts.expectedVersion !== undefined &&
      (!Number.isInteger(putOpts.expectedVersion) || putOpts.expectedVersion < 0)
    ) {
      throw new CoordError('INVALID_STATE', 'expectedVersion must be a non-negative integer');
    }

    const updatedBy = putOpts.updatedBy?.trim() || `agent:${rootId}`;
    if (hooks?.beforeStateWrite !== undefined) {
      const decision = await hooks.beforeStateWrite({
        rootId,
        key: validKey,
        value: normalizedValue,
        updatedBy,
        ...(putOpts.expectedVersion !== undefined ? { expectedVersion: putOpts.expectedVersion } : {}),
      });
      if (decision?.cancel === true) {
        throw new CoordError('UNAUTHORISED', decision.reason ?? 'state write rejected by hook');
      }
    }
    const outcome = store.transaction(() => {
      const existing = store.getStateEntry(rootId, validKey);
      if (existing === null && store.countStateEntriesByRoot(rootId) >= limits.maxEntriesPerRoot) {
        throw new CoordError(
          'CAP_EXCEEDED',
          `run '${rootId}' reached max state entries (${limits.maxEntriesPerRoot})`,
        );
      }
      return store.putStateEntry({
        rootId,
        key: validKey,
        valueJson,
        value: normalizedValue,
        ...(putOpts.expectedVersion !== undefined ? { expectedVersion: putOpts.expectedVersion } : {}),
        updatedBy,
        updatedAt: now(),
      });
    });

    if (outcome.status === 'conflict') {
      throw new CoordError(
        'VERSION_CONFLICT',
        `state conflict for '${validKey}': expected version ${putOpts.expectedVersion}, found ${outcome.entry.version}`,
      );
    }

    await journal.append({
      type: 'state.updated',
      rootId,
      subjectId: validKey,
      data: { key: validKey, version: outcome.entry.version, updatedBy },
    });
    await emitRecipeStepEvent(journal, rootId, validKey, normalizedValue, outcome.entry.version);
    await hooks?.afterStateWrite?.({ entry: outcome.entry });
    return outcome.entry;
  };

  const list: StateStorePort['list'] = async (rootId, listOpts = {}) =>
    store.listStateEntries(rootId, listOpts);
  const del: StateStorePort['delete'] = async (rootId: ParticipantId, key: string, delOpts = {}) => {
    const validKey = assertValidKey(key, limits);
    assertRecipeStateDeleteAllowed(store, rootId, validKey);
    const ev = delOpts.expectedVersion;
    if (ev !== undefined && (!Number.isInteger(ev) || ev < 0)) {
      throw new CoordError('INVALID_STATE', 'expectedVersion must be a non-negative integer');
    }
    if (hooks?.beforeStateDelete !== undefined) {
      const d = await hooks.beforeStateDelete({
        rootId,
        key: validKey,
        ...(ev !== undefined ? { expectedVersion: ev } : {}),
      });
      if (d?.cancel === true)
        throw new CoordError('UNAUTHORISED', d.reason ?? 'state delete rejected by hook');
    }
    const status = store.deleteStateEntry(rootId, validKey, ev);
    if (status === 'conflict') {
      throw new CoordError(
        'VERSION_CONFLICT',
        `state conflict deleting '${validKey}' with expectedVersion=${ev}`,
      );
    }
    if (status === 'missing') {
      await hooks?.afterStateDelete?.({ rootId, key: validKey, deleted: false });
      return false;
    }
    const updatedBy = delOpts.updatedBy?.trim() || `agent:${rootId}`;
    await journal.append({
      type: 'state.deleted',
      rootId,
      subjectId: validKey,
      data: { key: validKey, updatedBy },
    });
    await hooks?.afterStateDelete?.({ rootId, key: validKey, deleted: true });
    return true;
  };

  return { get, put, list, delete: del };
}
