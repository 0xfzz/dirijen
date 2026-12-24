/**
 * DIRECT — exercises the pure Claude task/subagent rule table in
 * `packages/adapter-claude/src/claude-tasks.ts` (`claudeTaskRules`), which
 * `claude.ts` folds into its stream rules.
 *
 * State: `scenario` selects one representative Claude `system/task_*` frame.
 * Bounds: literal scenario enum; one frame per state.
 * No constraints or symmetry reductions.
 * Exclusions: full exec stream interpreter, non-task frame vocabulary, ordering
 * against the other claude.ts rules (modeled in spec.tla.ts).
 *
 * @covers packages/adapter-claude/src/claude-tasks.ts
 */
import { claudeTaskRules } from '../src/claude-tasks.ts';

type Scenario =
  | 'ambient_task_started'
  | 'background_tasks_changed'
  | 'agent_local_agent'
  | 'agent_remote_prefix'
  | 'agent_foreground_shell'
  | 'shell_background_started'
  | 'monitor_background_started'
  | 'progress_agent_summary'
  | 'progress_agent_tool_only'
  | 'progress_background_updated'
  | 'progress_background_empty'
  | 'notify_agent_ok'
  | 'notify_agent_failed'
  | 'notify_agent_cancelled'
  | 'notify_agent_unknown'
  | 'notify_task_failed'
  | 'updated_move_to_background'
  | 'updated_description_only'
  | 'updated_finished'
  | 'updated_agent_drop'
  | 'updated_moved_and_finished'
  | 'not_task_frame';

let scenario: Scenario = 'agent_local_agent';

export const chooseScenario = (next: Scenario) => {
  scenario = next;
};

const frame = (): Record<string, unknown> => {
  if (scenario === 'ambient_task_started') {
    return { type: 'system', subtype: 'task_started', task_type: 'local_agent', ambient: true };
  }
  if (scenario === 'background_tasks_changed') {
    return { type: 'system', subtype: 'background_tasks_changed' };
  }
  if (scenario === 'agent_local_agent') {
    return {
      type: 'system',
      subtype: 'task_started',
      task_type: 'local_agent',
      task_id: 't1',
      tool_use_id: 'tool1',
      description: 'Explore code',
    };
  }
  if (scenario === 'agent_remote_prefix') {
    return { type: 'system', subtype: 'task_started', task_id: 'r42', subagent_type: 'reviewer' };
  }
  if (scenario === 'agent_foreground_shell') {
    return {
      type: 'system',
      subtype: 'task_started',
      task_type: 'local_bash',
      task_id: 'b1',
      is_backgrounded: false,
    };
  }
  if (scenario === 'shell_background_started') {
    return {
      type: 'system',
      subtype: 'task_started',
      task_type: 'local_bash',
      task_id: 'b2',
      description: 'Build',
    };
  }
  if (scenario === 'monitor_background_started') {
    return {
      type: 'system',
      subtype: 'task_started',
      task_type: 'monitor_mcp',
      task_id: 'm1',
      description: 'Watch',
    };
  }
  if (scenario === 'progress_agent_summary') {
    return {
      type: 'system',
      subtype: 'task_progress',
      task_type: 'local_agent',
      tool_use_id: 'tool1',
      summary: 'halfway',
    };
  }
  if (scenario === 'progress_agent_tool_only') {
    return {
      type: 'system',
      subtype: 'task_progress',
      task_type: 'remote_agent',
      tool_use_id: 'tool2',
      last_tool_name: 'Read',
    };
  }
  if (scenario === 'progress_background_updated') {
    return {
      type: 'system',
      subtype: 'task_progress',
      task_id: 'b2',
      description: 'Still building',
      summary: '3/5 steps',
    };
  }
  if (scenario === 'progress_background_empty') {
    return { type: 'system', subtype: 'task_progress', task_id: 'b2' };
  }
  if (scenario === 'notify_agent_ok') {
    return {
      type: 'system',
      subtype: 'task_notification',
      task_type: 'local_agent',
      task_id: 'a1',
      tool_use_id: 'tool1',
      status: 'completed',
    };
  }
  if (scenario === 'notify_agent_failed') {
    return { type: 'system', subtype: 'task_notification', task_id: 'a2', status: 'failed' };
  }
  if (scenario === 'notify_agent_cancelled') {
    return {
      type: 'system',
      subtype: 'task_notification',
      task_type: 'remote_agent',
      task_id: 'r1',
      status: 'stopped',
    };
  }
  if (scenario === 'notify_agent_unknown') {
    return {
      type: 'system',
      subtype: 'task_notification',
      task_type: 'local_agent',
      task_id: 'a3',
      status: 'weird',
    };
  }
  if (scenario === 'notify_task_failed') {
    return {
      type: 'system',
      subtype: 'task_notification',
      task_type: 'local_bash',
      task_id: 'b2',
      status: 'error',
    };
  }
  if (scenario === 'updated_move_to_background') {
    return {
      type: 'system',
      subtype: 'task_updated',
      task_type: 'local_bash',
      task_id: 'b3',
      patch: { is_backgrounded: true, description: 'Moved shell' },
    };
  }
  if (scenario === 'updated_description_only') {
    return {
      type: 'system',
      subtype: 'task_updated',
      task_type: 'local_bash',
      task_id: 'b3',
      patch: { description: 'Renamed' },
    };
  }
  if (scenario === 'updated_finished') {
    return {
      type: 'system',
      subtype: 'task_updated',
      task_type: 'local_bash',
      task_id: 'b3',
      patch: { status: 'killed' },
    };
  }
  if (scenario === 'updated_agent_drop') {
    return {
      type: 'system',
      subtype: 'task_updated',
      task_type: 'local_agent',
      task_id: 'a1',
      tool_use_id: 'tool1',
    };
  }
  if (scenario === 'updated_moved_and_finished') {
    return {
      type: 'system',
      subtype: 'task_updated',
      task_type: 'local_bash',
      task_id: 'b4',
      patch: { is_backgrounded: true, status: 'completed', description: 'Done' },
    };
  }
  return { type: 'assistant', message: { content: [{ type: 'text', text: 'hi' }] } };
};

