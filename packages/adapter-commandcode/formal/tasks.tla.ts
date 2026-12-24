/**
 * MODELED — mirrors `packages/adapter-commandcode/src/commandcode-tasks.ts`
 * (`createCommandCodeTaskMarker` stateful maps and `commandCodeTaskPid`) plus
 * the text/status parsing rules they depend on from `commandcode-frames.ts`.
 * The source imports `@dirijen/acp`/`@dirijen/harness-kit`/`@dirijen/protocol`,
 * which pull Node/Effect modules TLA-ts cannot load, so the rules are
 * replicated.
 *
 * State: bounded marker maps (`tasks`, `spawns`, `reads`, `kills`,
 * `listCalls`) over finite task ids `t1|t2|t3` (plus untracked `tx` refs) and
 * tool-call ids `c1..c5`; `mode` selects the marker state machine, pure rule
 * table, or PID table (`ruleCase`/`pidCase` finite enums). `markerStep` is a
 * pure mirror returning a new snapshot and event list; exported actions commit
 * it to state.
 * Bounds: task ids 3, tool-call ids 5, per-map arrays ≤3, literal action/rule
 * enums, launch/result texts restricted to the modeled fixture vocabulary.
 * No constraints or symmetry reductions.
 * Exclusions: real timers/process/maps beyond the bounded IDs, full
 * production launch text vocabulary, tool-result statuses beyond the modeled
 * enums, JSON-RPC transport, `shell_tasks` arbitrary multi-line layouts beyond
 * the mirrored regex forms.
 *
 * @covers packages/adapter-commandcode/src/commandcode-tasks.ts packages/adapter-commandcode/src/commandcode-frames.ts
 */
type TaskId = 't1' | 't2' | 't3';
type RefId = TaskId | 'tx';
type ToolCallId = 'c1' | 'c2' | 'c3' | 'c4' | 'c5';
type TaskKind = 'shell' | 'monitor';
type TaskTitle = 'none' | 'build' | 'watch' | 'cmd' | 'result' | 'other';
type FinishStatus = 'ok' | 'failed' | 'cancelled';
type AnyStatus = FinishStatus | 'none';

interface TaskRecord {
  taskId: TaskId;
  kind: TaskKind;
  title: TaskTitle;
}
interface SpawnCall {
  toolCallId: ToolCallId;
  kind: TaskKind;
  title: TaskTitle;
}
interface TaskCall {
  toolCallId: ToolCallId;
  taskId: RefId | 'none';
}
interface MarkerSnapshot {
  tasks: TaskRecord[];
  spawns: SpawnCall[];
  reads: TaskCall[];
  kills: TaskCall[];
  listCalls: ToolCallId[];
}
interface TaskEvent {
  type: 'task.started' | 'task.finished';
  taskId: TaskId;
  kind: TaskKind | 'none';
  title: TaskTitle;
  status: AnyStatus;
}
interface StepResult {
  snapshot: MarkerSnapshot;
  events: TaskEvent[];
}

type MarkerAction =
  | 'shell_spawn_pending'
  | 'shell_spawn_bg_string'
  | 'monitor_spawn_pending'
  | 'monitor_spawn_notify'
  | 'spawn_shell_complete_running'
  | 'spawn_shell_complete_done'
  | 'spawn_shell_complete_failed'
  | 'spawn_monitor_complete_running'
  | 'spawn_terminal_shell_done'
  | 'spawn_terminal_failed_status'
  | 'spawn_terminal_missing_prefix'
  | 'spawn_wrong_prefix'
  | 'spawn_duplicate_t1'
  | 'spawn_missing_result_task'
  | 'spawn_nonterminal_update'
  | 'read_call_t1'
  | 'read_call_no_id'
  | 'read_call_tx'
  | 'read_complete_t1_completed'
  | 'read_complete_t1_failed'
  | 'read_complete_finished_marker'
  | 'read_complete_unknown_status'
  | 'read_complete_noncompleted'
  | 'read_complete_unknown_task'
  | 'kill_call_t1'
  | 'kill_call_no_id'
  | 'kill_complete_t1'
  | 'kill_complete_text_only'
  | 'kill_noncompleted'
  | 'list_call'
  | 'list_complete_both'
  | 'list_complete_running_and_failed'
  | 'list_complete_none'
  | 'list_complete_noncompleted'
  | 'list_terminal_replay'
  | 'unrelated_tool_call'
  | 'unrelated_update'
  | 'missing_tool_id'
  | 'non_tool_update';

type RuleCase =
  | 'pending_shell_stores_spawn'
  | 'pending_monitor_stores_spawn'
  | 'bg_string_and_notify_detection'
  | 'terminal_spawn_direct_events'
  | 'terminal_spawn_failed_status_noop'
  | 'running_spawn_keeps_task'
  | 'spawn_done_closes_immediately'
  | 'spawn_failed_result_closes_failed'
  | 'duplicate_task_id_ignored'
  | 'wrong_prefix_removes_pending_spawn'
  | 'missing_result_task_removes_spawn'
  | 'nonterminal_update_keeps_spawn'
  | 'read_running_keeps_task'
  | 'read_completed_closes_ok'
  | 'read_failed_closes_failed'
  | 'read_finished_marker_closes_ok'
  | 'read_unknown_status_keeps_task'
  | 'read_unknown_task_no_finish'
  | 'kill_closes_cancelled'
  | 'kill_text_only_closes_cancelled'
  | 'list_reconciles_multiple'
  | 'list_skips_running_and_unknown'
  | 'unrelated_frames_do_nothing'
  | 'terminal_replay_reconciles'
  | 'nonterminal_read_kill_list_frames_keep_calls'
  | 'missing_tool_id_and_wrong_kind_ignored';

type PidCase =
  | 'shell_ok'
  | 'monitor_ok'
  | 'plain_prose_no_prefix'
  | 'shell_missing_period'
  | 'moved_prefix_loose'
  | 'noncompleted_status'
  | 'wrong_session_update'
  | 'missing_pid'
  | 'pid_zero_returned'
  | 'empty_text';

let mode: 'marker' | 'checks' | 'pid' = 'marker';
let ruleCase: RuleCase = 'read_completed_closes_ok';
let pidCase: PidCase = 'shell_ok';
let tasks: TaskRecord[] = [];
let spawns: SpawnCall[] = [];
let reads: TaskCall[] = [];
let kills: TaskCall[] = [];
let listCalls: ToolCallId[] = [];

export const chooseRuleCase = (next: RuleCase) => {
  mode = 'checks';
  ruleCase = next;
  clearMarker();
};

export const choosePidCase = (next: PidCase) => {
  mode = 'pid';
  pidCase = next;
  clearMarker();
};

export const resetMarker = () => {
  mode = 'marker';
  ruleCase = 'read_completed_closes_ok';
  pidCase = 'shell_ok';
  clearMarker();
};

// --- mirrored pure helpers ---------------------------------------------------

