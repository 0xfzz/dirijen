/**
 * Command Code background shell/monitor task lifetimes over ACP.
 *
 * Command Code tracks background `shell_command` / `powershell` runs and
 * `monitor_command` watches under task ids, but its ACP server only translates
 * tool calls — no task lifecycle frames. This mapper reconstructs the task from
 * the tool results that do arrive: a background launch opens `task.started`,
 * `shell_output` / `monitor_events` / `shell_tasks` results carry the current
 * status and close it when settled, and a successful `kill_shell` / `task_stop`
 * closes it as cancelled.
 *
 * Built once per ACP process (`markersFor`) so its pairing maps stay local and
 * die with the session. PIDs parsed by `commandCodeTaskPid` let the transport's
 * `taskLiveness` probe close a task whose finish frame never arrives.
 */
import type { UpdateMarker } from '@dirijen/acp';
import { obj, str } from '@dirijen/harness-kit';
import type { AgentEvent } from '@dirijen/protocol/adapter';
import { textFromUpdate } from './commandcode-frames.ts';

type TaskKind = 'shell' | 'monitor';
type TaskResultStatus = 'ok' | 'failed' | 'cancelled';

interface TaskRecord {
  taskId: string;
  kind: TaskKind;
  title?: string;
}

interface SpawnCall {
  toolCallId: string;
  kind: TaskKind;
  title?: string;
}

interface TaskCall {
  toolCallId: string;
  taskId?: string;
}

interface ParsedTaskResult {
  taskId?: string;
  status?: string;
  pid?: number;
  title?: string;
}

const TERMINAL_STATUSES = new Set(['completed', 'failed', 'cancelled', 'canceled', 'declined', 'rejected']);
const SHELL_LAUNCH_PREFIX =
  /^(?:Started shell command in the background\.|The user moved this command to the background)/;
const MONITOR_LAUNCH_PREFIX = /^Monitor started\./;
const TASK_HEADER = /^Task:\s*(\S+)(?:\s*\(([^,]+),\s*([^)]+)\))?/m;
const STATUS_LINE = /^Status:\s*([A-Za-z][A-Za-z-]*)/m;
const PID_LINE = /^PID:\s*(\d+)\s*$/m;
const DESCRIPTION_LINE = /^Description:\s*(.+)$/m;
const COMMAND_LINE = /^Command:\s*(.+)$/m;
const KILLED_TASK = /stopped\s+(?:tracked\s+)?task\s+([A-Za-z0-9_-]+)/i;

function isTrue(value: unknown): boolean {
  return value === true || value === 'true';
}

function isBackgroundShellInput(input: Record<string, unknown> | undefined): boolean {
  if (!input || typeof input['command'] !== 'string') return false;
  return isTrue(input['run_in_background']) || isTrue(input['background']);
}

function isMonitorInput(title: string | undefined, input: Record<string, unknown> | undefined): boolean {
  if (!input || typeof input['command'] !== 'string') return false;
  if (isBackgroundShellInput(input)) return false;
  const lower = title?.toLowerCase();
  return (
    lower === 'monitor_command' ||
    lower?.startsWith('monitor:') === true ||
    typeof input['notify'] === 'string' ||
    typeof input['maxDurationMs'] === 'number' ||
    typeof input['checkAfterMs'] === 'number'
  );
}

function isReadTool(title: string | undefined): boolean {
  const lower = title?.toLowerCase();
  return lower === 'shell_output' || lower === 'task_output' || lower === 'monitor_events';
}

function isKillTool(title: string | undefined): boolean {
  const lower = title?.toLowerCase();
  return (
    lower === 'kill_shell' ||
    lower === 'task_stop' ||
    lower?.startsWith('kill:') === true ||
    lower?.startsWith('kill_shell:') === true
  );
}

function isShellTasksTool(title: string | undefined): boolean {
  return title?.toLowerCase() === 'shell_tasks';
}

function readTaskId(input: Record<string, unknown> | undefined): string | undefined {
  if (!input) return undefined;
  return (
    str(input['taskId']) ??
    str(input['task_id']) ??
    str(input['shell_id']) ??
    str(input['shellId']) ??
    str(input['id'])
  );
}

