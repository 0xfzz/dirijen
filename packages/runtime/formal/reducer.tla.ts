/**
 * DIRECT — exercises `packages/runtime/src/sessions/session/reducer.ts`
 * (`createEventReducer`: usage/quota partial merges, turn completion,
 * compaction token handling, permission attention, error/title/session start).
 *
 * State: session state (`working|idle|blocked`), pending-attention flag,
 * partial usage fields (`usageContext`/`usageWindow`), two shaped quota windows
 * (`qA` 5h / `qB` 10m status+used), title/error/session-start mirrors,
 * `lastAction`, and a 2-operation budget.
 * Bounds: at most 2 reducer events; fields use small literal domains
 * (`0` means omitted, usage 10/20, window 100/200, quota used 10/20).
 * Properties: partial usage never erases known fields; per-window quota merges
 * only their own key and defaults status to allowed; cancelled turns ignore
 * late usage; compaction completed updates or clears contextTokens while
 * keeping contextWindow; errors record messages; empty-title rule; session
 * start clears forkFrom/nativeId; permission requests block working sessions.
 * Exclusions: `session.started` model/mode learning beyond native/fork, MCP
 * status merge, commands/config replacement arrays, bus subscriber effects.
 */

import type { Session } from '@dirijen/protocol';
import { TLA } from 'tla-ts';
import { createEventReducer } from '../src/sessions/session/reducer.ts';

type SState = 'idle' | 'working' | 'blocked';
type UsageContext = 0 | 10 | 20;
type UsageWindow = 0 | 100 | 200;
type QuotaStatus = 'none' | 'allowed' | 'warning';
type QuotaUsed = 0 | 10 | 20;
type Action =
  | 'none'
  | 'permission'
  | 'usage'
  | 'quota'
  | 'turn_completed'
  | 'compaction'
  | 'error'
  | 'info'
  | 'session_started';

let sessionState: SState = 'working';
let pending: 0 | 1 = 0;
let usageContext: UsageContext = 0;
let usageWindow: UsageWindow = 0;
let qAStatus: QuotaStatus = 'none';
let qAUsed: QuotaUsed = 0;
let qBStatus: QuotaStatus = 'none';
let qBUsed: QuotaUsed = 0;
let title: 'none' | 'A' | 'B' = 'none';
let error: 'none' | 'boom' = 'none';
let forkFrom = true;
let nativeId = false;
let ops: 0 | 1 | 2 = 0;
let lastAction: Action = 'none';
let lastUsageCtx: UsageContext = 0;
let lastUsageWin: UsageWindow = 0;
let lastQuotaWindow: 'none' | 'A' | 'B' = 'none';
let lastQuotaStatus: 'omit' | 'warning' | 'none' = 'none';
let lastQuotaUsed: QuotaUsed = 0;
let lastTurnReason: 'none' | 'cancelled' | 'end_turn' = 'none';
let lastCompactionAfter: 0 | 20 = 0;
let lastInfoTitle: 'none' | 'A' | 'B' = 'none';

let touched = false;

const makeSession = (): Session => {
  const usage =
    usageContext === 0 && usageWindow === 0
      ? undefined
      : {
          ...(usageContext !== 0 ? { contextTokens: usageContext } : {}),
          ...(usageWindow !== 0 ? { contextWindow: usageWindow } : {}),
        };
  const quota: Array<{
    limitType: string;
    windowSeconds: number;
    status: 'allowed' | 'warning';
    usedPercent: number;
  }> = [];
  if (qAStatus !== 'none') {
    quota.push({ limitType: '5h', windowSeconds: 3600, status: qAStatus, usedPercent: qAUsed });
  }
  if (qBStatus !== 'none') {
    quota.push({ limitType: '10m', windowSeconds: 600, status: qBStatus, usedPercent: qBUsed });
  }
  return {
    id: 's1',
    state: sessionState,
    pendingAttention: pending === 1 ? ['r1'] : [],
    ...(usage !== undefined ? { usage } : {}),
    ...(quota.length > 0 ? { quota } : {}),
    ...(title !== 'none' ? { title } : {}),
    ...(error !== 'none' ? { error } : {}),
    forkFrom: forkFrom ? 'fork_1' : null,
    nativeId: nativeId ? 'native_1' : null,
  } as unknown as Session;
};

const lifecycle = {
  setState: (session: Session, next: SState) => {
    session.state = next;
  },
  touch: () => {
    touched = true;
  },
} as unknown as Parameters<typeof createEventReducer>[0]['lifecycle'];

const reduce = createEventReducer({
  bus: {
    publishRuntime: () => undefined,
    publishAgent: () => ({ seq: 1, stream: 'runtime' }),
    itemsFor: () => [],
    history: () => [],
    subscribe: () => ({ next: async () => ({ done: true, value: undefined }) }),
    close: () => {},
  } as unknown as Parameters<typeof createEventReducer>[0]['bus'],
  lifecycle,
  models: {
    list: async () => [],
    assertKnown: async () => undefined,
    learn: () => {},
    invalidate: () => {},
  } as unknown as Parameters<typeof createEventReducer>[0]['models'],
});