const clearMarker = (): void => {
  tasks = [];
  spawns = [];
  reads = [];
  kills = [];
  listCalls = [];
};

const str = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined;

const obj = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

const isTrue = (value: unknown): boolean => value === true || value === 'true';

const textFromContent = (content: unknown): string | undefined => {
  if (typeof content === 'string') return content === '' ? undefined : content;
  if (!Array.isArray(content)) return undefined;
  const parts: string[] = [];
  for (const item of content) {
    const block = obj(item);
    if (!block) continue;
    if (block['type'] === 'text' && typeof block['text'] === 'string' && block['text'] !== '') {
      parts.push(block['text']);
      continue;
    }
    if (block['type'] === 'content') {
      const inner = obj(block['content']);
      if (inner?.['type'] === 'text' && typeof inner['text'] === 'string' && inner['text'] !== '') {
        parts.push(inner['text']);
      }
    }
  }
  return parts.length > 0 ? parts.join('\n') : undefined;
};

const textFromUpdate = (update: Record<string, unknown>): string | undefined => {
  const content = textFromContent(update['content']);
  if (content !== undefined) return content;
  const raw = update['rawOutput'];
  if (typeof raw === 'string') return raw === '' ? undefined : raw;
  const record = obj(raw);
  if (!record) return undefined;
  for (const key of ['output', 'stdout', 'stderr', 'error', 'text', 'message', 'result']) {
    const value = record[key];
    if (typeof value === 'string' && value !== '') return value;
  }
  return undefined;
};

const toRefId = (value: string | undefined): RefId | undefined => {
  if (value === undefined) return undefined;
  if (value === 't1' || value === 't2' || value === 't3') return value;
  return 'tx';
};

const isTaskId = (value: RefId | undefined): value is TaskId =>
  value === 't1' || value === 't2' || value === 't3';

const titleOf = (value: string | undefined): TaskTitle => {
  if (value === undefined) return 'none';
  const trimmed = value.trim();
  if (trimmed === 'build') return 'build';
  if (trimmed === 'watch') return 'watch';
  if (trimmed === 'cmd') return 'cmd';
  if (trimmed === 'result') return 'result';
  if (trimmed === '') return 'none';
  return 'other';
};

const isWhitespaceChar = (ch: string): boolean =>
  ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f' || ch === '\v';

const isDigitChar = (ch: string): boolean => ch >= '0' && ch <= '9';

const isAlphaChar = (ch: string): boolean => (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z');

const taskResultStatus = (raw: string | undefined): FinishStatus | undefined => {
  if (!raw) return undefined;
  const lower = raw.trim().toLowerCase();
  let word = '';
  for (let index = 0; index < lower.length; index += 1) {
    const ch = lower.charAt(index);
    if (isWhitespaceChar(ch) || ch === ',') break;
    word += ch;
  }
  if (word === 'running' || word === 'pending' || word === 'starting') return undefined;
  if (word === 'completed' || word === 'finished' || word === 'ok' || word === 'exited') return 'ok';
  if (word === 'failed' || word === 'error') return 'failed';
  if (word === 'stopped' || word === 'killed' || word === 'cancelled' || word === 'canceled') {
    return 'cancelled';
  }
  return undefined;
};

const skipSpaces = (text: string, from: number): number => {
  let index = from;
  while (index < text.length) {
    const ch = text.charAt(index);
    if (ch === ' ' || ch === '\t') index += 1;
    else break;
  }
  return index;
};

interface ParsedTaskResult {
  taskId?: RefId;
  status?: string;
  pid?: number;
  title?: TaskTitle;
}

const parseTaskResult = (text: string | undefined): ParsedTaskResult | undefined => {
  if (!text) return undefined;
  const lines = text.split('\n');
  let headerId: string | undefined;
  let headerStatus: string | undefined;
  let statusWord: string | undefined;
  let pidValue: number | undefined;
  let descriptionTitle: string | undefined;
  let commandTitle: string | undefined;
  for (const rawLine of lines) {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, rawLine.length - 1) : rawLine;
    if (headerId === undefined && line.indexOf('Task:') === 0) {
      let index = skipSpaces(line, 5);
      let id = '';
      while (index < line.length && !isWhitespaceChar(line.charAt(index))) {
        id += line.charAt(index);
        index += 1;
      }
      if (id !== '') {
        headerId = id;
        const rest = line.slice(index);
        const pos = skipSpaces(rest, 0);
        if (pos < rest.length && rest.charAt(pos) === '(') {
          const close = rest.indexOf(')', pos + 1);
          if (close !== -1) {
            const inner = rest.slice(pos + 1, close);
            const comma = inner.indexOf(',');
            if (comma !== -1) {
              const kindPart = inner.slice(0, comma);
              const statusPart = inner.slice(comma + 1);
              if (kindPart !== '' && statusPart !== '') {
                headerStatus = statusPart.trim();
              }
            }
          }
        }
      }
    }
    if (statusWord === undefined && line.startsWith('Status:')) {
      let index = skipSpaces(line, 7);
      if (index < line.length && isAlphaChar(line.charAt(index))) {
        let word = '';
        while (index < line.length) {
          const ch = line.charAt(index);
          if (isAlphaChar(ch) || ch === '-') {
            word += ch;
            index += 1;
          } else {
            break;
          }
        }
        statusWord = word;
      }
    }
    if (pidValue === undefined && line.startsWith('PID:')) {
      let index = skipSpaces(line, 4);
      let digits = '';
      while (index < line.length && isDigitChar(line.charAt(index))) {
        digits += line.charAt(index);
        index += 1;
      }
      if (digits !== '') {
        let trailingOk = true;
        while (index < line.length) {
          if (!isWhitespaceChar(line.charAt(index))) trailingOk = false;
          index += 1;
        }
        if (trailingOk) pidValue = Number(digits);
      }
    }
    if (descriptionTitle === undefined && line.startsWith('Description:')) {
      const index = skipSpaces(line, 12);
      descriptionTitle = line.slice(index).trim();
    }
    if (commandTitle === undefined && line.startsWith('Command:')) {
      const index = skipSpaces(line, 8);
      commandTitle = line.slice(index).trim();
    }
  }
  const rawTitle = descriptionTitle !== undefined ? descriptionTitle : commandTitle;
  const status = statusWord ?? headerStatus;
  if (headerId === undefined && status === undefined && pidValue === undefined) return undefined;
  const result: ParsedTaskResult = {};
  if (headerId !== undefined) {
    const taskId = toRefId(headerId);
    if (taskId !== undefined) result.taskId = taskId;
  }
  if (status !== undefined) result.status = status;
  if (pidValue !== undefined) result.pid = pidValue;
  const title = rawTitle !== undefined && rawTitle !== '' ? titleOf(rawTitle) : undefined;
  if (title !== undefined) result.title = title;
  return result;
};

const hasTask = (list: TaskRecord[], taskId: TaskId): boolean => {
  for (const task of list) {
    if (task.taskId === taskId) return true;
  }
  return false;
};

