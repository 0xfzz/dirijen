/**
 * DIRECT — exercises `packages/runtime/src/store/rows.ts`
 * (`decodeSessionRows`, `decodeAttentionRows`, `decodeStreamItemJson`,
 * `decodeStreamItemRows`) against valid, malformed-JSON, and schema-invalid
 * persisted rows.
 *
 * State: `rowKind` selects one row case.
 * Bounds: 8 fixed row cases.
 * Properties: valid rows decode and preserve identity; legacy missing fields
 * receive structured defaults while an unlearned effort catalogue stays
 * ABSENT (never defaulted to []); malformed JSON and schema-invalid payloads
 * are skipped with exactly one warning per row; batch decoders keep only valid
 * rows in order.
 * Exclusions: actual SQLite row extraction, warning text/logger formatting,
 * validator schema internals (`store-validators.tla.ts`).
 * @covers packages/runtime/src/store/rows.ts
 */
import {
  decodeAttentionRows,
  decodeSessionRows,
  decodeStreamItemJson,
  decodeStreamItemRows,
} from '../src/store/rows.ts';

type RowKind =
  | 'session_valid'
  | 'session_legacy'
  | 'session_malformed'
  | 'session_invalid'
  | 'attention_valid'
  | 'attention_legacy'
  | 'attention_invalid'
  | 'stream_valid'
  | 'stream_legacy'
  | 'stream_invalid';

let rowKind: RowKind = 'session_valid';

export const chooseRowKind = (next: RowKind) => {
  rowKind = next;
};

const validSession = (): Record<string, unknown> => ({
  id: 's1',
  adapterId: 'a1',
  parentSessionId: null,
  cwd: '/work',
  state: 'idle',
  nativeId: null,
  forkFrom: null,
  commands: [],
  availableModes: [],
  availableEfforts: [],
  createdAt: 1,
  updatedAt: 2,
  lastSeq: 0,
  pendingAttention: [],
  generation: 0,
  preAuthorized: false,
  onNoAnswer: 'deny',
  preAuthorize: null,
});

const legacySession = (): Record<string, unknown> => ({
  id: 's1',
  adapterId: 'a1',
  cwd: '/work',
  state: 'working',
  createdAt: 1,
  updatedAt: 2,
  handoffFrom: 'old',
});

const attention = (canDefer: boolean): Record<string, unknown> => ({
  request: {
    id: 'r1',
    sessionId: 's1',
    generation: 1,
    kind: 'permission',
    title: 'allow?',
    createdAt: 0,
    ...(canDefer ? { canDefer: true } : {}),
  },
  phase: 'pending',
});

const validStream = (): Record<string, unknown> => ({
  stream: 'agent',
  seq: 1,
  at: 0,
  sessionId: 's1',
  adapterId: 'a1',
  parentSessionId: null,
  event: { type: 'turn.started' },
});

const legacyStream = (): Record<string, unknown> => ({
  stream: 'agent',
  seq: 2,
  at: 0,
  sessionId: 's1',
  adapterId: 'a1',
  event: { type: 'turn.started' },
});

export const sessionRowDecodingContract = () => {
  if (
    rowKind !== 'session_valid' &&
    rowKind !== 'session_legacy' &&
    rowKind !== 'session_malformed' &&
    rowKind !== 'session_invalid'
  ) {
    return true;
  }
  let warnings = 0;
  const raw =
    rowKind === 'session_malformed'
      ? '{not json'
      : rowKind === 'session_invalid'
        ? JSON.stringify({ id: 1 })
        : JSON.stringify(rowKind === 'session_legacy' ? legacySession() : validSession());
  const decoded = decodeSessionRows([{ data_json: raw }], () => {
    warnings += 1;
  });
  if (rowKind === 'session_valid') {
    return (
      decoded.length === 1 &&
      decoded[0]?.[0] === 's1' &&
      decoded[0]?.[1].state === 'idle' &&
      decoded[0]?.[1].availableEfforts?.length === 0 &&
      warnings === 0
    );
  }
  if (rowKind === 'session_legacy') {
    const legacy = decoded[0]?.[1];
    if (decoded.length !== 1 || legacy === undefined) return false;
    return (
      legacy.parentSessionId === null &&
      legacy.nativeId === null &&
      legacy.onNoAnswer === 'deny' &&
      legacy.availableEfforts === undefined &&
      (legacy as unknown as Record<string, unknown>)['handoffFrom'] === undefined &&
      warnings === 0
    );
  }
  return decoded.length === 0 && warnings === 1;
};

export const attentionRowDecodingContract = () => {
  if (rowKind !== 'attention_valid' && rowKind !== 'attention_legacy' && rowKind !== 'attention_invalid') {
    return true;
  }
  let warnings = 0;
  const raw =
    rowKind === 'attention_invalid'
      ? JSON.stringify({ request: { id: 'r1' } })
      : JSON.stringify(attention(rowKind === 'attention_valid'));
  const decoded = decodeAttentionRows([{ data_json: raw }], () => {
    warnings += 1;
  });
  if (rowKind === 'attention_valid') {
    return decoded.length === 1 && decoded[0]?.request.canDefer === true && warnings === 0;
  }
  if (rowKind === 'attention_legacy') {
    return decoded.length === 1 && decoded[0]?.request.canDefer === false && warnings === 0;
  }
  return decoded.length === 0 && warnings === 1;
};

export const streamRowDecodingContract = () => {
  if (rowKind !== 'stream_valid' && rowKind !== 'stream_legacy' && rowKind !== 'stream_invalid') {
    return true;
  }
  let warnings = 0;
  const raw =
    rowKind === 'stream_invalid'
      ? JSON.stringify({ stream: 'agent', seq: 1 })
      : JSON.stringify(rowKind === 'stream_legacy' ? legacyStream() : validStream());
  const single = decodeStreamItemJson(raw);
  const rows = decodeStreamItemRows([{ data_json: raw }], () => {
    warnings += 1;
  });
  if (rowKind === 'stream_legacy') {
    return (
      single !== undefined &&
      single.stream === 'agent' &&
      single.parentSessionId === null &&
      rows.length === 1 &&
      warnings === 0
    );
  }
  if (rowKind === 'stream_valid') {
    return single !== undefined && single.seq === 1 && rows.length === 1 && warnings === 0;
  }
  return single === undefined && rows.length === 0 && warnings === 1;
};
