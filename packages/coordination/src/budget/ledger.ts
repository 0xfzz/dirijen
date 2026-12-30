/**
 * The persisted side of spend budgets: settings, run totals, per-session cursors
 * and the payment chain. Every operation is synchronous, so the start gate can
 * run inside a store transaction.
 */
import type { StreamItem } from '@dirijen/protocol';
import type { CoordStore } from '../store.ts';
import type { ParticipantId } from '../types.ts';
import { addSpend, meterEvent, NO_SPEND, newSessionMeter, type Spend } from './accounting.ts';
import { effectiveLimit, patchSettings, type RunBudgetPatch, type RunBudgetSettings } from './limits.ts';
import type { UsageProfileRegistry } from './profiles.ts';
import { type BudgetRecord, decodeBudgetRecord, decodeSessionMeter } from './records.ts';
import {
  BUDGET_DIMENSIONS,
  type BudgetDimension,
  type BudgetDimensionStatus,
  dimensionStatus,
  type RunBudgetStatus,
} from './status.ts';

/** The row holding the host default; no participant id can collide with it. */
const HOST_DEFAULT_KEY = '*';

export interface Exhaustion {
  /** The run in the payment chain that is out, which may not be the one asked about. */
  readonly rootId: ParticipantId;
  readonly dimension: BudgetDimension;
}

export interface BudgetLedger {
  status(rootId: ParticipantId): RunBudgetStatus;
  /** The run and every run that pays for it, nearest first. */
  payers(rootId: ParticipantId): ParticipantId[];
  exhausted(rootId: ParticipantId): Exhaustion | undefined;
  /** Apply one item to its session cursor and run totals, in one transaction. */
  apply(item: StreamItem): void;
  /** Start counting a session's spend from `since`. */
  rebind(sessionId: string, since: number): void;
  billTo(rootId: ParticipantId, payerId: ParticipantId): void;
  patchRun(rootId: ParticipantId, patch: RunBudgetPatch): void;
  hostDefault(): RunBudgetSettings;
  patchHostDefault(patch: RunBudgetPatch): RunBudgetSettings;
  /** Read and rewrite one run's row atomically. */
  update<T>(rootId: ParticipantId, change: (record: BudgetRecord) => [BudgetRecord, T]): T;
}

export function createBudgetLedger(store: CoordStore, profiles: UsageProfileRegistry): BudgetLedger {
  const read = (key: string): BudgetRecord => decodeBudgetRecord(store.getBudgetRecord(key), key);
  const write = (key: string, record: BudgetRecord): void =>
    store.putBudgetRecord(key, JSON.stringify(record));

  const update = <T>(key: string, change: (record: BudgetRecord) => [BudgetRecord, T]): T =>
    store.transaction(() => {
      const current = read(key);
      const [next, result] = change(current);
      if (next !== current) write(key, next);
      return result;
    });

  const payers: BudgetLedger['payers'] = (rootId) => {
    const chain = [rootId];
    for (let next = read(rootId).billTo; next !== undefined; next = read(next).billTo) {
      if (chain.includes(next as ParticipantId)) break;
      chain.push(next as ParticipantId);
    }
    return chain;
  };

  const status: BudgetLedger['status'] = (rootId) => {
    const record = read(rootId);
    const host = read(HOST_DEFAULT_KEY).settings;
    const ids = new Set(record.adapters);
    for (const participant of store.listParticipants({ rootId })) {
      if (participant.adapterId !== null) ids.add(participant.adapterId);
    }
    const adapters = [...ids].sort().map((id) => ({ id, profile: profiles.get(id) }));
    const entry = (dimension: BudgetDimension): BudgetDimensionStatus =>
      dimensionStatus(dimension, effectiveLimit(dimension, record.settings, host), record.spend, adapters);
    return { rootId, tokens: entry('tokens'), costUsd: entry('costUsd') };
  };

  const exhausted: BudgetLedger['exhausted'] = (rootId) => {
    for (const payer of payers(rootId)) {
      const current = status(payer);
      const dimension = BUDGET_DIMENSIONS.find((candidate) => current[candidate].exhausted);
      if (dimension !== undefined) return { rootId: payer, dimension };
    }
    return undefined;
  };

  const charge = (rootId: ParticipantId, spend: Spend, adapterId: string): void => {
    for (const payer of payers(rootId)) {
      const record = read(payer);
      write(payer, {
        ...record,
        spend: addSpend(record.spend, spend),
        adapters: [...new Set([...record.adapters, adapterId])],
      });
    }
  };

  const apply: BudgetLedger['apply'] = (item) => {
    if (item.stream !== 'agent') return;
    const { event, sessionId } = item;
    if (event.type !== 'usage' && event.type !== 'turn.completed') return;
    store.transaction(() => {
      const participant = store.getParticipantBySessionId(sessionId);
      if (participant === null) return;
      const meter =
        decodeSessionMeter(store.getUsageCursor(sessionId), sessionId) ??
        newSessionMeter(participant.createdAt);
      const applied = meterEvent(
        meter,
        {
          seq: item.seq,
          at: item.at,
          turnKey: item.turnId ?? '',
          turnEnd: event.type === 'turn.completed',
          usage: event.type === 'usage' ? event : event.usage,
        },
        profiles.get(item.adapterId),
      );
      if (applied === null) return;
      store.putUsageCursor(sessionId, JSON.stringify(applied.meter));
      if (applied.spend !== NO_SPEND) charge(participant.rootId, applied.spend, item.adapterId);
    });
  };

  return {
    status,
    payers,
    exhausted,
    apply,
    rebind(sessionId, since) {
      const meter = decodeSessionMeter(store.getUsageCursor(sessionId), sessionId) ?? newSessionMeter(since);
      store.putUsageCursor(sessionId, JSON.stringify({ ...meter, since, turn: null }));
    },
    billTo(rootId, payerId) {
      if (payers(payerId).includes(rootId)) return;
      update(rootId, (record) => [{ ...record, billTo: payerId }, undefined]);
    },
    patchRun(rootId, patch) {
      update(rootId, (record) => [{ ...record, settings: patchSettings(record.settings, patch) }, undefined]);
    },
    hostDefault: () => read(HOST_DEFAULT_KEY).settings,
    patchHostDefault: (patch) =>
      update(HOST_DEFAULT_KEY, (record) => {
        const settings = patchSettings(record.settings, patch);
        return [{ ...record, settings }, settings];
      }),
    update,
  };
}
