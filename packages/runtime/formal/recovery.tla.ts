/**
 * DIRECT — exercises `packages/runtime/src/sessions/session/recovery.ts`
 * (`createRecoveryMethods().recover()`) against fake store/bus/turns/clock deps
 * and a synthetic projected transcript. Recovery runs atomically.
 *
 * State: `session` record (`state`, `updatedAt`, `lastSeq`, `pendingAttention`),
 * `seq`, `taskRunning`, `subRunning`, `hasPending`, `running` (turns.isRunning),
 * closed/notice counters, stored mirrors, and `before*` snapshots of the last
 * recover with `lastRecover`.
 * Bounds: states `idle|working|blocked|starting|cancelled`; clock 0..2; bus seq
 * 0..4 (task.finished, subagent.finished, tool.result and one notice at most);
 * scenario setters are only enabled while `seq = 0`.
 * Properties: non-running recovery clears pending attention; a running session
 * keeps pending attention and is not stored/swept; non-running mid-turn states
 * become `unknown` and stamp `updatedAt`; non-mid-turn states and any state
 * under a running turn keep their state/clock; a running turn skips
 * task/subagent/tool/notice publishing and projected-message reads; open
 * tasks/subagents/tool calls are closed exactly once with one notice; the
 * tool result is published as `declined`; `lastSeq` tracks the bus; store
 * mirrors the session; a running session is not rewritten.
 * Exclusions: real SQLite/row decoding, transcript projection internals, bus
 * persistence, message/notice text.
 */
import type { AgentEvent, Session } from '@dirijen/protocol';
import type { RecoveryMethodDeps } from '../src/sessions/session/recovery.ts';
import { createRecoveryMethods } from '../src/sessions/session/recovery.ts';

type S = 'idle' | 'working' | 'blocked' | 'starting' | 'cancelled';
type Seq = 0 | 1 | 2 | 3 | 4;

let seq: Seq = 0;
let taskRunning = false;
let subRunning = false;
let hasPending = false;
let running = false;
let toolRunning = false;
let taskClosed: 0 | 1 = 0;
let subClosed: 0 | 1 = 0;
let toolClosed: 0 | 1 = 0;
let noticeCount: 0 | 1 = 0;
let storedState: S | 'unknown' = 'idle';
let storedUpdatedAt: 0 | 1 | 2 = 0;
let storedLastSeq: Seq = 0;
let lastRecover = false;
let beforeState: S = 'idle';
let beforeUpdatedAt: 0 | 1 | 2 = 0;
let beforeRunning = false;
let beforePending = false;
let beforeSeq: Seq = 0;
let beforeTaskClosed: 0 | 1 = 0;
let beforeSubClosed: 0 | 1 = 0;
let beforeToolClosed: 0 | 1 = 0;
let beforeNoticeCount: 0 | 1 = 0;
let beforeTaskOpen = false;
let beforeSubOpen = false;
let beforeToolOpen = false;
let now: 0 | 1 | 2 = 2;

const session = {
  id: 's1',
  adapterId: 'a1',
  parentSessionId: null,
  cwd: '/workspace',
  state: 'idle' as S,
  updatedAt: 0 as 0 | 1 | 2,
  lastSeq: 0,
  pendingAttention: [] as string[],
} as unknown as Session;

const taskBlock = { type: 'task', taskId: 'task_1', status: 'running' };
const subBlock = { type: 'subagent', agentId: 'sub_1', status: 'running' };
const toolBlock = { type: 'tool_call', id: 'tool_1', status: 'in_progress' };

const deps = {
  store: {
    allSessions: () => [session],
    putSession: (next: Session) => {
      storedState = next.state as S;
      storedUpdatedAt = next.updatedAt as 0 | 1 | 2;
      storedLastSeq = next.lastSeq as Seq;
    },
  },
  now: () => now,
  expirePending: (target: Session) => {
    hasPending = false;
    target.pendingAttention = [];
  },
  turns: {
    isRunning: (id: string) => running && id === 's1',
  },
  projectedMessages: (_id: string) => {
    const blocks: unknown[] = [];
    if (taskRunning && taskClosed === 0) blocks.push(taskBlock);
    if (subRunning && subClosed === 0) blocks.push(subBlock);
    if (toolRunning && toolClosed === 0) blocks.push(toolBlock);
    return blocks.length === 0 ? [] : [{ blocks }];
  },
  bus: {
    publishAgent: (input: { event: AgentEvent }) => {
      seq = (seq + 1) as Seq;
      if (input.event.type === 'task.finished') {
        taskRunning = false;
        taskClosed = 1;
      }
      if (input.event.type === 'subagent.finished') {
        subRunning = false;
        subClosed = 1;
      }
      if (
        input.event.type === 'tool.result' &&
        input.event.id === 'tool_1' &&
        input.event.status === 'declined'
      ) {
        toolRunning = false;
        toolClosed = 1;
      }
      if (input.event.type === 'notice') {
        noticeCount = 1;
      }
      return { seq, stream: 'agent' };
    },
  },
} as unknown as RecoveryMethodDeps;

const recovery = createRecoveryMethods(deps);

