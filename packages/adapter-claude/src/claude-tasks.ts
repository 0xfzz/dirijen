/**
 * Claude stream-json subagent and background-task mappings.
 *
 * Claude reports subagents (`local_agent`/`remote_agent`) and background
 * shell/monitor/workflow tasks through the same `system/task_*` frames. This
 * module owns the recognition and rules for those frames so `claude.ts` stays
 * focused on the rest of the stream vocabulary.
 */
type Line = Record<string, unknown>;
type StreamRule = {
  event:
    | 'drop'
    | 'subagent.started'
    | 'task.started'
    | 'tool.progress'
    | 'task.updated'
    | 'subagent.finished'
    | 'task.finished';
  when?: (line: Line) => boolean;
  set?: Record<string, (line: Line) => unknown>;
};

const str = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined;

const obj = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

const CLAUDE_AGENT_TASK_TYPES = new Set(['local_agent', 'remote_agent']);
const CLAUDE_AGENT_TASK_PREFIXES = new Set(['a', 'r']);

/** Whether a Claude task frame describes a subagent run (vs a background shell/monitor). */
function claudeTaskIsAgent(line: Line): boolean {
  const taskType = str(line['task_type']);
  if (taskType !== undefined) return CLAUDE_AGENT_TASK_TYPES.has(taskType);
  const taskId = str(line['task_id']);
  return taskId !== undefined && CLAUDE_AGENT_TASK_PREFIXES.has(taskId.slice(0, 1));
}

function claudeTaskKind(line: Line): 'shell' | 'monitor' | 'other' {
  const taskType = str(line['task_type']);
  const taskId = str(line['task_id']);
  const type =
    taskType ??
    (taskId?.startsWith('b')
      ? 'local_bash'
      : taskId?.startsWith('m') || taskId?.startsWith('s')
        ? 'monitor'
        : '');
  if (type === 'local_bash' || type === 'local_shell') return 'shell';
  if (type === 'monitor_mcp' || type === 'monitor_ws') return 'monitor';
  return 'other';
}

function claudeTaskStatus(raw: unknown): 'ok' | 'failed' | 'cancelled' | undefined {
  if (raw === 'completed') return 'ok';
  if (raw === 'failed' || raw === 'errored' || raw === 'error') return 'failed';
  if (raw === 'stopped' || raw === 'killed' || raw === 'interrupted') return 'cancelled';
  return undefined;
}

/** Forwarded subagent messages and task frames identify the child by its spawning call. */
function claudeAgentId(line: Line): string | undefined {
  return str(line['tool_use_id']) ?? str(line['task_id']);
}

function claudeProgressText(line: Line): string | undefined {
  const summary = str(line['summary']);
  if (summary !== undefined) return summary;
  const tool = str(line['last_tool_name']);
  return tool !== undefined ? `tool: ${tool}` : undefined;
}

function claudePatch(line: Line): Record<string, unknown> | undefined {
  return obj(line['patch']);
}

function isClaudeTaskFrame(line: Line): boolean {
  const subtype = str(line['subtype']);
  return line['type'] === 'system' && subtype !== undefined && subtype.startsWith('task_');
}

