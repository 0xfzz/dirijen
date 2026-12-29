/**
 * One bound/grouped table of runtime tuning defaults, plus named exports kept
 * for existing imports.
 */
export const RUNTIME_DEFAULTS = Object.freeze({
  history: Object.freeze({
    limit: 20_000,
    cachedProjectors: 64,
  }),
  bus: Object.freeze({
    subscriberLimit: 2_000,
  }),
  handles: Object.freeze({
    maxOpen: 32,
    idleTtlMs: 600_000,
    openTimeoutMs: 60_000,
    interruptGraceMs: 5_000,
  }),
  turns: Object.freeze({
    iteratorCleanupMs: 250,
    maxQueuedPrompts: 64,
  }),
  store: Object.freeze({
    searchChunkChars: 8_000,
    deltaMaxChars: 4_000,
    pruneMinInterval: 50,
  }),
  views: Object.freeze({
    compiledCacheEntries: 32,
    truncateAssistant: 128,
    truncateUser: 256,
    maxPatternLength: 500,
  }),
  digest: Object.freeze({
    defaultMaxChars: 6_000,
    minMaxChars: 200,
    thinkingChars: 800,
    targetChars: 120,
  }),
  recall: Object.freeze({
    defaultScope: 'cwd' as const,
    defaultMaxSessions: 2,
    defaultMaxTokens: 1_200,
    defaultTimeoutMs: 2_000,
    minTimeoutMs: 10,
    implicitTimeoutFloorMs: 10_000,
    minMaxTokens: 120,
    minRemainingTokens: 80,
    maxSessionsCap: 8,
    explicitBudgetShare: 0.85,
    compactionRecoveryShare: 0.5,
    explicitScore: 100,
    compactionRecoveryScore: 50,
    scoreRoundingFactor: 1_000,
    autoSearchFetchLimit: 20,
    nativeCacheEntries: 16,
    nativeSearchCandidateLimit: 25,
    nativeSearchScanStop: 120,
    nativeHistoryMaxPages: 20,
    nativeHistoryPageLimit: 200,
    queryTermMinLength: 2,
    queryTermLimit: 12,
    keywordFetchLimit: 20,
    keywordMaxLimit: 50,
    keywordDefaultLimit: 10,
    regexCandidateLimit: 200,
    regexScanStop: 120,
    regexMaxMatches: 30,
    regexMaxNativeMatches: 20,
    maxSnippetsPerHit: 3,
    maxPointersPerReference: 20,
    defaultMinScore: 0.05,
    recencyDecayPerDay: 0.1,
    defaultAgeDays: 30,
    scopeBoostSameCwd: 2,
    scopeBoostOther: 0.25,
    lineageBoost: 0.5,
    termMatchScore: 0.5,
    daysMs: 86_400_000,
  }),
  media: Object.freeze({
    redactDepth: 12,
    inlineBase64MinLength: 512,
  }),
  quota: Object.freeze({
    cacheMs: 30_000,
  }),
  search: Object.freeze({
    ftsFetchLimitCap: 500,
    ftsFetchLimitMultiplier: 10,
  }),
} as const);

export type RuntimeDefaults = typeof RUNTIME_DEFAULTS;

/** One bound for retained history, shared by the bus and the durable event log. */
export const DEFAULT_HISTORY_LIMIT = RUNTIME_DEFAULTS.history.limit;

/** How many per-session transcript projectors `sessions.messages()` keeps cached. */
export const MAX_CACHED_PROJECTORS = RUNTIME_DEFAULTS.history.cachedProjectors;

/** Default cap on simultaneously open long-lived harness handles. */
export const DEFAULT_MAX_OPEN_HANDLES = RUNTIME_DEFAULTS.handles.maxOpen;

/** Default idle lifetime of an open long-lived harness handle: 10 minutes. */
export const DEFAULT_IDLE_HANDLE_TTL_MS = RUNTIME_DEFAULTS.handles.idleTtlMs;

/** Default maximum time to wait for `adapter.openSession`. */
export const DEFAULT_HANDLE_OPEN_TIMEOUT_MS = RUNTIME_DEFAULTS.handles.openTimeoutMs;

/** Default interrupt grace period before closing a live handle. */
export const DEFAULT_INTERRUPT_GRACE_MS = RUNTIME_DEFAULTS.handles.interruptGraceMs;

/** Default per-subscriber queue bound before a lag notice is injected. */
export const DEFAULT_SUBSCRIBER_LIMIT = RUNTIME_DEFAULTS.bus.subscriberLimit;

/** Default per-session bound on prompts waiting behind a running turn. */
export const DEFAULT_MAX_QUEUED_PROMPTS = RUNTIME_DEFAULTS.turns.maxQueuedPrompts;

/** Default bound on turn-iterator cleanup before giving up. */
export const DEFAULT_TURN_CLEANUP_MS = RUNTIME_DEFAULTS.turns.iteratorCleanupMs;

/** Default compiled-view cache bound per runtime. */
export const DEFAULT_VIEW_CACHE_ENTRIES = RUNTIME_DEFAULTS.views.compiledCacheEntries;
