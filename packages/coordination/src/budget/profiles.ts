/**
 * Registry of how each harness's usage reports add up. Concrete adapter packages
 * declare their own `usageProfile` on `AgentAdapter` / `AdapterInfo`, keeping
 * this generic package free of harness names. An adapter without an entry is
 * unverified: its spend still counts, and the budget is shown as only partly
 * enforced.
 */
import type { UsageProfile } from '@dirijen/protocol';

export type { UsageProfile };

/** Counts everything it is told: overcounting stops a run early, undercounting never stops it. */
export const UNVERIFIED_USAGE_PROFILE: UsageProfile = {
  verified: false,
  missesTokens: false,
  reportsCost: true,
  costReport: 'per-turn',
  cacheInInput: false,
  reasoningSeparate: false,
};

export class UsageProfileRegistry {
  private readonly entries: Map<string, UsageProfile>;

  constructor(seed: Readonly<Record<string, UsageProfile>> = {}) {
    this.entries = new Map(Object.entries(seed));
  }

  has(adapterId: string): boolean {
    return this.entries.has(adapterId);
  }

  register(adapterId: string, profile: UsageProfile): void {
    this.entries.set(adapterId, profile);
  }

  get(adapterId: string): UsageProfile {
    return this.entries.get(adapterId) ?? UNVERIFIED_USAGE_PROFILE;
  }
}