const findTask = (list: TaskRecord[], taskId: RefId): TaskRecord | undefined => {
  for (const task of list) {
    if (task.taskId === taskId) return task;
  }
  return undefined;
};

const appendTask = (list: TaskRecord[], record: TaskRecord): TaskRecord[] => {
  let next: TaskRecord[] = [];
  for (const task of list) next = [...next, task];
  next = [...next, record];
  return next;
};

const removeTask = (list: TaskRecord[], taskId: RefId): TaskRecord[] => {
  let next: TaskRecord[] = [];
  for (const task of list) {
    if (task.taskId !== taskId) next = [...next, task];
  }
  return next;
};

const findSpawn = (list: SpawnCall[], toolCallId: ToolCallId): SpawnCall | undefined => {
  for (const spawn of list) {
    if (spawn.toolCallId === toolCallId) return spawn;
  }
  return undefined;
};

const setSpawn = (list: SpawnCall[], spawn: SpawnCall): SpawnCall[] => {
  let found = false;
  let next: SpawnCall[] = [];
  for (const item of list) {
    if (item.toolCallId === spawn.toolCallId) {
      next = [...next, spawn];
      found = true;
    } else {
      next = [...next, item];
    }
  }
  return found ? next : [...next, spawn];
};

const removeSpawn = (list: SpawnCall[], toolCallId: ToolCallId): SpawnCall[] => {
  let next: SpawnCall[] = [];
  for (const item of list) {
    if (item.toolCallId !== toolCallId) next = [...next, item];
  }
  return next;
};

const findCall = (list: TaskCall[], toolCallId: ToolCallId): TaskCall | undefined => {
  for (const call of list) {
    if (call.toolCallId === toolCallId) return call;
  }
  return undefined;
};

const setCall = (list: TaskCall[], call: TaskCall): TaskCall[] => {
  let found = false;
  let next: TaskCall[] = [];
  for (const item of list) {
    if (item.toolCallId === call.toolCallId) {
      next = [...next, call];
      found = true;
    } else {
      next = [...next, item];
    }
  }
  return found ? next : [...next, call];
};

const removeCall = (list: TaskCall[], toolCallId: ToolCallId): TaskCall[] => {
  let next: TaskCall[] = [];
  for (const item of list) {
    if (item.toolCallId !== toolCallId) next = [...next, item];
  }
  return next;
};

const hasCall = (list: ToolCallId[], toolCallId: ToolCallId): boolean => {
  for (const item of list) {
    if (item === toolCallId) return true;
  }
  return false;
};

const addCall = (list: ToolCallId[], toolCallId: ToolCallId): ToolCallId[] => {
  if (hasCall(list, toolCallId)) return list;
  return [...list, toolCallId];
};

const removeId = (list: ToolCallId[], toolCallId: ToolCallId): ToolCallId[] => {
  let next: ToolCallId[] = [];
  for (const item of list) {
    if (item !== toolCallId) next = [...next, item];
  }
  return next;
};

const isBackgroundShellInput = (input: Record<string, unknown> | undefined): boolean => {
  if (!input || typeof input['command'] !== 'string') return false;
  return isTrue(input['run_in_background']) || isTrue(input['background']);
};

const isMonitorInput = (title: string | undefined, input: Record<string, unknown> | undefined): boolean => {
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
};

const isReadTool = (title: string | undefined): boolean => {
  const lower = title?.toLowerCase();
  return lower === 'shell_output' || lower === 'task_output' || lower === 'monitor_events';
};

const isKillTool = (title: string | undefined): boolean => {
  const lower = title?.toLowerCase();
  return (
    lower === 'kill_shell' ||
    lower === 'task_stop' ||
    lower?.startsWith('kill:') === true ||
    lower?.startsWith('kill_shell:') === true
  );
};

const isShellTasksTool = (title: string | undefined): boolean => title?.toLowerCase() === 'shell_tasks';

const readTaskId = (input: Record<string, unknown> | undefined): RefId | 'none' => {
  if (!input) return 'none';
  const raw =
    str(input['taskId']) ??
    str(input['task_id']) ??
    str(input['shell_id']) ??
    str(input['shellId']) ??
    str(input['id']);
  return toRefId(raw) ?? 'none';
};

const terminalStatuses = (): string[] => [
  'completed',
  'failed',
  'cancelled',
  'canceled',
  'declined',
  'rejected',
];

const isTerminal = (status: string | undefined): boolean => {
  if (status === undefined) return false;
  for (const item of terminalStatuses()) {
    if (item === status) return true;
  }
  return false;
};

const finishSpawn = (
  snap: MarkerSnapshot,
  spawn: SpawnCall,
  toolStatus: string,
  text: string | undefined,
): StepResult => {
  if (toolStatus !== 'completed') return { snapshot: snap, events: [] };
  const trimmed = (text ?? '').trim();
  const shellPrefix =
    trimmed.startsWith('Started shell command in the background.') ||
    trimmed.startsWith('The user moved this command to the background');
  const monitorPrefix = trimmed.startsWith('Monitor started.');
  if (spawn.kind === 'monitor') {
    if (!monitorPrefix) return { snapshot: snap, events: [] };
  } else if (!shellPrefix) {
    return { snapshot: snap, events: [] };
  }
  const parsed = parseTaskResult(text);
  if (!parsed?.taskId || !isTaskId(parsed.taskId) || hasTask(snap.tasks, parsed.taskId)) {
    return { snapshot: snap, events: [] };
  }
  const taskId = parsed.taskId;
  const title: TaskTitle = spawn.title !== 'none' ? spawn.title : (parsed.title ?? 'none');
  const nextTasks = appendTask(snap.tasks, { taskId, kind: spawn.kind, title });
  const events: TaskEvent[] = [{ type: 'task.started', taskId, kind: spawn.kind, title, status: 'none' }];
  const status = taskResultStatus(parsed.status);
  if (status !== undefined) {
    return {
      snapshot: { ...snap, tasks: removeTask(nextTasks, taskId) },
      events: [...events, { type: 'task.finished', taskId, kind: 'none', title: 'none', status }],
    };
  }
  return { snapshot: { ...snap, tasks: nextTasks }, events };
};

const finishRead = (
  snap: MarkerSnapshot,
  call: TaskCall,
  toolStatus: string,
  text: string | undefined,
): StepResult => {
  if (toolStatus !== 'completed') return { snapshot: snap, events: [] };
  const parsed = parseTaskResult(text);
  const taskId = call.taskId !== 'none' ? call.taskId : (parsed?.taskId ?? 'none');
  const task = taskId === 'none' ? undefined : findTask(snap.tasks, taskId);
  if (task === undefined) {
    return { snapshot: snap, events: [] };
  }
  const status =
    taskResultStatus(parsed?.status) ??
    (parsed?.status === undefined && (text ?? '').includes('[finished]') ? 'ok' : undefined);
  if (status === undefined) return { snapshot: snap, events: [] };
  return {
    snapshot: { ...snap, tasks: removeTask(snap.tasks, task.taskId) },
    events: [{ type: 'task.finished', taskId: task.taskId, kind: 'none', title: 'none', status }],
  };
};