const resetRecoverRecord = () => {
  lastRecover = false;
  beforeState = session.state as S;
  beforeUpdatedAt = session.updatedAt as 0 | 1 | 2;
  beforeRunning = running;
  beforePending = session.pendingAttention.length > 0;
  beforeSeq = seq;
  beforeTaskClosed = taskClosed;
  beforeSubClosed = subClosed;
  beforeToolClosed = toolClosed;
  beforeNoticeCount = noticeCount;
  beforeTaskOpen = taskRunning && taskClosed === 0;
  beforeSubOpen = subRunning && subClosed === 0;
  beforeToolOpen = toolRunning && toolClosed === 0;
};

export const setSessionState = (next: S) => {
  if (seq > 0 || lastRecover) return;
  session.state = next;
  storedState = next;
  storedUpdatedAt = session.updatedAt as 0 | 1 | 2;
  resetRecoverRecord();
};

export const setPending = (next: boolean) => {
  if (seq > 0 || lastRecover) return;
  hasPending = next;
  session.pendingAttention = next ? ['att_1'] : [];
  resetRecoverRecord();
};

export const setNow = (next: 0 | 1 | 2) => {
  if (seq > 0 || lastRecover) return;
  now = next;
  resetRecoverRecord();
};

export const setRunning = (next: boolean) => {
  if (seq > 0 || lastRecover) return;
  running = next;
  resetRecoverRecord();
};

export const setTask = (next: boolean) => {
  if (seq > 0 || lastRecover || taskClosed === 1) return;
  taskRunning = next;
  resetRecoverRecord();
};

export const setSubagent = (next: boolean) => {
  if (seq > 0 || lastRecover || subClosed === 1) return;
  subRunning = next;
  resetRecoverRecord();
};

export const setTool = (next: boolean) => {
  if (seq > 0 || lastRecover || toolClosed === 1) return;
  toolRunning = next;
  resetRecoverRecord();
};

export const recover = async () => {
  if (lastRecover) return;
  beforeState = session.state as S;
  beforeUpdatedAt = session.updatedAt as 0 | 1 | 2;
  beforeRunning = running;
  beforePending = session.pendingAttention.length > 0;
  beforeSeq = seq;
  beforeTaskClosed = taskClosed;
  beforeSubClosed = subClosed;
  beforeToolClosed = toolClosed;
  beforeNoticeCount = noticeCount;
  beforeTaskOpen = taskRunning && taskClosed === 0;
  beforeSubOpen = subRunning && subClosed === 0;
  beforeToolOpen = toolRunning && toolClosed === 0;
  lastRecover = true;
  await recovery.recover();
  hasPending = session.pendingAttention.length > 0;
};

const isMidTurn = (value: S): boolean => value === 'working' || value === 'blocked' || value === 'starting';

const expectedSeqAfterRecover = (): Seq => {
  if (beforeRunning) return beforeSeq;
  const openCount = (beforeTaskOpen ? 1 : 0) + (beforeSubOpen ? 1 : 0) + (beforeToolOpen ? 1 : 0);
  if (openCount === 0) return beforeSeq;
  return (beforeSeq + openCount + 1) as Seq;
};

export const expireClearsPending = () => {
  if (!lastRecover) return true;
  if (beforeRunning) return session.pendingAttention.length > 0 === beforePending;
  return session.pendingAttention.length === 0 && !hasPending;
};

export const midTurnBecomesUnknown = () => {
  if (!lastRecover) return true;
  if (isMidTurn(beforeState)) {
    if (beforeRunning) return session.state === beforeState && session.updatedAt === beforeUpdatedAt;
    return session.state === 'unknown' && session.updatedAt === now;
  }
  return session.state === beforeState && session.updatedAt === beforeUpdatedAt;
};

export const runningSkipsTranscriptSweep = () => {
  if (!lastRecover || !beforeRunning) return true;
  return (
    taskClosed === beforeTaskClosed &&
    subClosed === beforeSubClosed &&
    toolClosed === beforeToolClosed &&
    noticeCount === beforeNoticeCount &&
    seq === beforeSeq
  );
};

/** Recovery's comment says it must never rewrite under a running turn. */
export const runningSessionIsNotRewritten = () => {
  if (!lastRecover || !beforeRunning) return true;
  return session.state === beforeState && session.updatedAt === beforeUpdatedAt;
};

export const openTasksAndSubagentsCloseOnce = () => {
  if (!lastRecover) return true;
  if (beforeRunning) {
    return (
      taskClosed === beforeTaskClosed && subClosed === beforeSubClosed && toolClosed === beforeToolClosed
    );
  }
  if (beforeTaskOpen ? taskClosed !== 1 || taskRunning : taskClosed !== beforeTaskClosed) return false;
  if (beforeSubOpen ? subClosed !== 1 || subRunning : subClosed !== beforeSubClosed) return false;
  if (beforeToolOpen ? toolClosed !== 1 || toolRunning : toolClosed !== beforeToolClosed) return false;
  return true;
};

export const noticeOnlyWithOpenWork = () =>
  noticeCount === 0 || taskClosed === 1 || subClosed === 1 || toolClosed === 1;

export const publishedSeqMatchesRecoverPlan = () => !lastRecover || seq === expectedSeqAfterRecover();

export const lastSeqTracksBus = () => session.lastSeq === seq;

export const storeMirrorsSession = () =>
  storedState === session.state && storedUpdatedAt === session.updatedAt && storedLastSeq === session.lastSeq;

export const closedCountersStayBounded = () => taskClosed + subClosed + toolClosed <= 3 && noticeCount <= 1;