interface Classified {
  event: string | undefined;
  set: Record<string, unknown>;
}

const classify = (line: Record<string, unknown>): Classified => {
  for (const rule of claudeTaskRules) {
    if (rule.when === undefined || !rule.when(line)) continue;
    const set: Record<string, unknown> = {};
    for (const [key, read] of Object.entries(rule.set ?? {})) set[key] = read(line);
    return { event: rule.event, set };
  }
  return { event: undefined, set: {} };
};

export const taskRulesHold = () => {
  const result = classify(frame());
  const event = result.event;
  const set = result.set;

  if (
    scenario === 'ambient_task_started' ||
    scenario === 'background_tasks_changed' ||
    scenario === 'agent_foreground_shell' ||
    scenario === 'updated_agent_drop'
  ) {
    return event === 'drop';
  }
  if (scenario === 'agent_local_agent') {
    return (
      event === 'subagent.started' &&
      set['agentId'] === 'tool1' &&
      set['parentToolId'] === 'tool1' &&
      set['title'] === 'Explore code'
    );
  }
  if (scenario === 'agent_remote_prefix') {
    return event === 'subagent.started' && set['agentId'] === 'r42' && set['title'] === 'reviewer';
  }
  if (scenario === 'shell_background_started') {
    return (
      event === 'task.started' &&
      set['taskId'] === 'b2' &&
      set['kind'] === 'shell' &&
      set['title'] === 'Build'
    );
  }
  if (scenario === 'monitor_background_started') {
    return event === 'task.started' && set['kind'] === 'monitor' && set['taskId'] === 'm1';
  }
  if (scenario === 'progress_agent_summary') {
    return event === 'tool.progress' && set['id'] === 'tool1' && set['output'] === 'halfway';
  }
  if (scenario === 'progress_agent_tool_only') {
    return event === 'tool.progress' && set['id'] === 'tool2' && set['output'] === 'tool: Read';
  }
  if (scenario === 'progress_background_updated') {
    return (
      event === 'task.updated' &&
      set['taskId'] === 'b2' &&
      set['title'] === 'Still building' &&
      set['output'] === '3/5 steps'
    );
  }
  if (scenario === 'progress_background_empty') return event === 'drop';
  if (scenario === 'notify_agent_ok') {
    return event === 'subagent.finished' && set['agentId'] === 'tool1' && set['status'] === 'ok';
  }
  if (scenario === 'notify_agent_failed') {
    return event === 'subagent.finished' && set['agentId'] === 'a2' && set['status'] === 'failed';
  }
  if (scenario === 'notify_agent_cancelled') {
    return event === 'subagent.finished' && set['agentId'] === 'r1' && set['status'] === 'cancelled';
  }
  if (scenario === 'notify_agent_unknown') return event === undefined;
  if (scenario === 'notify_task_failed') {
    return event === 'task.finished' && set['taskId'] === 'b2' && set['status'] === 'failed';
  }
  if (scenario === 'updated_move_to_background') {
    return (
      event === 'task.started' &&
      set['taskId'] === 'b3' &&
      set['kind'] === 'shell' &&
      set['title'] === 'Moved shell'
    );
  }
  if (scenario === 'updated_description_only') {
    return event === 'task.updated' && set['taskId'] === 'b3' && set['title'] === 'Renamed';
  }
  if (scenario === 'updated_finished') {
    return event === 'task.finished' && set['taskId'] === 'b3' && set['status'] === 'cancelled';
  }
  if (scenario === 'updated_moved_and_finished') {
    return event === 'task.finished' && set['taskId'] === 'b4' && set['status'] === 'ok';
  }
  return event === undefined;
};