const killedTaskFromText = (text: string | undefined): RefId | undefined => {
  const source = text ?? '';
  const lower = source.toLowerCase();
  let from = 0;
  while (from < lower.length) {
    const found = lower.indexOf('stopped', from);
    if (found === -1) return undefined;
    let index = found + 7;
    if (index >= source.length || !isWhitespaceChar(source.charAt(index))) {
      from = found + 1;
      continue;
    }
    while (index < source.length && isWhitespaceChar(source.charAt(index))) index += 1;
    if (lower.slice(index, index + 7) === 'tracked') {
      const afterTracked = index + 7;
      if (afterTracked >= source.length || !isWhitespaceChar(source.charAt(afterTracked))) {
        from = found + 1;
        continue;
      }
      index = afterTracked;
      while (index < source.length && isWhitespaceChar(source.charAt(index))) index += 1;
    }
    if (lower.slice(index, index + 4) !== 'task') {
      from = found + 1;
      continue;
    }
    const afterTask = index + 4;
    if (afterTask >= source.length || !isWhitespaceChar(source.charAt(afterTask))) {
      from = found + 1;
      continue;
    }
    index = afterTask;
    while (index < source.length && isWhitespaceChar(source.charAt(index))) index += 1;
    let id = '';
    while (index < source.length) {
      const ch = source.charAt(index);
      const ok =
        (ch >= 'a' && ch <= 'z') ||
        (ch >= 'A' && ch <= 'Z') ||
        (ch >= '0' && ch <= '9') ||
        ch === '_' ||
        ch === '-';
      if (!ok) break;
      id += ch;
      index += 1;
    }
    if (id !== '') return toRefId(id);
    from = found + 1;
  }
  return undefined;
};

const finishKill = (
  snap: MarkerSnapshot,
  call: TaskCall,
  toolStatus: string,
  text: string | undefined,
): StepResult => {
  if (toolStatus !== 'completed') return { snapshot: snap, events: [] };
  const parsed = parseTaskResult(text);
  const taskId =
    call.taskId !== 'none' ? call.taskId : (parsed?.taskId ?? killedTaskFromText(text) ?? 'none');
  const task = taskId === 'none' ? undefined : findTask(snap.tasks, taskId);
  if (task === undefined) {
    return { snapshot: snap, events: [] };
  }
  return {
    snapshot: { ...snap, tasks: removeTask(snap.tasks, task.taskId) },
    events: [
      { type: 'task.finished', taskId: task.taskId, kind: 'none', title: 'none', status: 'cancelled' },
    ],
  };
};

const reconcileList = (snap: MarkerSnapshot, toolStatus: string, text: string | undefined): StepResult => {
  if (toolStatus !== 'completed' || !text) return { snapshot: snap, events: [] };
  const matches: Array<{ taskId: string; status: string }> = [];
  let from = 0;
  while (from < text.length) {
    const taskAt = text.indexOf('Task:', from);
    if (taskAt === -1) break;
    let index = taskAt + 5;
    while (index < text.length && isWhitespaceChar(text.charAt(index))) index += 1;
    let id = '';
    while (index < text.length && !isWhitespaceChar(text.charAt(index))) {
      id += text.charAt(index);
      index += 1;
    }
    let sawNewline = false;
    while (index < text.length && isWhitespaceChar(text.charAt(index))) {
      if (text.charAt(index) === '\n') sawNewline = true;
      index += 1;
    }
    if (id !== '' && sawNewline && text.slice(index, index + 7) === 'Status:') {
      index += 7;
      while (index < text.length && isWhitespaceChar(text.charAt(index))) index += 1;
      if (index < text.length && isAlphaChar(text.charAt(index))) {
        let status = '';
        while (index < text.length) {
          const ch = text.charAt(index);
          if (isAlphaChar(ch) || ch === '-') {
            status += ch;
            index += 1;
          } else {
            break;
          }
        }
        matches.push({ taskId: id, status });
        from = index;
        continue;
      }
    }
    from = taskAt + 1;
  }
  let nextTasks = snap.tasks;
  let events: TaskEvent[] = [];
  for (const match of matches) {
    const ref = toRefId(match.taskId);
    if (ref !== undefined && findTask(nextTasks, ref) !== undefined) {
      const status = taskResultStatus(match.status);
      if (status !== undefined && isTaskId(ref)) {
        nextTasks = removeTask(nextTasks, ref);
        events = [...events, { type: 'task.finished', taskId: ref, kind: 'none', title: 'none', status }];
      }
    }
  }
  return { snapshot: { ...snap, tasks: nextTasks }, events };
};

const noChange = (snap: MarkerSnapshot): StepResult => ({ snapshot: snap, events: [] });

const stepMarker = (snap: MarkerSnapshot, update: Record<string, unknown>): StepResult => {
  const kind = str(update['sessionUpdate']);
  if (kind !== 'tool_call' && kind !== 'tool_call_update') return noChange(snap);
  const rawToolId = str(update['toolCallId']);
  if (!rawToolId) return noChange(snap);
  let toolCallId: ToolCallId = 'c5';
  if (rawToolId === 'c1' || rawToolId === 'c2' || rawToolId === 'c3' || rawToolId === 'c4') {
    toolCallId = rawToolId;
  }
  const title = str(update['title']);
  const input = obj(update['rawInput']);
  const status = str(update['status']);
  const terminal = status !== undefined && isTerminal(status);

  if (kind === 'tool_call') {
    if (isBackgroundShellInput(input) || isMonitorInput(title, input)) {
      const taskKind: TaskKind = isMonitorInput(title, input) ? 'monitor' : 'shell';
      const rawTitle = str(input?.['description']) ?? str(input?.['command']);
      const taskTitle = titleOf(rawTitle);
      const spawn: SpawnCall = { toolCallId, kind: taskKind, title: taskTitle };
      if (terminal && status !== undefined) {
        return finishSpawn(snap, spawn, status, textFromUpdate(update));
      }
      return { snapshot: { ...snap, spawns: setSpawn(snap.spawns, spawn) }, events: [] };
    }
    if (isReadTool(title)) {
      const taskId = readTaskId(input);
      const call: TaskCall = { toolCallId, taskId };
      if (terminal && status !== undefined) {
        return finishRead(snap, call, status, textFromUpdate(update));
      }
      return { snapshot: { ...snap, reads: setCall(snap.reads, call) }, events: [] };
    }
    if (isKillTool(title)) {
      const taskId = readTaskId(input);
      const call: TaskCall = { toolCallId, taskId };
      if (terminal && status !== undefined) {
        return finishKill(snap, call, status, textFromUpdate(update));
      }
      return { snapshot: { ...snap, kills: setCall(snap.kills, call) }, events: [] };
    }
    if (isShellTasksTool(title)) {
      if (terminal && status !== undefined) {
        return reconcileList(snap, status, textFromUpdate(update));
      }
      return { snapshot: { ...snap, listCalls: addCall(snap.listCalls, toolCallId) }, events: [] };
    }
    return noChange(snap);
  }

  const spawn = findSpawn(snap.spawns, toolCallId);
  if (spawn !== undefined) {
    if (!terminal || status === undefined) return noChange(snap);
    const rest = { ...snap, spawns: removeSpawn(snap.spawns, toolCallId) };
    return finishSpawn(rest, spawn, status, textFromUpdate(update));
  }
  const read = findCall(snap.reads, toolCallId);
  if (read !== undefined) {
    if (!terminal || status === undefined) return noChange(snap);
    const rest = { ...snap, reads: removeCall(snap.reads, toolCallId) };
    return finishRead(rest, read, status, textFromUpdate(update));
  }
  const kill = findCall(snap.kills, toolCallId);
  if (kill !== undefined) {
    if (!terminal || status === undefined) return noChange(snap);
    const rest = { ...snap, kills: removeCall(snap.kills, toolCallId) };
    return finishKill(rest, kill, status, textFromUpdate(update));
  }
  if (hasCall(snap.listCalls, toolCallId)) {
    if (!terminal || status === undefined) return noChange(snap);
    const rest = { ...snap, listCalls: removeId(snap.listCalls, toolCallId) };
    return reconcileList(rest, status, textFromUpdate(update));
  }
  return noChange(snap);
};

