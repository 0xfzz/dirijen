/**
 * DIRECT — exercises `packages/runtime/src/defaults.ts` package-wide default
 * bounds and the grouped `RUNTIME_DEFAULTS` object consumed by the bus,
 * projector cache, handle pool, durable log, search index, recall, digests,
 * views, and media ingestion.
 *
 * State: `selectedBound` selects one of the documented limit groups.
 * Bounds: 10 bound selectors.
 * Properties: each documented default value is exact; every numeric default is
 * a positive finite integer; recall scoring defaults are named; selecting a
 * bound reports the same value the property checks; named exports match the
 * grouped object.
 * Exclusions: runtime wiring that reads each default (modeled in the owning
 * subsystem specs).
 * @covers packages/runtime/src/defaults.ts
 */
import {
  DEFAULT_HANDLE_OPEN_TIMEOUT_MS,
  DEFAULT_HISTORY_LIMIT,
  DEFAULT_IDLE_HANDLE_TTL_MS,
  DEFAULT_MAX_OPEN_HANDLES,
  DEFAULT_MAX_QUEUED_PROMPTS,
  DEFAULT_SUBSCRIBER_LIMIT,
  DEFAULT_TURN_CLEANUP_MS,
  DEFAULT_VIEW_CACHE_ENTRIES,
  MAX_CACHED_PROJECTORS,
  RUNTIME_DEFAULTS,
} from '../src/defaults.ts';

type BoundKind =
  | 'history'
  | 'projectors'
  | 'handles'
  | 'ttl'
  | 'subscriber'
  | 'openTimeout'
  | 'cleanup'
  | 'search'
  | 'delta'
  | 'views'
  | 'nativePages';

let selectedBound: BoundKind = 'history';

export const chooseBound = (next: BoundKind) => {
  selectedBound = next;
};

export const defaultBoundsMatchDocumentedContract = () =>
  DEFAULT_HISTORY_LIMIT === 20_000 &&
  MAX_CACHED_PROJECTORS === 64 &&
  DEFAULT_MAX_OPEN_HANDLES === 32 &&
  DEFAULT_IDLE_HANDLE_TTL_MS === 600_000 &&
  DEFAULT_SUBSCRIBER_LIMIT === 2_000 &&
  DEFAULT_HANDLE_OPEN_TIMEOUT_MS === 60_000 &&
  DEFAULT_TURN_CLEANUP_MS === 250 &&
  RUNTIME_DEFAULTS.turns.maxQueuedPrompts === 64 &&
  DEFAULT_VIEW_CACHE_ENTRIES === 32 &&
  RUNTIME_DEFAULTS.store.searchChunkChars === 8_000 &&
  RUNTIME_DEFAULTS.store.deltaMaxChars === 4_000 &&
  RUNTIME_DEFAULTS.recall.minTimeoutMs === 10 &&
  RUNTIME_DEFAULTS.recall.implicitTimeoutFloorMs === 10_000 &&
  RUNTIME_DEFAULTS.recall.nativeHistoryMaxPages === 20 &&
  RUNTIME_DEFAULTS.recall.nativeHistoryPageLimit === 200 &&
  RUNTIME_DEFAULTS.recall.nativeCacheEntries === 16 &&
  RUNTIME_DEFAULTS.recall.maxSessionsCap === 8 &&
  RUNTIME_DEFAULTS.recall.explicitScore === 100 &&
  RUNTIME_DEFAULTS.recall.compactionRecoveryScore === 50 &&
  RUNTIME_DEFAULTS.recall.scoreRoundingFactor === 1000 &&
  RUNTIME_DEFAULTS.digest.minMaxChars === 200 &&
  RUNTIME_DEFAULTS.media.redactDepth === 12 &&
  RUNTIME_DEFAULTS.media.inlineBase64MinLength === 512;

