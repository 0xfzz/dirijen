/**
 * Budget settings and their operator-facing parsing. A setting is a positive
 * number or `off`; an absent setting inherits from the level above.
 */
import { CoordError } from '../types.ts';
import { MICROS_PER_USD } from './accounting.ts';
import { BUDGET_DIMENSIONS, type BudgetDimension } from './status.ts';

export type BudgetSetting = number | 'off';

export interface RunBudgetSettings {
  readonly tokens?: BudgetSetting | undefined;
  readonly costUsd?: BudgetSetting | undefined;
}

/** `null` clears a setting so it inherits again; an absent key leaves it unchanged. */
export interface RunBudgetPatch {
  readonly tokens?: BudgetSetting | null | undefined;
  readonly costUsd?: BudgetSetting | null | undefined;
}

/** Argv flags that set the host default, shared by every host that accepts them. */
export const RUN_BUDGET_FLAGS = { tokens: 'run-token-budget', costUsd: 'run-cost-budget' } as const;

const VALID: Readonly<Record<BudgetDimension, (value: number) => boolean>> = {
  tokens: (value) => Number.isSafeInteger(value) && value > 0,
  costUsd: (value) => Number.isFinite(value) && value >= 1 / MICROS_PER_USD && value <= 1e9,
};
const EXPECTED: Readonly<Record<BudgetDimension, string>> = {
  tokens: 'a positive whole number of tokens',
  costUsd: 'a positive amount in USD',
};

export function assertBudgetSetting(dimension: BudgetDimension, value: BudgetSetting): void {
  if (value === 'off' || VALID[dimension](value)) return;
  throw new CoordError('INVALID_STATE', `${dimension} budget must be ${EXPECTED[dimension]} or 'off'`);
}

/** Parse an argv value; a typo must stop startup rather than leave spend unbounded. */
export function parseBudgetFlag(dimension: BudgetDimension, text: string): BudgetSetting {
  const trimmed = text.trim();
  if (trimmed === 'off') return 'off';
  const value = /^\d+(\.\d+)?$/.test(trimmed) ? Number(trimmed) : Number.NaN;
  if (!VALID[dimension](value)) {
    throw new CoordError(
      'INVALID_STATE',
      `--${RUN_BUDGET_FLAGS[dimension]} must be ${EXPECTED[dimension]} or 'off', got '${text}'`,
    );
  }
  return value;
}

/** Read the host-default flags through a caller's argv lookup; `undefined` when neither is given. */
export function parseBudgetFlags(read: (flag: string) => string | undefined): RunBudgetPatch | undefined {
  const patch: { tokens?: BudgetSetting; costUsd?: BudgetSetting } = {};
  for (const dimension of BUDGET_DIMENSIONS) {
    const text = read(RUN_BUDGET_FLAGS[dimension]);
    if (text !== undefined) patch[dimension] = parseBudgetFlag(dimension, text);
  }
  return Object.keys(patch).length > 0 ? patch : undefined;
}

export function patchSettings(current: RunBudgetSettings, patch: RunBudgetPatch): RunBudgetSettings {
  const merged: { tokens?: BudgetSetting | undefined; costUsd?: BudgetSetting | undefined } = { ...current };
  for (const dimension of BUDGET_DIMENSIONS) {
    const next = patch[dimension];
    if (next === null) delete merged[dimension];
    else if (next !== undefined) {
      assertBudgetSetting(dimension, next);
      merged[dimension] = next;
    }
  }
  return merged;
}

/** A run's own setting wins over the host default; `off` or neither means no limit. */
export function effectiveLimit(
  dimension: BudgetDimension,
  run: RunBudgetSettings,
  host: RunBudgetSettings,
): number | null {
  const setting = run[dimension] ?? host[dimension];
  return typeof setting === 'number' ? setting : null;
}
