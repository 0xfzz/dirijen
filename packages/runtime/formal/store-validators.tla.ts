/**
 * DIRECT — exercises persisted-record validators/decoders in
 * `packages/runtime/src/store-validators.ts` (`isSessionRecord`,
 * `isStreamItemRecord`, `isPendingAttentionRecord`, `decodeSessionRecord`,
 * `decodePendingAttentionRecord`, `decodeStreamItemRecord`).
 *
 * State: `recordKind` selects a valid, legacy, or malformed payload family.
 * Bounds: 10 fixed payload presets covering defaults, wrong field types, and
 * non-record values.
 * Properties: guards accept only structurally valid records; decoders apply
 * documented defaults for fields added after older writes; invalid payloads
 * decode to `undefined`; legacy `handoffFrom` is dropped and agent stream lineage
 * defaults to null.
 * Exclusions: unknown-field preservation details, valibot issue messages.
 * @covers packages/runtime/src/store-validators.ts
 */
import {
  decodePendingAttentionRecord,
  decodeSessionRecord,
  decodeStreamItemRecord,
  isPendingAttentionRecord,
  isSessionRecord,
  isStreamItemRecord,
} from '../src/store-validators.ts';

type RecordKind =
  | 'session_full'
  | 'session_sparse'
  | 'session_bad_type'
  | 'session_not_record'
  | 'attention_full'
  | 'attention_legacy'
  | 'attention_bad'
  | 'stream_full'
  | 'stream_legacy'
  | 'stream_bad';

let recordKind: RecordKind = 'session_full';

export const chooseRecordKind = (next: RecordKind) => {
  recordKind = next;
};

const fullSession = (): Record<string, unknown> => ({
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

const attentionBase = (withCanDefer: boolean): Record<string, unknown> => ({
  request: {
    id: 'r1',
    sessionId: 's1',
    generation: 1,
    kind: 'permission',
    title: 'ask',
    createdAt: 0,
    ...(withCanDefer ? { canDefer: true } : {}),
  },
  phase: 'pending',
});

const fullStream = (): Record<string, unknown> => ({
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

const sessionPayload = (): unknown => {
  if (recordKind === 'session_sparse') return { ...fullSession(), handoffFrom: 'n1' };
  if (recordKind === 'session_bad_type') return { ...fullSession(), state: 'paused' };
  if (recordKind === 'session_not_record') return 'nope';
  return fullSession();
};

export const sessionGuardDecodingContract = () => {
  if (
    recordKind !== 'session_full' &&
    recordKind !== 'session_sparse' &&
    recordKind !== 'session_bad_type' &&
    recordKind !== 'session_not_record'
  ) {
    return true;
  }
  const payload = sessionPayload();
  if (recordKind === 'session_full') {
    return isSessionRecord(payload) && decodeSessionRecord(payload)?.id === 's1';
  }
  if (recordKind === 'session_sparse') {
    return (
      (decodeSessionRecord(payload) as unknown as Record<string, unknown> | undefined)?.['handoffFrom'] ===
      undefined
    );
  }
  return !isSessionRecord(payload) && decodeSessionRecord(payload) === undefined;
};

export const attentionGuardDecodingContract = () => {
  if (
    recordKind !== 'attention_full' &&
    recordKind !== 'attention_legacy' &&
    recordKind !== 'attention_bad'
  ) {
    return true;
  }
  const payload =
    recordKind === 'attention_full'
      ? attentionBase(true)
      : recordKind === 'attention_legacy'
        ? attentionBase(false)
        : { request: { id: 'r1' } };
  if (recordKind === 'attention_full') {
    return (
      isPendingAttentionRecord(payload) && decodePendingAttentionRecord(payload)?.request.canDefer === true
    );
  }
  if (recordKind === 'attention_legacy') {
    return (
      !isPendingAttentionRecord(payload) && decodePendingAttentionRecord(payload)?.request.canDefer === false
    );
  }
  return !isPendingAttentionRecord(payload) && decodePendingAttentionRecord(payload) === undefined;
};

export const streamGuardDecodingContract = () => {
  if (recordKind !== 'stream_full' && recordKind !== 'stream_legacy' && recordKind !== 'stream_bad') {
    return true;
  }
  const payload =
    recordKind === 'stream_full'
      ? fullStream()
      : recordKind === 'stream_legacy'
        ? legacyStream()
        : { stream: 'agent', seq: 1 };
  if (recordKind === 'stream_full') {
    return isStreamItemRecord(payload) && decodeStreamItemRecord(payload)?.seq === 1;
  }
  if (recordKind === 'stream_legacy') {
    const decoded = decodeStreamItemRecord(payload);
    return !isStreamItemRecord(payload) && decoded?.stream === 'agent' && decoded.parentSessionId === null;
  }
  return !isStreamItemRecord(payload) && decodeStreamItemRecord(payload) === undefined;
};