const readBack = (session: Session, wasTouched: boolean): void => {
  sessionState = session.state as SState;
  pending = session.pendingAttention.length > 0 ? 1 : 0;
  usageContext = (session.usage?.contextTokens ?? 0) as UsageContext;
  usageWindow = (session.usage?.contextWindow ?? 0) as UsageWindow;
  qAStatus = 'none';
  qAUsed = 0;
  qBStatus = 'none';
  qBUsed = 0;
  for (const window of session.quota ?? []) {
    if (window.limitType === '5h' && window.status !== 'allowed' && window.status !== 'warning') continue;
    if (window.limitType === '5h') {
      qAStatus = window.status as QuotaStatus;
      qAUsed = (window.usedPercent ?? 0) as QuotaUsed;
    }
    if (window.limitType === '10m' && (window.status === 'allowed' || window.status === 'warning')) {
      qBStatus = window.status;
      qBUsed = (window.usedPercent ?? 0) as QuotaUsed;
    }
  }
  title = session.title === 'A' || session.title === 'B' ? session.title : 'none';
  error = session.error === 'boom' ? 'boom' : 'none';
  forkFrom = session.forkFrom !== null && session.forkFrom !== undefined;
  nativeId = session.nativeId !== null && session.nativeId !== undefined;
  lastTouched = wasTouched;
};

let lastTouched = false;

export const requestPermission = () => {
  if (ops >= 2) return;
  ops = (ops + 1) as 0 | 1 | 2;
  lastAction = 'permission';
  lastTouched = false;
  touched = false;
  const session = makeSession();
  reduce(session, {
    type: 'permission.request',
    request: {
      id: 'r1',
      sessionId: 's1',
      generation: 1,
      kind: 'permission',
      title: 't',
      createdAt: 1,
      canDefer: true,
    },
  } as unknown as Parameters<typeof reduce>[1]);
  readBack(session, touched);
};

export const reportUsage = (ctx: UsageContext, win: UsageWindow) => {
  if (ops >= 2) return;
  ops = (ops + 1) as 0 | 1 | 2;
  lastAction = 'usage';
  lastUsageCtx = ctx;
  lastUsageWin = win;
  lastTouched = false;
  touched = false;
  const session = makeSession();
  reduce(session, {
    type: 'usage',
    ...(ctx !== 0 ? { contextTokens: ctx } : {}),
    ...(win !== 0 ? { contextWindow: win } : {}),
  } as unknown as Parameters<typeof reduce>[1]);
  readBack(session, touched);
};

export const reportQuota = (window: 'A' | 'B', status: 'omit' | 'warning', used: QuotaUsed) => {
  if (ops >= 2) return;
  ops = (ops + 1) as 0 | 1 | 2;
  lastAction = 'quota';
  lastQuotaWindow = window;
  lastQuotaStatus = status;
  lastQuotaUsed = used;
  lastTouched = false;
  touched = false;
  const session = makeSession();
  reduce(session, {
    type: 'quota',
    limitType: window === 'A' ? '5h' : '10m',
    windowSeconds: window === 'A' ? 3600 : 600,
    ...(status === 'warning' ? { status: 'warning' } : {}),
    ...(used !== 0 ? { usedPercent: used } : {}),
  } as unknown as Parameters<typeof reduce>[1]);
  readBack(session, touched);
};

export const completeTurn = (reason: 'cancelled' | 'end_turn', ctx: UsageContext) => {
  if (ops >= 2) return;
  ops = (ops + 1) as 0 | 1 | 2;
  lastAction = 'turn_completed';
  lastTurnReason = reason;
  lastUsageCtx = ctx;
  lastTouched = false;
  touched = false;
  const session = makeSession();
  reduce(session, {
    type: 'turn.completed',
    stopReason: reason,
    ...(ctx !== 0 ? { usage: { contextTokens: ctx } } : {}),
  } as unknown as Parameters<typeof reduce>[1]);
  readBack(session, touched);
};

export const completeCompaction = (after: 0 | 20) => {
  if (ops >= 2) return;
  ops = (ops + 1) as 0 | 1 | 2;
  lastAction = 'compaction';
  lastCompactionAfter = after;
  lastTouched = false;
  touched = false;
  const session = makeSession();
  reduce(session, {
    type: 'compaction',
    status: 'completed',
    ...(after !== 0 ? { tokensAfter: after } : {}),
  } as unknown as Parameters<typeof reduce>[1]);
  readBack(session, touched);
};