export const claudeTaskRules: StreamRule[] = [
  // --- subagents & background tasks --------------------------------------
  // Claude reports both kinds as `system/task_*` frames. A local_agent task
  // is a subagent; local_bash / monitor / workflow / mcp tasks are background
  // work. Housekeeping (ambient / skip_transcript) tasks are dropped.
  {
    event: 'drop',
    when: (l) => isClaudeTaskFrame(l) && (l['ambient'] === true || l['skip_transcript'] === true),
  },
  {
    event: 'drop',
    when: (l) => l['type'] === 'system' && l['subtype'] === 'background_tasks_changed',
  },
  {
    event: 'subagent.started',
    when: (l) => l['type'] === 'system' && l['subtype'] === 'task_started' && claudeTaskIsAgent(l),
    set: {
      agentId: (l) => claudeAgentId(l),
      parentToolId: (l) => str(l['tool_use_id']),
      title: (l) => str(l['description']) ?? str(l['subagent_type']),
    },
  },
  {
    event: 'task.started',
    when: (l) =>
      l['type'] === 'system' &&
      l['subtype'] === 'task_started' &&
      !claudeTaskIsAgent(l) &&
      l['is_backgrounded'] !== false,
    set: {
      taskId: (l) => str(l['task_id']),
      kind: (l) => claudeTaskKind(l),
      title: (l) => str(l['description']),
    },
  },
  {
    // A foreground shell is represented by its Bash tool card; it only opens
    // a task block if Claude later moves it to the background.
    event: 'drop',
    when: (l) =>
      l['type'] === 'system' &&
      l['subtype'] === 'task_started' &&
      !claudeTaskIsAgent(l) &&
      l['is_backgrounded'] === false,
  },
  {
    event: 'tool.progress',
    when: (l) => {
      if (l['type'] !== 'system' || l['subtype'] !== 'task_progress') return false;
      if (!claudeTaskIsAgent(l) && str(l['subagent_type']) === undefined) return false;
      return str(l['tool_use_id']) !== undefined && claudeProgressText(l) !== undefined;
    },
    set: {
      id: (l) => str(l['tool_use_id']),
      output: (l) => claudeProgressText(l),
    },
  },
  {
    event: 'task.updated',
    when: (l) => {
      if (l['type'] !== 'system' || l['subtype'] !== 'task_progress') return false;
      if (claudeTaskIsAgent(l) || str(l['subagent_type']) !== undefined) return false;
      return claudeProgressText(l) !== undefined || str(l['description']) !== undefined;
    },
    set: {
      taskId: (l) => str(l['task_id']),
      title: (l) => str(l['description']),
      output: (l) => claudeProgressText(l),
    },
  },
  {
    event: 'drop',
    when: (l) => l['type'] === 'system' && l['subtype'] === 'task_progress',
  },
  {
    event: 'subagent.finished',
    when: (l) => {
      if (l['type'] !== 'system' || l['subtype'] !== 'task_notification') return false;
      return claudeTaskIsAgent(l) && claudeTaskStatus(l['status']) !== undefined;
    },
    set: {
      agentId: (l) => claudeAgentId(l),
      status: (l) => claudeTaskStatus(l['status']),
    },
  },
  {
    event: 'task.finished',
    when: (l) => {
      if (l['type'] !== 'system' || l['subtype'] !== 'task_notification') return false;
      return !claudeTaskIsAgent(l) && claudeTaskStatus(l['status']) !== undefined;
    },
    set: {
      taskId: (l) => str(l['task_id']),
      status: (l) => claudeTaskStatus(l['status']),
    },
  },
  {
    // A foreground shell moved to the background gets its task block now.
    event: 'task.started',
    when: (l) => {
      if (l['type'] !== 'system' || l['subtype'] !== 'task_updated') return false;
      if (claudeTaskIsAgent(l)) return false;
      const patch = claudePatch(l);
      return patch?.['is_backgrounded'] === true && claudeTaskStatus(patch['status']) === undefined;
    },
    set: {
      taskId: (l) => str(l['task_id']),
      kind: (l) => claudeTaskKind(l),
      title: (l) => str(claudePatch(l)?.['description']),
    },
  },
  {
    event: 'task.updated',
    when: (l) => {
      if (l['type'] !== 'system' || l['subtype'] !== 'task_updated') return false;
      if (claudeTaskIsAgent(l)) return false;
      const patch = claudePatch(l);
      return (
        patch?.['is_backgrounded'] !== true &&
        claudeTaskStatus(patch?.['status']) === undefined &&
        str(patch?.['description']) !== undefined
      );
    },
    set: {
      taskId: (l) => str(l['task_id']),
      title: (l) => str(claudePatch(l)?.['description']),
    },
  },
  {
    event: 'task.finished',
    when: (l) => {
      if (l['type'] !== 'system' || l['subtype'] !== 'task_updated') return false;
      if (claudeTaskIsAgent(l)) return false;
      return claudeTaskStatus(claudePatch(l)?.['status']) !== undefined;
    },
    set: {
      taskId: (l) => str(l['task_id']),
      status: (l) => claudeTaskStatus(claudePatch(l)?.['status']),
    },
  },
  {
    // Subagent task_updated carries no tool_use_id (the subagent's Dirijen
    // agentId), so its task_notification is the close signal; an agent kill
    // still lands at turn end if no notification follows.
    event: 'drop',
    when: (l) => l['type'] === 'system' && l['subtype'] === 'task_updated',
  },
];