const commandCodeTaskPid = (update: Record<string, unknown>): { taskId: RefId; pid: number } | null => {
  if (str(update['sessionUpdate']) !== 'tool_call_update') return null;
  if (str(update['status']) !== 'completed') return null;
  const text = textFromUpdate(update);
  if (!text) return null;
  const trimmed = text.trim();
  const shellPrefix =
    trimmed.startsWith('Started shell command in the background.') ||
    trimmed.startsWith('The user moved this command to the background');
  const monitorPrefix = trimmed.startsWith('Monitor started.');
  if (!shellPrefix && !monitorPrefix) return null;
  const parsed = parseTaskResult(text);
  if (!parsed?.taskId || parsed.pid === undefined) return null;
  return { taskId: parsed.taskId, pid: parsed.pid };
};

// --- update/action fixtures --------------------------------------------------

const shellLaunch = (taskId: string, status: string, pid: string): string =>
  [
    'Started shell command in the background.',
    `Task: ${taskId}`,
    `Status: ${status}`,
    `PID: ${pid}`,
    'Description: result',
  ].join('\n');

const monitorLaunch = (taskId: string, status: string, pid: string): string =>
  ['Monitor started.', `Task: ${taskId}`, `Status: ${status}`, 'Description: result', `PID: ${pid}`].join(
    '\n',
  );

