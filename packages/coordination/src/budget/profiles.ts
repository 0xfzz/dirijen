/**
 * How each harness's usage reports add up. Harnesses report usage differently, so
 * a spend budget needs these facts per adapter. An adapter without an entry is
 * unverified: its spend still counts, and the budget is shown as only partly
 * enforced.
 */

export interface UsageProfile {
  /** `false`: nobody has checked what this harness reports. */
  readonly verified: boolean;
  /** `true`: its token reports are known to leave some spend out. */
  readonly missesTokens: boolean;
  /** `false`: this harness reports no cost, so a cost budget cannot see its spend. */
  readonly reportsCost: boolean;
  /** `per-turn`: cost reports add up. `session-total`: each one is the session's running total. */
  readonly costReport: 'per-turn' | 'session-total';
  /** `true`: `inputTokens` already contains cached and cache-write tokens. */
  readonly cacheInInput: boolean;
  /** `true`: `reasoningTokens` are not part of `outputTokens`. */
  readonly reasoningSeparate: boolean;
}

const COMPLETE: UsageProfile = {
  verified: true,
  missesTokens: false,
  reportsCost: true,
  costReport: 'per-turn',
  cacheInInput: false,
  reasoningSeparate: false,
};

/** Counts everything it is told: overcounting stops a run early, undercounting never stops it. */
export const UNVERIFIED_USAGE_PROFILE: UsageProfile = { ...COMPLETE, verified: false };

export const BUILTIN_USAGE_PROFILES: Readonly<Record<string, UsageProfile>> = {
  claude: COMPLETE,
  codex: { ...COMPLETE, reportsCost: false, cacheInInput: true },
  pi: COMPLETE,
  // A turn's usage covers only its last model request.
  opencode: { ...COMPLETE, missesTokens: true, costReport: 'session-total', reasoningSeparate: true },
  agy: { ...COMPLETE, reportsCost: false, costReport: 'session-total' },
  commandcode: { ...UNVERIFIED_USAGE_PROFILE, costReport: 'session-total' },
};

export class UsageProfileRegistry {
  private readonly entries: Map<string, UsageProfile>;

  constructor(seed: Readonly<Record<string, UsageProfile>> = BUILTIN_USAGE_PROFILES) {
    this.entries = new Map(Object.entries(seed));
  }

  register(adapterId: string, profile: UsageProfile): void {
    this.entries.set(adapterId, profile);
  }

  get(adapterId: string): UsageProfile {
    return this.entries.get(adapterId) ?? UNVERIFIED_USAGE_PROFILE;
  }
}