function parseTaskResult(text: string | undefined): ParsedTaskResult | undefined {
  if (!text) return undefined;
  const header = TASK_HEADER.exec(text);
  const status = STATUS_LINE.exec(text)?.[1] ?? header?.[3]?.trim();
  const pid = PID_LINE.exec(text)?.[1];
  const title = DESCRIPTION_LINE.exec(text)?.[1]?.trim() ?? COMMAND_LINE.exec(text)?.[1]?.trim();
  if (!header && status === undefined && pid === undefined) return undefined;
  return {
    ...(header?.[1] ? { taskId: header[1] } : {}),
    ...(status !== undefined ? { status } : {}),
    ...(pid !== undefined ? { pid: Number(pid) } : {}),
    ...(title !== undefined && title !== '' ? { title } : {}),
  };
}

function taskResultStatus(raw: string | undefined): TaskResultStatus | undefined {
  if (!raw) return undefined;
  const word = raw
    .trim()
    .toLowerCase()
    .split(/[\s,]+/)[0];
  if (word === 'running' || word === 'pending' || word === 'starting') return undefined;
  if (word === 'completed' || word === 'finished' || word === 'ok' || word === 'exited') return 'ok';
  if (word === 'failed' || word === 'error') return 'failed';
  if (word === 'stopped' || word === 'killed' || word === 'cancelled' || word === 'canceled') {
    return 'cancelled';
  }
  return undefined;
}

/**
 * `taskLiveness.pidFromUpdate`: a background shell/monitor launch result names
 * both its task id and its PID.
 */
export function commandCodeTaskPid(update: Record<string, unknown>): { taskId: string; pid: number } | null {
  if (str(update['sessionUpdate']) !== 'tool_call_update') return null;
  if (str(update['status']) !== 'completed') return null;
  const text = textFromUpdate(update);
  if (!text) return null;
  const trimmed = text.trim();
  if (!SHELL_LAUNCH_PREFIX.test(trimmed) && !MONITOR_LAUNCH_PREFIX.test(trimmed)) return null;
  const parsed = parseTaskResult(text);
  if (!parsed?.taskId || parsed.pid === undefined) return null;
  return { taskId: parsed.taskId, pid: parsed.pid };
}