export const recordError = () => {
  if (ops >= 2) return;
  ops = (ops + 1) as 0 | 1 | 2;
  lastAction = 'error';
  lastTouched = false;
  touched = false;
  const session = makeSession();
  reduce(session, { type: 'error', message: 'boom', fatal: false } as unknown as Parameters<
    typeof reduce
  >[1]);
  readBack(session, touched);
};

export const recordInfo = (nextTitle: 'A' | 'B') => {
  if (ops >= 2) return;
  ops = (ops + 1) as 0 | 1 | 2;
  lastAction = 'info';
  lastInfoTitle = nextTitle;
  lastTouched = false;
  touched = false;
  const session = makeSession();
  reduce(session, { type: 'session.info', title: nextTitle } as unknown as Parameters<typeof reduce>[1]);
  readBack(session, touched);
};

export const recordSessionStarted = () => {
  if (ops >= 2) return;
  ops = (ops + 1) as 0 | 1 | 2;
  lastAction = 'session_started';
  lastTouched = false;
  touched = false;
  const session = makeSession();
  reduce(session, {
    type: 'session.started',
    sessionId: 'native_1',
    model: 'm1',
    modes: { available: ['m1'], current: 'm1' },
  } as unknown as Parameters<typeof reduce>[1]);
  readBack(session, touched);
};

export const opsBounded = () => ops <= 2;

export const permissionBlocksWorking = TLA.always((before: { sessionState: SState; pending: 0 | 1 }) => {
  if (lastAction !== 'permission') return true;
  if (pending !== 1) return false;
  if (before.pending === 1) return sessionState === before.sessionState;
  return sessionState === (before.sessionState === 'working' ? 'blocked' : before.sessionState);
});

export const usagePartialNeverErases = TLA.always(
  (before: { usageContext: UsageContext; usageWindow: UsageWindow }) => {
    if (lastAction !== 'usage') return true;
    const expectedContext = lastUsageCtx === 0 ? before.usageContext : lastUsageCtx;
    const expectedWindow = lastUsageWin === 0 ? before.usageWindow : lastUsageWin;
    return usageContext === expectedContext && usageWindow === expectedWindow;
  },
);

export const quotaMergesPerWindow = TLA.always(
  (before: { qAStatus: QuotaStatus; qAUsed: QuotaUsed; qBStatus: QuotaStatus; qBUsed: QuotaUsed }) => {
    if (lastAction !== 'quota' || lastQuotaWindow === 'none') return true;
    const baseStatus = lastQuotaWindow === 'A' ? before.qAStatus : before.qBStatus;
    const baseUsed = lastQuotaWindow === 'A' ? before.qAUsed : before.qBUsed;
    const expectedStatus =
      lastQuotaStatus === 'warning' ? 'warning' : baseStatus === 'none' ? 'allowed' : baseStatus;
    const expectedUsed = lastQuotaUsed === 0 ? baseUsed : lastQuotaUsed;
    if (lastQuotaWindow === 'A') {
      return (
        qAStatus === expectedStatus &&
        qAUsed === expectedUsed &&
        qBStatus === before.qBStatus &&
        qBUsed === before.qBUsed
      );
    }
    return (
      qBStatus === expectedStatus &&
      qBUsed === expectedUsed &&
      qAStatus === before.qAStatus &&
      qAUsed === before.qAUsed
    );
  },
);

export const turnCompletionRespectsCancellation = TLA.always(
  (before: { usageContext: UsageContext; usageWindow: UsageWindow }) => {
    if (lastAction !== 'turn_completed') return true;
    if (lastTurnReason === 'cancelled') {
      return usageContext === before.usageContext && usageWindow === before.usageWindow;
    }
    const expectedContext = lastUsageCtx === 0 ? before.usageContext : lastUsageCtx;
    return usageContext === expectedContext && usageWindow === before.usageWindow;
  },
);

export const compactionMovesOrClearsContext = TLA.always(
  (before: { usageContext: UsageContext; usageWindow: UsageWindow }) => {
    if (lastAction !== 'compaction') return true;
    if (lastCompactionAfter !== 0) {
      return usageContext === lastCompactionAfter && usageWindow === before.usageWindow;
    }
    return usageContext === 0 && usageWindow === before.usageWindow;
  },
);

export const errorIsRecorded = () => lastAction !== 'error' || error === 'boom';

export const infoOnlyFillsEmptyTitle = TLA.always((before: { title: 'none' | 'A' | 'B' }) => {
  if (lastAction !== 'info' || lastInfoTitle === 'none') return true;
  return title === (before.title === 'none' ? lastInfoTitle : before.title);
});

export const sessionStartClearsFork = () => lastAction !== 'session_started' || (!forkFrom && nativeId);

export const metadataTouchesLifecycle = TLA.always((before: { title: 'none' | 'A' | 'B' }) => {
  if (lastAction === 'turn_completed' || lastAction === 'compaction' || lastAction === 'session_started') {
    return lastTouched;
  }
  if (lastAction === 'info') return lastTouched === (before.title === 'none');
  return true;
});
