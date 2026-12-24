/**
 * Pure subagent/background-terminal mapping rules for `codex app-server`.
 *
 * Kept free of `@dirijen/exec` and transport imports so the rules can be
 * exercised directly by the formal models in `formal/collab-terminals.tla.ts`.
 */
import type { AgentEvent } from '@dirijen/protocol/adapter';

/** Non-empty string or undefined (mirrors `@dirijen/exec`'s `str`). */
const str = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined;

/** Non-null, non-array object or undefined (mirrors `@dirijen/exec`'s `obj`). */
const obj = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

const COLLAB_SPAWN_TOOLS = new Set(['spawnAgent', 'resumeAgent', 'followupTask']);

function collabReceivers(item: Record<string, unknown>): string[] {
  const raw = Array.isArray(item['receiverThreadIds']) ? item['receiverThreadIds'] : [];
  return raw.filter((value): value is string => typeof value === 'string' && value !== '');
}

function collabTitle(item: Record<string, unknown>): string | undefined {
  const prompt = str(item['prompt']);
  if (prompt === undefined) return undefined;
  const first = prompt.trim().split(/\r?\n/, 1)[0]?.trim();
  if (!first) return undefined;
  return first.length > 80 ? `${first.slice(0, 80)}…` : first;
}

function collabAgentState(
  item: Record<string, unknown>,
  threadId: string,
): Record<string, unknown> | undefined {
  const states = obj(item['agentsStates']);
  return states ? obj(states[threadId]) : undefined;
}

function collabAgentFinished(status: string | undefined): 'ok' | 'failed' | 'cancelled' | undefined {
  if (status === 'completed') return 'ok';
  if (status === 'errored' || status === 'notFound') return 'failed';
  if (status === 'interrupted' || status === 'shutdown') return 'cancelled';
  return undefined;
}

/** Item lifecycle for `collabAgentToolCall`: spawn opens receiver subagents, other calls stay tools. */
export function collabAgentEvents(
  item: Record<string, unknown>,
  id: string,
  phase: 'started' | 'completed',
): AgentEvent[] {
  const tool = str(item['tool']) ?? '';
  const receivers = collabReceivers(item);
  const title = collabTitle(item);
  const states = obj(item['agentsStates']);
  if (COLLAB_SPAWN_TOOLS.has(tool)) {
    if (receivers.length === 0) return [];
    if (phase === 'started') {
      return receivers.map((agentId) => ({
        type: 'subagent.started',
        agentId,
        parentToolId: id,
        ...(title === undefined ? {} : { title }),
      }));
    }
    const events: AgentEvent[] = [];
    for (const agentId of receivers) {
      const status = collabAgentFinished(str(collabAgentState(item, agentId)?.['status']));
      if (status !== undefined) events.push({ type: 'subagent.finished', agentId, status });
    }
    return events;
  }
  if (phase === 'started') {
    return [
      {
        type: 'tool.call',
        id,
        name: 'collabAgentToolCall',
        title: `Agent ${tool || 'call'}`,
        input: {
          tool,
          ...(str(item['prompt']) === undefined ? {} : { prompt: str(item['prompt']) }),
          ...(receivers.length > 0 ? { receiverThreadIds: receivers } : {}),
        },
        kind: 'other',
      },
    ];
  }
  const status = str(item['status']);
  const events: AgentEvent[] = [];
  if (states) {
    for (const [agentId, raw] of Object.entries(states)) {
      const finished = collabAgentFinished(str(obj(raw)?.['status']));
      if (finished !== undefined) events.push({ type: 'subagent.finished', agentId, status: finished });
    }
  }
  const resultStatus = status === 'failed' ? 'failed' : status === 'interrupted' ? 'declined' : 'ok';
  events.push({
    type: 'tool.result',
    id,
    status: resultStatus,
    ...(states ? { result: { agentsStates: states } } : {}),
  });
  return events;
}