export function createCommandCodeTaskMarker(): UpdateMarker {
  const tasks = new Map<string, TaskRecord>();
  const spawns = new Map<string, SpawnCall>();
  const reads = new Map<string, TaskCall>();
  const kills = new Map<string, TaskCall>();
  const listCalls = new Set<string>();

  const finishSpawn = (spawn: SpawnCall, toolStatus: string, text: string | undefined): AgentEvent[] => {
    if (toolStatus !== 'completed') return [];
    const trimmed = (text ?? '').trim();
    const prefix = spawn.kind === 'monitor' ? MONITOR_LAUNCH_PREFIX : SHELL_LAUNCH_PREFIX;
    if (!prefix.test(trimmed)) return [];
    const parsed = parseTaskResult(text);
    if (!parsed?.taskId || tasks.has(parsed.taskId)) return [];
    const taskId = parsed.taskId;
    const title = spawn.title ?? parsed.title;
    tasks.set(taskId, { taskId, kind: spawn.kind, ...(title !== undefined ? { title } : {}) });
    const events: AgentEvent[] = [
      {
        type: 'task.started',
        taskId,
        kind: spawn.kind,
        ...(title !== undefined ? { title } : {}),
      },
    ];
    const status = taskResultStatus(parsed.status);
    if (status !== undefined) {
      tasks.delete(taskId);
      events.push({ type: 'task.finished', taskId, status });
    }
    return events;
  };

  const finishRead = (call: TaskCall, toolStatus: string, text: string | undefined): AgentEvent[] => {
    if (toolStatus !== 'completed') return [];
    const parsed = parseTaskResult(text);
    const taskId = call.taskId ?? parsed?.taskId;
    if (!taskId) return [];
    const task = tasks.get(taskId);
    if (!task) return [];
    const status =
      taskResultStatus(parsed?.status) ??
      (parsed?.status === undefined && /\[finished\]/.test(text ?? '') ? 'ok' : undefined);
    if (status === undefined) return [];
    tasks.delete(taskId);
    return [{ type: 'task.finished', taskId, status }];
  };

  const finishKill = (call: TaskCall, toolStatus: string, text: string | undefined): AgentEvent[] => {
    if (toolStatus !== 'completed') return [];
    const parsed = parseTaskResult(text);
    const taskId = call.taskId ?? parsed?.taskId ?? KILLED_TASK.exec(text ?? '')?.[1];
    if (!taskId || !tasks.has(taskId)) return [];
    tasks.delete(taskId);
    return [{ type: 'task.finished', taskId, status: 'cancelled' }];
  };

  const reconcileList = (toolStatus: string, text: string | undefined): AgentEvent[] => {
    if (toolStatus !== 'completed' || !text) return [];
    const events: AgentEvent[] = [];
    const pattern = /Task:\s*(\S+)\s*\n\s*Status:\s*([A-Za-z][A-Za-z-]*)/g;
    for (const match of text.matchAll(pattern)) {
      const taskId = match[1];
      if (!taskId || !tasks.has(taskId)) continue;
      const status = taskResultStatus(match[2]);
      if (status === undefined) continue;
      tasks.delete(taskId);
      events.push({ type: 'task.finished', taskId, status });
    }
    return events;
  };

  return (update) => {
    const kind = str(update['sessionUpdate']);
    if (kind !== 'tool_call' && kind !== 'tool_call_update') return null;
    const toolCallId = str(update['toolCallId']);
    if (!toolCallId) return null;
    const title = str(update['title']);
    const input = obj(update['rawInput']);
    const status = str(update['status']);
    const terminal = status !== undefined && TERMINAL_STATUSES.has(status);

    if (kind === 'tool_call') {
      // A tool_call is a new owner for its id. Drop only pending correlation
      // from an older generation; settled native tasks stay independent.
      spawns.delete(toolCallId);
      reads.delete(toolCallId);
      kills.delete(toolCallId);
      listCalls.delete(toolCallId);
      if (isBackgroundShellInput(input) || isMonitorInput(title, input)) {
        const taskKind: TaskKind = isMonitorInput(title, input) ? 'monitor' : 'shell';
        const taskTitle = str(input?.['description']) ?? str(input?.['command']);
        const spawn: SpawnCall = {
          toolCallId,
          kind: taskKind,
          ...(taskTitle !== undefined ? { title: taskTitle } : {}),
        };
        if (terminal) return finishSpawn(spawn, status, textFromUpdate(update));
        spawns.set(toolCallId, spawn);
        return null;
      }
      if (isReadTool(title)) {
        const taskId = readTaskId(input);
        const call: TaskCall = { toolCallId, ...(taskId !== undefined ? { taskId } : {}) };
        if (terminal) return finishRead(call, status, textFromUpdate(update));
        reads.set(toolCallId, call);
        return null;
      }
      if (isKillTool(title)) {
        const taskId = readTaskId(input);
        const call: TaskCall = { toolCallId, ...(taskId !== undefined ? { taskId } : {}) };
        if (terminal) return finishKill(call, status, textFromUpdate(update));
        kills.set(toolCallId, call);
        return null;
      }
      if (isShellTasksTool(title)) {
        if (terminal) return reconcileList(status, textFromUpdate(update));
        listCalls.add(toolCallId);
      }
      return null;
    }

    const spawn = spawns.get(toolCallId);
    if (spawn) {
      if (!terminal) return null;
      spawns.delete(toolCallId);
      return finishSpawn(spawn, status, textFromUpdate(update));
    }
    const read = reads.get(toolCallId);
    if (read) {
      if (!terminal) return null;
      reads.delete(toolCallId);
      return finishRead(read, status, textFromUpdate(update));
    }
    const kill = kills.get(toolCallId);
    if (kill) {
      if (!terminal) return null;
      kills.delete(toolCallId);
      return finishKill(kill, status, textFromUpdate(update));
    }
    if (listCalls.has(toolCallId)) {
      if (!terminal) return null;
      listCalls.delete(toolCallId);
      return reconcileList(status, textFromUpdate(update));
    }
    return null;
  };
}
