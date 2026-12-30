/**
 * Pure spend accounting: one session's usage events become increments to its
 * run's totals. No storage or I/O, so the rules are model-checked directly.
 *
 * - Every event is applied once: the cursor moves with the totals, so a replay
 *   after a restart or a lagged stream adds nothing.
 * - A turn's spend is the larger of the sum of its per-request reports and the
 *   total on `turn.completed`, because some harnesses send one, some the other,
 *   and some repeat the last request on the turn end.
 */
import type { Usage } from '@dirijen/protocol';
import type { UsageProfile } from './profiles.ts';

export const MICROS_PER_USD = 1_000_000;

interface Reading {
  /** `null`: nothing was reported, which is not the same as zero. */
  readonly tokens: number | null;
  readonly costMicros: number | null;
}

interface OpenTurn {
  readonly key: string;
  /** Sum of the per-request reports seen so far. */
  readonly request: Reading;
  /** What `turn.completed` carried. */
  readonly final: Reading;
}

export interface SessionMeter {
  /** Cursor: the last applied event. */
  readonly seq: number;
  readonly at: number;
  /** Events older than this belong to the session's life before it joined the run. */
  readonly since: number;
  /** Last running total from a `session-total` harness. */
  readonly costTotalMicros: number | null;
  readonly turn: OpenTurn | null;
}

export interface TurnCount {
  readonly read: number;
  /** Turns that ended without a report: the total is a lower bound. */
  readonly missed: number;
}

export interface Spend {
  readonly tokens: number;
  readonly costMicros: number;
  readonly tokenTurns: TurnCount;
  readonly costTurns: TurnCount;
}

export interface MeteredEvent {
  readonly seq: number;
  readonly at: number;
  /** The runtime's turn id, or `''` outside a turn. */
  readonly turnKey: string;
  readonly turnEnd: boolean;
  readonly usage?: Usage | undefined;
}

const NOTHING: Reading = { tokens: null, costMicros: null };
const NO_TURNS: TurnCount = { read: 0, missed: 0 };
export const NO_SPEND: Spend = { tokens: 0, costMicros: 0, tokenTurns: NO_TURNS, costTurns: NO_TURNS };

export const newSessionMeter = (since: number): SessionMeter => ({
  seq: -1,
  at: -1,
  since,
  costTotalMicros: null,
  turn: null,
});

const addTurns = (a: TurnCount, b: TurnCount): TurnCount => ({
  read: a.read + b.read,
  missed: a.missed + b.missed,
});

export const addSpend = (a: Spend, b: Spend): Spend => ({
  tokens: a.tokens + b.tokens,
  costMicros: a.costMicros + b.costMicros,
  tokenTurns: addTurns(a.tokenTurns, b.tokenTurns),
  costTurns: addTurns(a.costTurns, b.costTurns),
});

const count = (value: number | undefined): number =>
  value !== undefined && Number.isFinite(value) && value > 0 ? Math.round(value) : 0;

export function readUsage(usage: Usage | undefined, profile: UsageProfile): Reading {
  if (usage === undefined) return NOTHING;
  const { inputTokens, outputTokens, costUsd } = usage;
  const hasTokens = inputTokens !== undefined || outputTokens !== undefined;
  const cache = profile.cacheInInput ? 0 : count(usage.cachedInputTokens) + count(usage.cacheWriteTokens);
  const reasoning = profile.reasoningSeparate ? count(usage.reasoningTokens) : 0;
  const hasCost = costUsd !== undefined && Number.isFinite(costUsd) && costUsd >= 0;
  return {
    tokens: hasTokens ? count(inputTokens) + count(outputTokens) + cache + reasoning : null,
    costMicros: hasCost ? Math.round(costUsd * MICROS_PER_USD) : null,
  };
}

const plus = (a: number | null, b: number | null): number | null =>
  a === null && b === null ? null : (a ?? 0) + (b ?? 0);
const larger = (a: number | null, b: number | null): number | null =>
  a === null ? b : b === null ? a : Math.max(a, b);

const turnReading = (turn: OpenTurn): Reading => ({
  tokens: larger(turn.request.tokens, turn.final.tokens),
  costMicros: larger(turn.request.costMicros, turn.final.costMicros),
});

const sum = (a: Reading, b: Reading): Reading => ({
  tokens: plus(a.tokens, b.tokens),
  costMicros: plus(a.costMicros, b.costMicros),
});

/** Running totals only ever grow; a smaller one means the harness started over. */
const increment = (total: number, previous: number | null): number =>
  previous === null || total < previous ? total : total - previous;

function extendTurn(turn: OpenTurn, turnEnd: boolean, value: Reading, profile: UsageProfile): OpenTurn {
  if (!turnEnd) return { ...turn, request: sum(turn.request, value) };
  // Increments of a running total are all distinct spend, so the turn end adds too.
  if (profile.costReport === 'session-total') {
    return {
      ...turn,
      request: { ...turn.request, costMicros: plus(turn.request.costMicros, value.costMicros) },
      final: { tokens: value.tokens, costMicros: null },
    };
  }
  return { ...turn, final: value };
}

const turnTally = (reading: number | null): TurnCount =>
  reading === null ? { read: 0, missed: 1 } : { read: 1, missed: 0 };

/** Apply one event. `null` means the cursor is already past it. */
export function meterEvent(
  meter: SessionMeter,
  event: MeteredEvent,
  profile: UsageProfile,
): { readonly meter: SessionMeter; readonly spend: Spend } | null {
  // `at` covers a runtime whose sequence restarted after its log was lost.
  if (event.seq <= meter.seq && event.at <= meter.at) return null;
  const read = readUsage(event.usage, profile);
  const total = profile.costReport === 'session-total' ? read.costMicros : null;
  const value: Reading =
    total === null ? read : { ...read, costMicros: increment(total, meter.costTotalMicros) };
  const moved: SessionMeter = {
    ...meter,
    seq: event.seq,
    at: event.at,
    costTotalMicros: total ?? meter.costTotalMicros,
  };
  if (event.at < meter.since) return { meter: moved, spend: NO_SPEND };

  let spend = NO_SPEND;
  let turn = meter.turn;
  if (turn !== null && turn.key !== event.turnKey) {
    // The earlier turn never completed, so what it spent in full is unknown.
    if (turn.key !== '') spend = { ...NO_SPEND, tokenTurns: turnTally(null), costTurns: turnTally(null) };
    turn = null;
  }
  if (!event.turnEnd && value.tokens === null && value.costMicros === null) {
    return { meter: { ...moved, turn }, spend };
  }

  const open: OpenTurn = turn ?? { key: event.turnKey, request: NOTHING, final: NOTHING };
  const extended = extendTurn(open, event.turnEnd, value, profile);
  const before = turnReading(open);
  const after = turnReading(extended);
  spend = addSpend(spend, {
    tokens: (after.tokens ?? 0) - (before.tokens ?? 0),
    costMicros: (after.costMicros ?? 0) - (before.costMicros ?? 0),
    tokenTurns: event.turnEnd ? turnTally(after.tokens) : NO_TURNS,
    costTurns: event.turnEnd ? turnTally(after.costMicros) : NO_TURNS,
  });
  return { meter: { ...moved, turn: event.turnEnd ? null : extended }, spend };
}