const updateFor = (action: MarkerAction): Record<string, unknown> => {
  if (action === 'shell_spawn_pending') {
    return {
      sessionUpdate: 'tool_call',
      toolCallId: 'c1',
      title: 'Shell: sleep',
      status: 'pending',
      rawInput: { command: 'sleep', description: 'build', run_in_background: true },
    };
  }
  if (action === 'shell_spawn_bg_string') {
    return {
      sessionUpdate: 'tool_call',
      toolCallId: 'c1',
      title: 'Shell: sleep',
      status: 'pending',
      rawInput: { command: 'cmd', description: 'cmd', background: 'true' },
    };
  }
  if (action === 'monitor_spawn_pending') {
    return {
      sessionUpdate: 'tool_call',
      toolCallId: 'c2',
      title: 'Monitor: tail',
      status: 'pending',
      rawInput: { command: 'cmd', description: 'watch' },
    };
  }
  if (action === 'monitor_spawn_notify') {
    return {
      sessionUpdate: 'tool_call',
      toolCallId: 'c2',
      title: 'tool',
      status: 'pending',
      rawInput: { command: 'cmd', description: 'watch', notify: 'on' },
    };
  }
  if (action === 'spawn_shell_complete_running') {
    return {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'c1',
      status: 'completed',
      content: shellLaunch('t1', 'running', '42'),
    };
  }
  if (action === 'spawn_shell_complete_done') {
    return {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'c1',
      status: 'completed',
      content: shellLaunch('t1', 'completed', '42'),
    };
  }
  if (action === 'spawn_shell_complete_failed') {
    return {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'c1',
      status: 'completed',
      content: shellLaunch('t1', 'failed', '42'),
    };
  }
  if (action === 'spawn_monitor_complete_running') {
    return {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'c2',
      status: 'completed',
      content: monitorLaunch('t2', 'running', '5151'),
    };
  }
  if (action === 'spawn_terminal_shell_done') {
    return {
      sessionUpdate: 'tool_call',
      toolCallId: 'c3',
      title: 'Shell: replay',
      status: 'completed',
      rawInput: { command: 'cmd', description: 'cmd', run_in_background: true },
      content: shellLaunch('t3', 'completed', '777'),
    };
  }
  if (action === 'spawn_terminal_failed_status') {
    return {
      sessionUpdate: 'tool_call',
      toolCallId: 'c3',
      title: 'Shell: replay',
      status: 'failed',
      rawInput: { command: 'cmd', description: 'cmd', run_in_background: true },
      content: shellLaunch('t3', 'completed', '777'),
    };
  }
  if (action === 'spawn_terminal_missing_prefix') {
    return {
      sessionUpdate: 'tool_call',
      toolCallId: 'c3',
      title: 'Shell: replay',
      status: 'completed',
      rawInput: { command: 'cmd', description: 'cmd', run_in_background: true },
      content: 'Task: t3\nStatus: running\nPID: 777',
    };
  }
  if (action === 'spawn_wrong_prefix') {
    return {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'c1',
      status: 'completed',
      content: monitorLaunch('t1', 'running', '42'),
    };
  }
  if (action === 'spawn_duplicate_t1') {
    return {
      sessionUpdate: 'tool_call',
      toolCallId: 'c3',
      title: 'Shell: dup',
      status: 'completed',
      rawInput: { command: 'cmd', description: 'cmd', run_in_background: true },
      content: shellLaunch('t1', 'running', '42'),
    };
  }
  if (action === 'spawn_missing_result_task') {
    return {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'c1',
      status: 'completed',
      content: 'Started shell command in the background.\nStatus: running',
    };
  }
  if (action === 'spawn_nonterminal_update') {
    return {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'c1',
      status: 'in_progress',
      content: 'partial',
    };
  }
  if (action === 'read_call_t1') {
    return {
      sessionUpdate: 'tool_call',
      toolCallId: 'c3',
      title: 'shell_output',
      status: 'pending',
      rawInput: { id: 't1' },
    };
  }
  if (action === 'read_call_no_id') {
    return {
      sessionUpdate: 'tool_call',
      toolCallId: 'c3',
      title: 'task_output',
      status: 'pending',
      rawInput: {},
    };
  }
  if (action === 'read_call_tx') {
    return {
      sessionUpdate: 'tool_call',
      toolCallId: 'c3',
      title: 'monitor_events',
      status: 'pending',
      rawInput: { task_id: 'tx' },
    };
  }
  if (action === 'read_complete_t1_completed') {
    return {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'c3',
      status: 'completed',
      content: 'Task: t1\nStatus: completed\n[finished]',
    };
  }
  if (action === 'read_complete_t1_failed') {
    return {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'c3',
      status: 'completed',
      content: 'Task: t1\nStatus: failed',
    };
  }
  if (action === 'read_complete_finished_marker') {
    return {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'c3',
      status: 'completed',
      content: 'Task: t1\n[finished]\n<<<out',
    };
  }
  if (action === 'read_complete_unknown_status') {
    return {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'c3',
      status: 'completed',
      content: 'Task: t1 (shell, paused)\n[finished]',
    };
  }
  if (action === 'read_complete_noncompleted') {
    return {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'c3',
      status: 'in_progress',
      content: 'Task: t1\nStatus: completed',
    };
  }
  if (action === 'read_complete_unknown_task') {
    return {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'c3',
      status: 'completed',
      content: 'Task: tx\nStatus: completed',
    };
  }
  if (action === 'kill_call_t1') {
    return {
      sessionUpdate: 'tool_call',
      toolCallId: 'c4',
      title: 'kill_shell',
      status: 'pending',
      rawInput: { taskId: 't1' },
    };
  }
  if (action === 'kill_call_no_id') {
    return {
      sessionUpdate: 'tool_call',
      toolCallId: 'c4',
      title: 'Kill: t1',
      status: 'pending',
      rawInput: {},
    };
  }
  if (action === 'kill_complete_t1') {
    return {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'c4',
      status: 'completed',
      content: 'Successfully stopped task t1',
    };
  }
  if (action === 'kill_complete_text_only') {
    return {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'c4',
      status: 'completed',
      content: 'Successfully stopped task t1',
    };
  }
  if (action === 'kill_noncompleted') {
    return {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'c4',
      status: 'in_progress',
      content: 'stopping',
    };
  }
  if (action === 'list_call') {
    return {
      sessionUpdate: 'tool_call',
      toolCallId: 'c5',
      title: 'shell_tasks',
      status: 'pending',
      rawInput: {},
    };
  }
  if (action === 'list_complete_both') {
    return {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'c5',
      status: 'completed',
      content: 'Task: t1\nStatus: completed\nTask: t2\nStatus: failed',
    };
  }
  if (action === 'list_complete_running_and_failed') {
    return {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'c5',
      status: 'completed',
      content: 'Task: t1\nStatus: running\nTask: t2\nStatus: failed',
    };
  }
  if (action === 'list_complete_none') {
    return {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'c5',
      status: 'completed',
      content: 'Task: tx\nStatus: completed',
    };
  }
  if (action === 'list_complete_noncompleted') {
    return {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'c5',
      status: 'in_progress',
      content: 'Task: t1\nStatus: completed',
    };
  }
  if (action === 'list_terminal_replay') {
    return {
      sessionUpdate: 'tool_call',
      toolCallId: 'c5',
      title: 'shell_tasks',
      status: 'completed',
      rawInput: {},
      content: 'Task: t1\nStatus: completed\nTask: t2\nStatus: failed',
    };
  }
  if (action === 'unrelated_tool_call') {
    return {
      sessionUpdate: 'tool_call',
      toolCallId: 'c3',
      title: 'read_file',
      status: 'pending',
      rawInput: { path: 'a.txt' },
    };
  }
  if (action === 'unrelated_update') {
    return {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'c5',
      status: 'completed',
      content: 'Task: t1\nStatus: completed',
    };
  }
  if (action === 'missing_tool_id') {
    return {
      sessionUpdate: 'tool_call',
      title: 'shell_output',
      status: 'pending',
      rawInput: { id: 't1' },
    };
  }
  return {
    sessionUpdate: 'agent_message_chunk',
    content: 'hello',
  };
};

export const markerStep = (action: MarkerAction) => {
  if (mode !== 'marker') return;
  const before: MarkerSnapshot = { tasks, spawns, reads, kills, listCalls };
  const result = stepMarker(before, updateFor(action));
  tasks = result.snapshot.tasks;
  spawns = result.snapshot.spawns;
  reads = result.snapshot.reads;
  kills = result.snapshot.kills;
  listCalls = result.snapshot.listCalls;
};

// --- invariants --------------------------------------------------------------

const emptySnapshot = (): MarkerSnapshot => ({
  tasks: [],
  spawns: [],
  reads: [],
  kills: [],
  listCalls: [],
});

const snapshotWithTasks = (): MarkerSnapshot => {
  let snap = emptySnapshot();
  snap = stepMarker(snap, updateFor('shell_spawn_pending')).snapshot;
  snap = stepMarker(snap, updateFor('spawn_shell_complete_running')).snapshot;
  snap = stepMarker(snap, updateFor('monitor_spawn_pending')).snapshot;
  snap = stepMarker(snap, updateFor('spawn_monitor_complete_running')).snapshot;
  return snap;
};

const snapshotWithT1 = (): MarkerSnapshot => {
  let snap = emptySnapshot();
  snap = stepMarker(snap, updateFor('shell_spawn_pending')).snapshot;
  snap = stepMarker(snap, updateFor('spawn_shell_complete_running')).snapshot;
  return snap;
};

export const markerStateValid = () => {
  if (mode !== 'marker') return true;
  if (tasks.length > 3 || spawns.length > 3 || reads.length > 3 || kills.length > 3) return false;
  if (listCalls.length > 3) return false;
  const seenTasks: TaskId[] = [];
  for (const task of tasks) {
    if (!isTaskId(task.taskId) || seenTasks.includes(task.taskId)) return false;
    seenTasks.push(task.taskId);
  }
  const seenSpawns: ToolCallId[] = [];
  for (const spawn of spawns) {
    if (seenSpawns.includes(spawn.toolCallId)) return false;
    seenSpawns.push(spawn.toolCallId);
  }
  const seenReads: ToolCallId[] = [];
  for (const call of reads) {
    if (seenReads.includes(call.toolCallId)) return false;
    seenReads.push(call.toolCallId);
  }
  const seenKills: ToolCallId[] = [];
  for (const call of kills) {
    if (seenKills.includes(call.toolCallId)) return false;
    seenKills.push(call.toolCallId);
  }
  const seenLists: ToolCallId[] = [];
  for (const id of listCalls) {
    if (seenLists.includes(id)) return false;
    seenLists.push(id);
  }
  return true;
};

