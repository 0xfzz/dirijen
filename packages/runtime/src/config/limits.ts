/**
 * Named runtime limit groups and option resolvers. Each group preserves the
 * corresponding {@link RUNTIME_DEFAULTS} values while letting hosts override
 * caps through `createDirijen(...)` or focused constructors.
 */
import { RUNTIME_DEFAULTS } from '../defaults.ts';

export interface MediaLimits {
  /** Maximum recursion depth when scanning raw tool payloads for inline media. */
  readonly redactDepth: number;
  /** Minimum base64-looking string length treated as inline binary. */
  readonly inlineBase64MinLength: number;
}

export interface SearchLimits {
  /** Hard cap on FTS rows fetched for one query. */
  readonly ftsFetchLimitCap: number;
  /** Multiplier over the requested limit for FTS fetch sizing. */
  readonly ftsFetchLimitMultiplier: number;
}

export interface ViewLimits {
  /** Compiled transcript cache entries owned by one runtime compiler. */
  readonly compiledCacheEntries: number;
  /** Brief-view assistant token truncation default. */
  readonly truncateAssistant: number;
  /** Brief-view user token truncation default. */
  readonly truncateUser: number;
  /** Maximum accepted search pattern length. */
  readonly maxPatternLength: number;
}

export interface TranscriptLimits {
  /** Per-session incremental projector cache entries in one runtime. */
  readonly maxCachedProjectors: number;
  /** Iterator cleanup timeout in ms when a turn stream is interrupted. */
  readonly iteratorCleanupMs: number;
}

export const DEFAULT_MEDIA_LIMITS: MediaLimits = Object.freeze({ ...RUNTIME_DEFAULTS.media });
export const DEFAULT_SEARCH_LIMITS: SearchLimits = Object.freeze({ ...RUNTIME_DEFAULTS.search });
export const DEFAULT_VIEW_LIMITS: ViewLimits = Object.freeze({ ...RUNTIME_DEFAULTS.views });
export const DEFAULT_TRANSCRIPT_LIMITS: TranscriptLimits = Object.freeze({
  maxCachedProjectors: RUNTIME_DEFAULTS.history.cachedProjectors,
  iteratorCleanupMs: RUNTIME_DEFAULTS.turns.iteratorCleanupMs,
});

function positiveNumber(value: number, fallback: number): number {
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

function positiveInteger(value: number, fallback: number): number {
  return Number.isFinite(value) && value >= 1 ? Math.floor(value) : fallback;
}

function nonNegativeInteger(value: number, fallback: number): number {
  return Number.isFinite(value) && value >= 0 ? Math.floor(value) : fallback;
}

export function resolveMediaLimits(overrides: Partial<MediaLimits> = {}): MediaLimits {
  return {
    redactDepth: nonNegativeInteger(
      overrides.redactDepth ?? DEFAULT_MEDIA_LIMITS.redactDepth,
      DEFAULT_MEDIA_LIMITS.redactDepth,
    ),
    inlineBase64MinLength: positiveInteger(
      overrides.inlineBase64MinLength ?? DEFAULT_MEDIA_LIMITS.inlineBase64MinLength,
      DEFAULT_MEDIA_LIMITS.inlineBase64MinLength,
    ),
  };
}

export function resolveSearchLimits(overrides: Partial<SearchLimits> = {}): SearchLimits {
  return {
    ftsFetchLimitCap: positiveInteger(
      overrides.ftsFetchLimitCap ?? DEFAULT_SEARCH_LIMITS.ftsFetchLimitCap,
      DEFAULT_SEARCH_LIMITS.ftsFetchLimitCap,
    ),
    ftsFetchLimitMultiplier: positiveNumber(
      overrides.ftsFetchLimitMultiplier ?? DEFAULT_SEARCH_LIMITS.ftsFetchLimitMultiplier,
      DEFAULT_SEARCH_LIMITS.ftsFetchLimitMultiplier,
    ),
  };
}

export function resolveViewLimits(overrides: Partial<ViewLimits> = {}): ViewLimits {
  return {
    compiledCacheEntries: positiveInteger(
      overrides.compiledCacheEntries ?? DEFAULT_VIEW_LIMITS.compiledCacheEntries,
      DEFAULT_VIEW_LIMITS.compiledCacheEntries,
    ),
    truncateAssistant: nonNegativeInteger(
      overrides.truncateAssistant ?? DEFAULT_VIEW_LIMITS.truncateAssistant,
      DEFAULT_VIEW_LIMITS.truncateAssistant,
    ),
    truncateUser: nonNegativeInteger(
      overrides.truncateUser ?? DEFAULT_VIEW_LIMITS.truncateUser,
      DEFAULT_VIEW_LIMITS.truncateUser,
    ),
    maxPatternLength: positiveInteger(
      overrides.maxPatternLength ?? DEFAULT_VIEW_LIMITS.maxPatternLength,
      DEFAULT_VIEW_LIMITS.maxPatternLength,
    ),
  };
}

export function resolveTranscriptLimits(overrides: Partial<TranscriptLimits> = {}): TranscriptLimits {
  return {
    maxCachedProjectors: positiveInteger(
      overrides.maxCachedProjectors ?? DEFAULT_TRANSCRIPT_LIMITS.maxCachedProjectors,
      DEFAULT_TRANSCRIPT_LIMITS.maxCachedProjectors,
    ),
    iteratorCleanupMs: nonNegativeInteger(
      overrides.iteratorCleanupMs ?? DEFAULT_TRANSCRIPT_LIMITS.iteratorCleanupMs,
      DEFAULT_TRANSCRIPT_LIMITS.iteratorCleanupMs,
    ),
  };
}
