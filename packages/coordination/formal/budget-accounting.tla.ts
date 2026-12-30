/**
 * DIRECT — exercises `packages/coordination/src/budget/accounting.ts` (`meterEvent`,
 * `addSpend`) over one scripted session, delivered live and replayed.
 *
 * State: the persisted session cursor, the run total, the newest event delivered,
 * the adapter's cost style, and whether the session joined the run late.
 * Actions: `start` (pick the style and join point), `deliver` (the next event, or any
 * earlier one again, as a replay after a restart or a lagged stream does).
 * Bounds: 8 events (request reports, a repeated turn end, a context-only report, a turn
 * total, a silent turn, an abandoned turn); 2 cost styles; 2 join points.
 * Exclusions: SQL persistence and transactions, the runtime history port, the gate and
 * announcements (`test/budget.test.ts`), token arithmetic per adapter and status
 * (`test/budget.property.test.ts`).
 *
 * Properties: the total always equals what the events up to the newest delivered one
 * cost, however often earlier ones are redelivered (each counts once, so the total
 * never goes down); events from before the join add nothing.
 */
import {
  addSpend,
  type MeteredEvent,
  meterEvent,
  NO_SPEND,
  newSessionMeter,
  type SessionMeter,
  type Spend,
} from '../src/budget/accounting.ts';
import { UNVERIFIED_USAGE_PROFILE, type UsageProfile } from '../src/budget/profiles.ts';

type Index = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;
type Style = 'per-turn' | 'session-total';

let meter: SessionMeter = newSessionMeter(0);
let total: Spend = NO_SPEND;
let newest = 0;
let style: Style = 'per-turn';
let late = false;

const eventAt = (index: Index): MeteredEvent => {
  const base = { seq: index, at: index };
  if (index === 1) {
    return { ...base, turnKey: 't1', turnEnd: false, usage: { inputTokens: 10, costUsd: 0.01 } };
  }
  if (index === 2) {
    return { ...base, turnKey: 't1', turnEnd: false, usage: { inputTokens: 5, costUsd: 0.02 } };
  }
  if (index === 3) {
    return { ...base, turnKey: 't1', turnEnd: true, usage: { inputTokens: 5, costUsd: 0.02 } };
  }
  if (index === 4) return { ...base, turnKey: 't2', turnEnd: false, usage: { contextTokens: 9 } };
  if (index === 5) {
    return { ...base, turnKey: 't2', turnEnd: true, usage: { inputTokens: 20, costUsd: 0.05 } };
  }
  if (index === 6) return { ...base, turnKey: 't3', turnEnd: true };
  if (index === 7) return { ...base, turnKey: 't4', turnEnd: false, usage: { inputTokens: 1 } };
  return { ...base, turnKey: 't5', turnEnd: true, usage: { inputTokens: 2 } };
};

const profile = (): UsageProfile => ({ ...UNVERIFIED_USAGE_PROFILE, costReport: style });

export const start = (nextStyle: Style, joinsLate: boolean) => {
  if (newest !== 0) return;
  style = nextStyle;
  late = joinsLate;
  meter = newSessionMeter(joinsLate ? 4 : 0);
};

export const deliver = (index: Index) => {
  if (index > newest + 1) return;
  if (index > newest) newest = index;
  const applied = meterEvent(meter, eventAt(index), profile());
  if (applied === null) return;
  meter = applied.meter;
  total = addSpend(total, applied.spend);
};

/** Oracle tables, written out by hand: totals after the first `count` events. */
const tokensAfter = (count: number): number => {
  if (count <= 0) return 0;
  if (count === 1) return 10;
  if (count <= 4) return 15;
  if (count <= 6) return 35;
  return count === 7 ? 36 : 38;
};

const costAfter = (count: number): number => {
  if (count <= 0) return 0;
  if (count === 1) return 10_000;
  if (count <= 4) return style === 'per-turn' ? 30_000 : 20_000;
  return style === 'per-turn' ? 80_000 : 50_000;
};

/** Events 1..3 happened before a late session joined the run. */
const uncounted = (): number => (late && newest > 3 ? 3 : late ? newest : 0);

export const tokensCountedOnce = () => total.tokens === tokensAfter(newest) - tokensAfter(uncounted());

export const costCountedOnce = () => total.costMicros === costAfter(newest) - costAfter(uncounted());

export const silentTurnsAreMissed = () => {
  const silent = (newest >= 6 ? 1 : 0) + (newest >= 8 ? 1 : 0);
  return total.tokenTurns.missed === silent;
};

export const reportingTurnsAreRead = () => {
  const first = !late && newest >= 3 ? 1 : 0;
  const rest = (newest >= 5 ? 1 : 0) + (newest >= 8 ? 1 : 0);
  return total.tokenTurns.read === first + rest;
};