export const markerRuleTableValid = () => {
  if (mode !== 'checks') return true;

  if (ruleCase === 'pending_shell_stores_spawn') {
    const result = stepMarker(emptySnapshot(), updateFor('shell_spawn_pending'));
    return (
      result.events.length === 0 &&
      result.snapshot.spawns.length === 1 &&
      result.snapshot.spawns[0]?.toolCallId === 'c1' &&
      result.snapshot.spawns[0]?.kind === 'shell' &&
      result.snapshot.spawns[0]?.title === 'build'
    );
  }
  if (ruleCase === 'pending_monitor_stores_spawn') {
    const result = stepMarker(emptySnapshot(), updateFor('monitor_spawn_pending'));
    return (
      result.events.length === 0 &&
      result.snapshot.spawns.length === 1 &&
      result.snapshot.spawns[0]?.kind === 'monitor' &&
      result.snapshot.spawns[0]?.title === 'watch'
    );
  }
  if (ruleCase === 'bg_string_and_notify_detection') {
    const bg = stepMarker(emptySnapshot(), updateFor('shell_spawn_bg_string'));
    const mon = stepMarker(emptySnapshot(), updateFor('monitor_spawn_notify'));
    return (
      bg.snapshot.spawns[0]?.kind === 'shell' &&
      bg.snapshot.spawns[0]?.title === 'cmd' &&
      mon.snapshot.spawns[0]?.kind === 'monitor' &&
      mon.snapshot.spawns[0]?.title === 'watch'
    );
  }
  if (ruleCase === 'terminal_spawn_direct_events') {
    const result = stepMarker(emptySnapshot(), updateFor('spawn_terminal_shell_done'));
    return (
      result.events.length === 2 &&
      result.events[0]?.type === 'task.started' &&
      result.events[0]?.taskId === 't3' &&
      result.events[0]?.kind === 'shell' &&
      result.events[0]?.title === 'cmd' &&
      result.events[1]?.type === 'task.finished' &&
      result.events[1]?.status === 'ok' &&
      result.snapshot.tasks.length === 0
    );
  }
  if (ruleCase === 'terminal_spawn_failed_status_noop') {
    const result = stepMarker(emptySnapshot(), updateFor('spawn_terminal_failed_status'));
    return (
      result.events.length === 0 && result.snapshot.tasks.length === 0 && result.snapshot.spawns.length === 0
    );
  }
  if (ruleCase === 'running_spawn_keeps_task') {
    const result = stepMarker(emptySnapshot(), updateFor('spawn_shell_complete_running'));
    return result.snapshot.tasks.length === 0 && result.events.length === 0;
  }
  if (ruleCase === 'spawn_done_closes_immediately') {
    const snap = stepMarker(emptySnapshot(), updateFor('shell_spawn_pending')).snapshot;
    const result = stepMarker(snap, updateFor('spawn_shell_complete_done'));
    return (
      result.events.length === 2 &&
      result.events[0]?.type === 'task.started' &&
      result.events[1]?.status === 'ok' &&
      result.snapshot.tasks.length === 0 &&
      result.snapshot.spawns.length === 0
    );
  }
  if (ruleCase === 'spawn_failed_result_closes_failed') {
    const snap = stepMarker(emptySnapshot(), updateFor('shell_spawn_pending')).snapshot;
    const result = stepMarker(snap, updateFor('spawn_shell_complete_failed'));
    return (
      result.events.length === 2 &&
      result.events[1]?.type === 'task.finished' &&
      result.events[1]?.status === 'failed' &&
      result.snapshot.tasks.length === 0
    );
  }
  if (ruleCase === 'duplicate_task_id_ignored') {
    const before = snapshotWithT1();
    const result = stepMarker(before, updateFor('spawn_duplicate_t1'));
    return (
      result.events.length === 0 &&
      result.snapshot.tasks.length === 1 &&
      result.snapshot.tasks[0]?.taskId === 't1'
    );
  }
  if (ruleCase === 'wrong_prefix_removes_pending_spawn') {
    const snap = stepMarker(emptySnapshot(), updateFor('shell_spawn_pending')).snapshot;
    const result = stepMarker(snap, updateFor('spawn_wrong_prefix'));
    return result.events.length === 0 && result.snapshot.spawns.length === 0;
  }
  if (ruleCase === 'missing_result_task_removes_spawn') {
    const snap = stepMarker(emptySnapshot(), updateFor('shell_spawn_pending')).snapshot;
    const result = stepMarker(snap, updateFor('spawn_missing_result_task'));
    return (
      result.events.length === 0 && result.snapshot.spawns.length === 0 && result.snapshot.tasks.length === 0
    );
  }
  if (ruleCase === 'nonterminal_update_keeps_spawn') {
    const snap = stepMarker(emptySnapshot(), updateFor('shell_spawn_pending')).snapshot;
    const result = stepMarker(snap, updateFor('spawn_nonterminal_update'));
    return result.events.length === 0 && result.snapshot.spawns.length === 1;
  }
  if (ruleCase === 'read_running_keeps_task') {
    let snap = snapshotWithT1();
    snap = stepMarker(snap, updateFor('read_call_t1')).snapshot;
    const result = stepMarker(snap, updateFor('read_complete_noncompleted'));
    return (
      result.events.length === 0 && result.snapshot.tasks.length === 1 && result.snapshot.reads.length === 1
    );
  }
  if (ruleCase === 'read_completed_closes_ok') {
    let snap = snapshotWithT1();
    snap = stepMarker(snap, updateFor('read_call_t1')).snapshot;
    const result = stepMarker(snap, updateFor('read_complete_t1_completed'));
    return (
      result.events.length === 1 &&
      result.events[0]?.type === 'task.finished' &&
      result.events[0]?.taskId === 't1' &&
      result.events[0]?.status === 'ok' &&
      result.snapshot.reads.length === 0
    );
  }
  if (ruleCase === 'read_failed_closes_failed') {
    let snap = snapshotWithT1();
    snap = stepMarker(snap, updateFor('read_call_t1')).snapshot;
    const result = stepMarker(snap, updateFor('read_complete_t1_failed'));
    return result.events.length === 1 && result.events[0]?.status === 'failed';
  }
  if (ruleCase === 'read_finished_marker_closes_ok') {
    let snap = snapshotWithT1();
    snap = stepMarker(snap, updateFor('read_call_t1')).snapshot;
    const result = stepMarker(snap, updateFor('read_complete_finished_marker'));
    return result.events.length === 1 && result.events[0]?.status === 'ok';
  }
  if (ruleCase === 'read_unknown_status_keeps_task') {
    let snap = snapshotWithT1();
    snap = stepMarker(snap, updateFor('read_call_t1')).snapshot;
    const result = stepMarker(snap, updateFor('read_complete_unknown_status'));
    return (
      result.events.length === 0 && result.snapshot.tasks.length === 1 && result.snapshot.reads.length === 0
    );
  }
  if (ruleCase === 'read_unknown_task_no_finish') {
    let snap = snapshotWithT1();
    snap = stepMarker(snap, updateFor('read_call_tx')).snapshot;
    const result = stepMarker(snap, updateFor('read_complete_unknown_task'));
    return result.events.length === 0 && result.snapshot.tasks.length === 1;
  }
  if (ruleCase === 'kill_closes_cancelled') {
    let snap = snapshotWithT1();
    snap = stepMarker(snap, updateFor('kill_call_t1')).snapshot;
    const result = stepMarker(snap, updateFor('kill_complete_t1'));
    return (
      result.events.length === 1 &&
      result.events[0]?.status === 'cancelled' &&
      result.snapshot.tasks.length === 0
    );
  }
  if (ruleCase === 'kill_text_only_closes_cancelled') {
    let snap = snapshotWithT1();
    snap = stepMarker(snap, updateFor('kill_call_no_id')).snapshot;
    const result = stepMarker(snap, updateFor('kill_complete_text_only'));
    return (
      result.events.length === 1 &&
      result.events[0]?.taskId === 't1' &&
      result.events[0]?.status === 'cancelled'
    );
  }
  if (ruleCase === 'list_reconciles_multiple') {
    let snap = snapshotWithTasks();
    snap = stepMarker(snap, updateFor('list_call')).snapshot;
    const result = stepMarker(snap, updateFor('list_complete_both'));
    return (
      result.events.length === 2 &&
      result.events[0]?.taskId === 't1' &&
      result.events[0]?.status === 'ok' &&
      result.events[1]?.taskId === 't2' &&
      result.events[1]?.status === 'failed' &&
      result.snapshot.tasks.length === 0 &&
      result.snapshot.listCalls.length === 0
    );
  }
  if (ruleCase === 'list_skips_running_and_unknown') {
    let snap = snapshotWithTasks();
    snap = stepMarker(snap, updateFor('list_call')).snapshot;
    const result = stepMarker(snap, updateFor('list_complete_running_and_failed'));
    return (
      result.events.length === 1 &&
      result.events[0]?.taskId === 't2' &&
      result.events[0]?.status === 'failed' &&
      result.snapshot.tasks.length === 1 &&
      result.snapshot.tasks[0]?.taskId === 't1'
    );
  }
  if (ruleCase === 'unrelated_frames_do_nothing') {
    const a = stepMarker(emptySnapshot(), updateFor('unrelated_tool_call'));
    const b = stepMarker(emptySnapshot(), updateFor('unrelated_update'));
    return (
      a.events.length === 0 &&
      a.snapshot.tasks.length === 0 &&
      a.snapshot.spawns.length === 0 &&
      b.events.length === 0 &&
      b.snapshot.tasks.length === 0
    );
  }
  if (ruleCase === 'terminal_replay_reconciles') {
    const snap = snapshotWithT1();
    const result = stepMarker(snap, updateFor('list_terminal_replay'));
    return (
      result.events.length === 1 && result.events[0]?.taskId === 't1' && result.snapshot.tasks.length === 0
    );
  }
  if (ruleCase === 'nonterminal_read_kill_list_frames_keep_calls') {
    let snap = snapshotWithT1();
    snap = stepMarker(snap, updateFor('read_call_t1')).snapshot;
    snap = stepMarker(snap, updateFor('kill_call_t1')).snapshot;
    snap = stepMarker(snap, updateFor('list_call')).snapshot;
    const r = stepMarker(snap, updateFor('read_complete_noncompleted'));
    const k = stepMarker(r.snapshot, updateFor('kill_noncompleted'));
    const l = stepMarker(k.snapshot, updateFor('list_complete_noncompleted'));
    return (
      l.events.length === 0 &&
      l.snapshot.reads.length === 1 &&
      l.snapshot.kills.length === 1 &&
      l.snapshot.listCalls.length === 1 &&
      l.snapshot.tasks.length === 1
    );
  }
  const missingId = stepMarker(emptySnapshot(), updateFor('missing_tool_id'));
  const wrongKind = stepMarker(emptySnapshot(), updateFor('non_tool_update'));
  return (
    missingId.events.length === 0 &&
    missingId.snapshot.spawns.length === 0 &&
    wrongKind.events.length === 0 &&
    wrongKind.snapshot.tasks.length === 0
  );
};

