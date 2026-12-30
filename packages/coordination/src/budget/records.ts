/**
 * Persisted budget rows. A row that cannot be read throws rather than decoding
 * to zero spend, which would silently reopen an exhausted run.
 */
import * as v from 'valibot';
import { CoordError } from '../types.ts';
import { NO_SPEND, type SessionMeter, type Spend } from './accounting.ts';
import type { RunBudgetSettings } from './limits.ts';
import type { BudgetDimension, BudgetEnforcement } from './status.ts';

export interface BudgetRecord {
  readonly settings: RunBudgetSettings;
  readonly spend: Spend;
  /** Another run that also pays for this one: the run of the agent that created it. */
  readonly billTo?: string | undefined;
  /** Adapters that have reported in this run. */
  readonly adapters: readonly string[];
  /** What was already announced, so each fact is journalled once. */
  readonly announced: {
    readonly exhausted: Readonly<Partial<Record<BudgetDimension, number | undefined>>>;
    readonly unenforced: Readonly<Partial<Record<BudgetDimension, BudgetEnforcement | undefined>>>;
  };
}

export const emptyBudgetRecord = (): BudgetRecord => ({
  settings: {},
  spend: NO_SPEND,
  adapters: [],
  announced: { exhausted: {}, unenforced: {} },
});

const amount = v.pipe(v.number(), v.finite(), v.minValue(0));
const setting = v.union([amount, v.literal('off')]);
const enforcement = v.picklist(['enforced', 'partial', 'unenforceable']);
const turnCount = v.object({ read: amount, missed: amount });
const reading = v.object({ tokens: v.nullable(amount), costMicros: v.nullable(amount) });

const recordSchema = v.object({
  settings: v.object({ tokens: v.optional(setting), costUsd: v.optional(setting) }),
  spend: v.object({ tokens: amount, costMicros: amount, tokenTurns: turnCount, costTurns: turnCount }),
  adapters: v.array(v.string()),
  billTo: v.optional(v.string()),
  announced: v.object({
    exhausted: v.object({ tokens: v.optional(amount), costUsd: v.optional(amount) }),
    unenforced: v.object({ tokens: v.optional(enforcement), costUsd: v.optional(enforcement) }),
  }),
});

const meterSchema = v.object({
  seq: v.number(),
  at: v.number(),
  since: v.number(),
  costTotalMicros: v.nullable(amount),
  turn: v.nullable(v.object({ key: v.string(), request: reading, final: reading })),
});

function decode<T>(schema: v.GenericSchema<unknown, T>, raw: string, what: string): T {
  try {
    return v.parse(schema, JSON.parse(raw));
  } catch {
    throw new CoordError('INVALID_STATE', `${what} is unreadable; refusing to guess the spend`);
  }
}

export const decodeBudgetRecord = (raw: string | null, key: string): BudgetRecord =>
  raw === null ? emptyBudgetRecord() : decode(recordSchema, raw, `budget record '${key}'`);

export const decodeSessionMeter = (raw: string | null, sessionId: string): SessionMeter | null =>
  raw === null ? null : decode(meterSchema, raw, `usage cursor '${sessionId}'`);
