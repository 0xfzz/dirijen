/**
 * DIRECT — exercises persisted-record validators/decoders in
 * `packages/runtime/src/store-validators.ts` (`isSessionRecord`,
 * `isStreamItemRecord`, `isPendingAttentionRecord`, `decodeSessionRecord`,
 * `decodePendingAttentionRecord`, `decodeStreamItemRecord`).
 *
 * State: `recordKind` selects a valid, legacy, or malformed payload family.
 * Bounds: 10 fixed payload presets covering defaults, wrong field types, and
 * non-record values.
 * Properties: guards accept only structurally valid records, including optional
 * tool activity and recall reference fields; decoders apply documented defaults
 * for fields added after older writes; invalid payloads decode to `undefined`
 * and parse to a typed `INVALID_RECORD` error; legacy `handoffFrom` is dropped
 * and agent stream lineage defaults to null.
 * Exclusions: unknown-field preservation details, exact valibot issue text.
 * @covers packages/runtime/src/store-validators.ts
 */
import {
  decodePendingAttentionRecord,
  decodeSessionRecord,
  decodeStreamItemRecord,
  isPendingAttentionRecord,
  isSessionRecord,
  isStreamItemRecord,
  parseSessionRecord,
  parseStreamItemRecord,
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
  | 'stream_activity'
  | 'stream_activity_bad'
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
  if (recordKind === 'session_sparse') {
    const sparse: Record<string, unknown> = { ...fullSession(), handoffFrom: 'n1' };
    delete sparse['availableEfforts'];
    return sparse;
  }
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
    const decoded = decodeSessionRecord(payload);
    return (
      decoded !== undefined &&
      decoded.availableEfforts === undefined &&
      (decoded as unknown as Record<string, unknown>)['handoffFrom'] === undefined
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

const activityItem = (operation: string): Record<string, unknown> => ({
  stream: 'agent',
  seq: 3,
  at: 0,
  sessionId: 's1',
  adapterId: 'a1',
  parentSessionId: null,
  event: {
    type: 'tool.call',
    id: 't1',
    name: 'read',
    activity: {
      operation,
      subject: { type: 'file', path: '/workspace/a.ts' },
      facts: [{ label: 'size', value: '1' }],
      content: [{ type: 'media', media: { mediaType: 'image/png', data: 'AAAA' } }],
    },
  },
});

export const streamGuardDecodingContract = () => {
  if (
    recordKind !== 'stream_full' &&
    recordKind !== 'stream_legacy' &&
    recordKind !== 'stream_activity' &&
    recordKind !== 'stream_activity_bad' &&
    recordKind !== 'stream_bad'
  ) {
    return true;
  }
  const payload =
    recordKind === 'stream_full'
      ? fullStream()
      : recordKind === 'stream_legacy'
        ? legacyStream()
        : recordKind === 'stream_activity'
          ? activityItem('read')
          : recordKind === 'stream_activity_bad'
            ? activityItem('bogus')
            : { stream: 'agent', seq: 1 };
  if (recordKind === 'stream_full') {
    return isStreamItemRecord(payload) && decodeStreamItemRecord(payload)?.seq === 1;
  }
  if (recordKind === 'stream_legacy') {
    const decoded = decodeStreamItemRecord(payload);
    return !isStreamItemRecord(payload) && decoded?.stream === 'agent' && decoded.parentSessionId === null;
  }
  if (recordKind === 'stream_activity') {
    return isStreamItemRecord(payload) && decodeStreamItemRecord(payload) !== undefined;
  }
  if (recordKind === 'stream_activity_bad') {
    const parsed = parseStreamItemRecord(payload);
    return !isStreamItemRecord(payload) && !parsed.ok && parsed.error.code === 'INVALID_RECORD';
  }
  const parsed = parseStreamItemRecord(payload);
  return !isStreamItemRecord(payload) && decodeStreamItemRecord(payload) === undefined && !parsed.ok;
};

export const typedSessionParseErrorContract = () => {
  if (recordKind !== 'session_bad_type' && recordKind !== 'session_not_record') return true;
  const parsed = parseSessionRecord(sessionPayload());
  return !parsed.ok && parsed.error.code === 'INVALID_RECORD' && parsed.error.issues.length > 0;
};
