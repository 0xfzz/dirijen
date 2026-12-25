/**
 * DIRECT — exercises the extracted pure recall-runtime helpers in
 * `packages/runtime/src/recall-runtime-state.ts` used by
 * `recall-runtime.ts`: native-transcript selection/stamp/LRU cache, compaction
 * marker detection, transcript-source decision table, and once-per-session
 * instruction injection.
 *
 * State: native-id presence, adopted flag, projected length, source selector,
 * and a selected helper probe kind.
 * Bounds: 2×2×3×3 native selection cases plus fixed cache/compaction/injection
 * matrices evaluated at each state.
 * Properties: native transcript selection follows source override then native
 * adoption/empty-projection rule; the loader decision table honors explicit
 * dirijen-log/native sources and requires a native id; stamp encodes
 * session|native|head; cache caps at maxEntries evicting oldest insertion;
 * compaction markers detect completed/started blocks and `[compact summary`
 * text only; instruction injection claims once per session and stays
 * independent across sessions.
 * Exclusions: Effect timeout/race orchestration and gather/view composition
 * (`gather.tla.ts`, `rank.tla.ts`, `compiler` models), real transcript loads.
 * @covers packages/runtime/src/recall-runtime.ts packages/runtime/src/recall-runtime-state.ts
 */
import type { Message, RecallSource, Session } from '@dirijen/protocol';
import {
  claimInstructionInjection,
  hasCompactionMarker,
  type NativeTranscriptCacheEntry,
  nativeTranscriptStamp,
  rememberNativeTranscript,
  resolveTranscriptSourceDecision,
  wantsNativeTranscript,
} from '../src/recall-runtime-state.ts';

type NativePresence = 0 | 1;
type Adopted = 0 | 1;
type ProjectedLength = 0 | 1 | 2;
type SourceKind = 'none' | 'log' | 'native';
type ProbeKind = 'selection' | 'decision' | 'cache' | 'compaction' | 'injection';

let nativePresence: NativePresence = 1;
let adopted: Adopted = 0;
let projectedLength: ProjectedLength = 0;
let sourceKind: SourceKind = 'none';
let probeKind: ProbeKind = 'selection';

export const chooseRecallRuntimeProbe = (
  nativeId: NativePresence,
  adoptedFlag: Adopted,
  projected: ProjectedLength,
  source: SourceKind,
  probe: ProbeKind,
) => {
  nativePresence = nativeId;
  adopted = adoptedFlag;
  projectedLength = projected;
  sourceKind = source;
  probeKind = probe;
};

const sessionOf = (): Session =>
  ({
    id: 's1',
    adapterId: 'a1',
    cwd: '/work',
    nativeId: nativePresence === 1 ? 'n1' : null,
    adopted: adopted === 1,
    updatedAt: 0,
  }) as unknown as Session;

const sourceOf = (): RecallSource | undefined => {
  if (sourceKind === 'none') return undefined;
  if (sourceKind === 'log') return 'dirijen-log';
  return 'native:a1';
};

const messageOf = (blocks: unknown[]): Message =>
  ({ id: 'm1', seq: 1, role: 'assistant', blocks }) as unknown as Message;

export const wantsNativeSelectionContract = () => {
  const session = sessionOf();
  const expected =
    sourceKind === 'native'
      ? true
      : sourceKind === 'log'
        ? false
        : nativePresence === 1 && (adopted === 1 || projectedLength === 0);
  return wantsNativeTranscript(session, projectedLength, sourceOf()) === expected;
};

export const transcriptSourceDecisionContract = () => {
  const expected =
    sourceKind === 'log'
      ? 'log'
      : sourceKind === 'native'
        ? nativePresence === 1
          ? 'native'
          : 'log'
        : nativePresence === 1 && (adopted === 1 || projectedLength === 0)
          ? 'native'
          : 'log';
  const source = sourceOf();
  return (
    resolveTranscriptSourceDecision({
      session: sessionOf(),
      projectedLength,
      ...(source !== undefined ? { requestedSource: source } : {}),
    }) === expected
  );
};

export const nativeStampEncodesIdentityAndHead = () =>
  nativeTranscriptStamp(sessionOf(), 7) === (nativePresence === 1 ? 's1|n1|7' : 's1|null|7');

export const nativeCacheEvictsOldestAtLimit = () => {
  const cache = new Map<string, NativeTranscriptCacheEntry>();
  for (let index = 1; index <= 16; index += 1) {
    rememberNativeTranscript(cache, `s${index}`, `stamp-${index}`, [messageOf([])]);
  }
  if (cache.size !== 16 || !cache.has('s1')) return false;
  rememberNativeTranscript(cache, 's17', 'stamp-17', [messageOf([])]);
  if (cache.size !== 16 || cache.has('s1') || !cache.has('s17')) return false;
  rememberNativeTranscript(cache, 's2', 'stamp-2b', [messageOf([])]);
  if (cache.size !== 16 || cache.get('s2')?.stamp !== 'stamp-2b' || !cache.has('s3')) return false;
  rememberNativeTranscript(cache, 's18', 'stamp-18', [messageOf([])]);
  return cache.size === 16 && !cache.has('s2') && cache.has('s18') && cache.has('s3');
};

export const compactionMarkerContract = () => {
  const completed = messageOf([{ type: 'compaction', status: 'completed' }]);
  const started = messageOf([{ type: 'compaction', status: 'started' }]);
  const failed = messageOf([{ type: 'compaction', status: 'failed' }]);
  const summary = messageOf([{ type: 'text', text: '  [compact summary of earlier]' }]);
  const other = messageOf([{ type: 'text', text: 'not a summary' }]);
  const empty = messageOf([]);
  return (
    hasCompactionMarker([completed]) === true &&
    hasCompactionMarker([started]) === true &&
    hasCompactionMarker([summary]) === true &&
    hasCompactionMarker([failed]) === false &&
    hasCompactionMarker([other]) === false &&
    hasCompactionMarker([empty]) === false &&
    hasCompactionMarker([]) === false
  );
};

export const instructionInjectionContract = () => {
  const sent = new Set<string>();
  const first = claimInstructionInjection(sent, 's1');
  const second = claimInstructionInjection(sent, 's1');
  const other = claimInstructionInjection(sent, 's2');
  if (!first || second || !other) return false;
  sent.clear();
  return claimInstructionInjection(sent, 's1') === true;
};

export const selectedProbeHolds = () => {
  if (probeKind === 'selection') {
    return wantsNativeSelectionContract() && nativeStampEncodesIdentityAndHead();
  }
  if (probeKind === 'decision') return transcriptSourceDecisionContract();
  if (probeKind === 'cache') return nativeCacheEvictsOldestAtLimit();
  if (probeKind === 'compaction') return compactionMarkerContract();
  return instructionInjectionContract();
};