export const defaultBoundsStayPositiveAndFinite = () => {
  const numbers = [
    RUNTIME_DEFAULTS.history.limit,
    RUNTIME_DEFAULTS.history.cachedProjectors,
    RUNTIME_DEFAULTS.bus.subscriberLimit,
    RUNTIME_DEFAULTS.handles.maxOpen,
    RUNTIME_DEFAULTS.handles.idleTtlMs,
    RUNTIME_DEFAULTS.handles.openTimeoutMs,
    RUNTIME_DEFAULTS.handles.interruptGraceMs,
    RUNTIME_DEFAULTS.turns.iteratorCleanupMs,
    RUNTIME_DEFAULTS.turns.maxQueuedPrompts,
    RUNTIME_DEFAULTS.store.searchChunkChars,
    RUNTIME_DEFAULTS.store.deltaMaxChars,
    RUNTIME_DEFAULTS.store.pruneMinInterval,
    RUNTIME_DEFAULTS.views.compiledCacheEntries,
    RUNTIME_DEFAULTS.views.truncateAssistant,
    RUNTIME_DEFAULTS.views.truncateUser,
    RUNTIME_DEFAULTS.views.maxPatternLength,
    RUNTIME_DEFAULTS.digest.defaultMaxChars,
    RUNTIME_DEFAULTS.digest.minMaxChars,
    RUNTIME_DEFAULTS.digest.thinkingChars,
    RUNTIME_DEFAULTS.digest.targetChars,
    RUNTIME_DEFAULTS.recall.defaultMaxSessions,
    RUNTIME_DEFAULTS.recall.defaultMaxTokens,
    RUNTIME_DEFAULTS.recall.defaultTimeoutMs,
    RUNTIME_DEFAULTS.recall.explicitScore,
    RUNTIME_DEFAULTS.recall.compactionRecoveryScore,
    RUNTIME_DEFAULTS.recall.scoreRoundingFactor,
    RUNTIME_DEFAULTS.recall.minTimeoutMs,
    RUNTIME_DEFAULTS.recall.implicitTimeoutFloorMs,
    RUNTIME_DEFAULTS.recall.minMaxTokens,
    RUNTIME_DEFAULTS.recall.minRemainingTokens,
    RUNTIME_DEFAULTS.recall.maxSessionsCap,
    RUNTIME_DEFAULTS.recall.autoSearchFetchLimit,
    RUNTIME_DEFAULTS.recall.nativeCacheEntries,
    RUNTIME_DEFAULTS.recall.nativeSearchCandidateLimit,
    RUNTIME_DEFAULTS.recall.nativeSearchScanStop,
    RUNTIME_DEFAULTS.recall.nativeHistoryMaxPages,
    RUNTIME_DEFAULTS.recall.nativeHistoryPageLimit,
    RUNTIME_DEFAULTS.recall.queryTermMinLength,
    RUNTIME_DEFAULTS.recall.queryTermLimit,
    RUNTIME_DEFAULTS.recall.keywordFetchLimit,
    RUNTIME_DEFAULTS.recall.keywordMaxLimit,
    RUNTIME_DEFAULTS.recall.keywordDefaultLimit,
    RUNTIME_DEFAULTS.recall.regexCandidateLimit,
    RUNTIME_DEFAULTS.recall.regexScanStop,
    RUNTIME_DEFAULTS.recall.regexMaxMatches,
    RUNTIME_DEFAULTS.recall.regexMaxNativeMatches,
    RUNTIME_DEFAULTS.recall.maxSnippetsPerHit,
    RUNTIME_DEFAULTS.recall.maxPointersPerReference,
    RUNTIME_DEFAULTS.media.redactDepth,
    RUNTIME_DEFAULTS.media.inlineBase64MinLength,
    RUNTIME_DEFAULTS.quota.cacheMs,
    RUNTIME_DEFAULTS.search.ftsFetchLimitCap,
    RUNTIME_DEFAULTS.search.ftsFetchLimitMultiplier,
  ];
  return numbers.every((value) => Number.isInteger(value) && Number.isFinite(value) && value > 0);
};

export const namedExportsMatchGroupedDefaults = () =>
  DEFAULT_HISTORY_LIMIT === RUNTIME_DEFAULTS.history.limit &&
  MAX_CACHED_PROJECTORS === RUNTIME_DEFAULTS.history.cachedProjectors &&
  DEFAULT_MAX_OPEN_HANDLES === RUNTIME_DEFAULTS.handles.maxOpen &&
  DEFAULT_IDLE_HANDLE_TTL_MS === RUNTIME_DEFAULTS.handles.idleTtlMs &&
  DEFAULT_SUBSCRIBER_LIMIT === RUNTIME_DEFAULTS.bus.subscriberLimit &&
  DEFAULT_HANDLE_OPEN_TIMEOUT_MS === RUNTIME_DEFAULTS.handles.openTimeoutMs &&
  DEFAULT_TURN_CLEANUP_MS === RUNTIME_DEFAULTS.turns.iteratorCleanupMs &&
  DEFAULT_MAX_QUEUED_PROMPTS === RUNTIME_DEFAULTS.turns.maxQueuedPrompts &&
  DEFAULT_VIEW_CACHE_ENTRIES === RUNTIME_DEFAULTS.views.compiledCacheEntries;

export const selectedBoundMatchesLiveConstant = () => {
  if (selectedBound === 'history') return DEFAULT_HISTORY_LIMIT === 20_000;
  if (selectedBound === 'projectors') return MAX_CACHED_PROJECTORS === 64;
  if (selectedBound === 'handles') return DEFAULT_MAX_OPEN_HANDLES === 32;
  if (selectedBound === 'ttl') return DEFAULT_IDLE_HANDLE_TTL_MS === 600_000;
  if (selectedBound === 'subscriber') return DEFAULT_SUBSCRIBER_LIMIT === 2_000;
  if (selectedBound === 'openTimeout') return DEFAULT_HANDLE_OPEN_TIMEOUT_MS === 60_000;
  if (selectedBound === 'cleanup') return DEFAULT_TURN_CLEANUP_MS === 250;
  if (selectedBound === 'search') return RUNTIME_DEFAULTS.store.searchChunkChars === 8_000;
  if (selectedBound === 'delta') return RUNTIME_DEFAULTS.store.deltaMaxChars === 4_000;
  if (selectedBound === 'views') return DEFAULT_VIEW_CACHE_ENTRIES === 32;
  return (
    RUNTIME_DEFAULTS.recall.nativeHistoryMaxPages === 20 &&
    RUNTIME_DEFAULTS.recall.nativeHistoryPageLimit === 200
  );
};