const readUpdate = (sessionUpdate: string, status: string, content: unknown): Record<string, unknown> => ({
  sessionUpdate,
  status,
  content,
});

export const taskPidRulesHold = () => {
  if (mode !== 'pid') return true;
  if (pidCase === 'shell_ok') {
    const got = commandCodeTaskPid({
      sessionUpdate: 'tool_call_update',
      status: 'completed',
      content: shellLaunch('t1', 'running', '42'),
    });
    return got !== null && got.taskId === 't1' && got.pid === 42;
  }
  if (pidCase === 'monitor_ok') {
    const got = commandCodeTaskPid({
      sessionUpdate: 'tool_call_update',
      status: 'completed',
      content: monitorLaunch('t2', 'running', '5151'),
    });
    return got !== null && got.taskId === 't2' && got.pid === 5151;
  }
  if (pidCase === 'plain_prose_no_prefix') {
    return (
      commandCodeTaskPid(readUpdate('tool_call_update', 'completed', 'Task: t1\nPID: 1\njust prose')) === null
    );
  }
  if (pidCase === 'shell_missing_period') {
    return (
      commandCodeTaskPid(
        readUpdate(
          'tool_call_update',
          'completed',
          'Started shell command in the background\nTask: t1\nStatus: running\nPID: 42',
        ),
      ) === null
    );
  }
  if (pidCase === 'moved_prefix_loose') {
    // The second shell alternative has no trailing period/boundary.
    const got = commandCodeTaskPid(
      readUpdate(
        'tool_call_update',
        'completed',
        'The user moved this command to the backgrounded\nTask: t1\nStatus: running\nPID: 42',
      ),
    );
    return got !== null && got.taskId === 't1' && got.pid === 42;
  }
  if (pidCase === 'noncompleted_status') {
    return (
      commandCodeTaskPid(
        readUpdate('tool_call_update', 'in_progress', shellLaunch('t1', 'running', '42')),
      ) === null
    );
  }
  if (pidCase === 'wrong_session_update') {
    return (
      commandCodeTaskPid(readUpdate('tool_call', 'completed', shellLaunch('t1', 'running', '42'))) === null
    );
  }
  if (pidCase === 'missing_pid') {
    return (
      commandCodeTaskPid({
        sessionUpdate: 'tool_call_update',
        status: 'completed',
        content: 'Started shell command in the background.\nTask: t1\nStatus: running',
      }) === null
    );
  }
  if (pidCase === 'pid_zero_returned') {
    const got = commandCodeTaskPid({
      sessionUpdate: 'tool_call_update',
      status: 'completed',
      content: shellLaunch('t1', 'running', '0'),
    });
    return got !== null && got.pid === 0;
  }
  return commandCodeTaskPid(readUpdate('tool_call_update', 'completed', '')) === null;
};
