/**
 * Pure read model of one run's budget: what was spent, the limit, and whether
 * the limit can actually be enforced with what the run's harnesses report.
 */
import { MICROS_PER_USD, type Spend, type TurnCount } from './accounting.ts';
import type { UsageProfile } from './profiles.ts';

export const BUDGET_DIMENSIONS = ['tokens', 'costUsd'] as const;
export type BudgetDimension = (typeof BUDGET_DIMENSIONS)[number];

/** `partial`: the total is a lower bound. `unenforceable`: nothing has been reported to compare. */
export type BudgetEnforcement = 'enforced' | 'partial' | 'unenforceable';

export interface BudgetDimensionStatus {
  readonly used: number;
  readonly limit: number | null;
  readonly exhausted: boolean;
  readonly enforcement: BudgetEnforcement;
  /** Why enforcement is not complete; empty when it is. */
  readonly reasons: readonly string[];
}

export interface RunBudgetStatus {
  readonly rootId: string;
  readonly tokens: BudgetDimensionStatus;
  readonly costUsd: BudgetDimensionStatus;
}

export interface AdapterUsage {
  readonly id: string;
  readonly profile: UsageProfile;
}

interface DimensionSpec {
  readonly used: (spend: Spend) => number;
  readonly turns: (spend: Spend) => TurnCount;
  /** Why this adapter's reports cannot be trusted to be complete, if anything. */
  readonly gap: (profile: UsageProfile) => string | null;
  /** `true`: this adapter never reports the dimension at all. */
  readonly blind: (profile: UsageProfile) => boolean;
  readonly label: string;
  readonly format: (value: number) => string;
}

const unverified = (profile: UsageProfile): string | null =>
  profile.verified ? null : 'has no verified usage reporting';

export const DIMENSION_SPECS: Readonly<Record<BudgetDimension, DimensionSpec>> = {
  tokens: {
    used: (spend) => spend.tokens,
    turns: (spend) => spend.tokenTurns,
    gap: (profile) =>
      profile.missesTokens ? 'reports only part of the tokens it spends' : unverified(profile),
    blind: () => false,
    label: 'token',
    format: (value) => `${Math.round(value).toLocaleString('en-US')} tokens`,
  },
  costUsd: {
    used: (spend) => spend.costMicros / MICROS_PER_USD,
    turns: (spend) => spend.costTurns,
    gap: (profile) => (profile.reportsCost ? unverified(profile) : 'reports no cost'),
    blind: (profile) => !profile.reportsCost,
    label: 'cost',
    format: (value) => `$${value.toFixed(2)}`,
  },
};

export function dimensionStatus(
  dimension: BudgetDimension,
  limit: number | null,
  spend: Spend,
  adapters: readonly AdapterUsage[],
): BudgetDimensionStatus {
  const spec = DIMENSION_SPECS[dimension];
  const used = spec.used(spend);
  const turns = spec.turns(spend);
  const reasons = adapters.flatMap(({ id, profile }) => {
    const gap = spec.gap(profile);
    return gap === null ? [] : [`adapter '${id}' ${gap}`];
  });
  if (turns.missed > 0) reasons.push(`${turns.missed} turn(s) ended without a ${spec.label} report`);
  const onlyBlind = adapters.length > 0 && adapters.every(({ profile }) => spec.blind(profile));
  const nothingRead = turns.read === 0 && (turns.missed > 0 || onlyBlind);
  return {
    used,
    limit,
    exhausted: limit !== null && used >= limit,
    enforcement: reasons.length === 0 ? 'enforced' : nothingRead ? 'unenforceable' : 'partial',
    reasons,
  };
}

export function describeSpend(dimension: BudgetDimension, status: BudgetDimensionStatus): string {
  const { format } = DIMENSION_SPECS[dimension];
  return `${format(status.used)} of ${status.limit === null ? 'no limit' : format(status.limit)}`;
}

/** One line per limited dimension, for people reading a terminal. */
export function formatBudgetStatus(status: RunBudgetStatus): string[] {
  return BUDGET_DIMENSIONS.flatMap((dimension) => {
    const entry = status[dimension];
    if (entry.limit === null) return [];
    const reached = entry.exhausted ? ' REACHED' : '';
    const gaps =
      entry.enforcement === 'enforced' ? '' : ` (${entry.enforcement}: ${entry.reasons.join('; ')})`;
    return [`budget ${describeSpend(dimension, entry)}${reached}${gaps}`];
  });
}

/** The host default as a startup line, or `null` when runs are unlimited. */
export function formatHostBudget(
  settings: Partial<Record<BudgetDimension, number | 'off' | undefined>>,
): string | null {
  const limits = BUDGET_DIMENSIONS.flatMap((dimension) => {
    const value = settings[dimension];
    return typeof value === 'number' ? [DIMENSION_SPECS[dimension].format(value)] : [];
  });
  if (limits.length === 0) return null;
  return `run budget: ${limits.join(' and ')} per run (kept until changed with --run-token-budget / --run-cost-budget; 'off' removes it)`;
}