/** `subAgentActivity` notifications map to open/close subagent events. */
export function subAgentActivityEvents(item: Record<string, unknown>): AgentEvent[] {
  const agentId = str(item['agentThreadId']);
  if (!agentId) return [];
  const kind = str(item['kind']);
  const path = str(item['agentPath']);
  const title = path === undefined ? undefined : (path.split('/').pop() ?? path);
  if (kind === 'started') {
    return [
      {
        type: 'subagent.started',
        agentId,
        ...(title !== undefined && title !== '' ? { title } : {}),
      },
    ];
  }
  if (kind === 'completed') return [{ type: 'subagent.finished', agentId, status: 'ok' }];
  if (kind === 'interrupted') return [{ type: 'subagent.finished', agentId, status: 'cancelled' }];
  return [];
}

/** One live background terminal from `thread/backgroundTerminals/list`. */
export interface BackgroundTerminalInfo {
  processId: string;
  command?: string;
}

/** Parse the background-terminals list response, tolerating older servers. */
export function backgroundTerminalsFromList(response: unknown): BackgroundTerminalInfo[] {
  const data = obj(response)?.['data'];
  if (!Array.isArray(data)) return [];
  const terminals: BackgroundTerminalInfo[] = [];
  for (const raw of data) {
    const entry = obj(raw);
    const processId = str(entry?.['processId']);
    if (!processId) continue;
    const command = str(entry?.['command']);
    terminals.push({ processId, ...(command === undefined ? {} : { command }) });
  }
  return terminals;
}

/** Diff the live background terminals against the ones already announced. */
export function backgroundTerminalEvents(
  known: ReadonlySet<string>,
  live: readonly BackgroundTerminalInfo[],
): { events: AgentEvent[]; next: Set<string> } {
  const events: AgentEvent[] = [];
  const next = new Set<string>();
  for (const terminal of live) {
    next.add(terminal.processId);
    if (known.has(terminal.processId)) continue;
    events.push({
      type: 'task.started',
      taskId: terminal.processId,
      kind: 'shell',
      ...(terminal.command === undefined ? {} : { title: terminal.command }),
    });
  }
  for (const taskId of known) {
    if (next.has(taskId)) continue;
    events.push({ type: 'task.finished', taskId, status: 'ok' });
  }
  return { events, next };
}

/** Event kinds that carry a subagent's owning `agentId` when routed from its thread. */
const CHILD_AGENT_EVENT_TYPES = new Set([
  'text.delta',
  'thinking.delta',
  'tool.call',
  'tool.progress',
  'tool.result',
  'diff',
]);

function withAgentId(event: AgentEvent, agentId: string): AgentEvent {
  if (!CHILD_AGENT_EVENT_TYPES.has(event.type)) return event;
  return { ...event, agentId } as AgentEvent;
}

/**
 * Child thread ids announced by an item notification (`subAgentActivity` or a
 * collab spawn call's receiver threads). Returns ids to register as child
 * threads; empty for any other item.
 */
export function childThreadIdsFromItem(item: Record<string, unknown> | undefined): string[] {
  if (item === undefined) return [];
  const type = str(item['type']);
  if (type === 'subAgentActivity') {
    const childThread = str(item['agentThreadId']);
    return childThread ? [childThread] : [];
  }
  if (type !== 'collabAgentToolCall') return [];
  const tool = str(item['tool']);
  if (tool !== 'spawnAgent' && tool !== 'resumeAgent' && tool !== 'followupTask') return [];
  const receivers = Array.isArray(item['receiverThreadIds']) ? item['receiverThreadIds'] : [];
  const ids: string[] = [];
  for (const value of receivers) {
    const childThread = str(value);
    if (childThread) ids.push(childThread);
  }
  return ids;
}

/**
 * Route one notification from a known child thread: child turn-boundary and
 * usage events are dropped (they never close the parent turn), and remaining
 * events are stamped with the child's `agentId` where the event kind carries
 * one. Returns null when the event must be dropped.
 */
export function childThreadEventFor(event: AgentEvent, agentId: string): AgentEvent | null {
  if (event.type === 'turn.completed' || event.type === 'turn.started' || event.type === 'usage') {
    return null;
  }
  return withAgentId(event, agentId);
}
