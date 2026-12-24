/**
 * DIRECT — exercises the pure Codex collaboration/terminal/child-thread rules in
 * `packages/adapter-codex/src/app-server-collab.ts` (`collabAgentEvents`,
 * `subAgentActivityEvents`, `backgroundTerminalsFromList`,
 * `backgroundTerminalEvents`, `childThreadIdsFromItem`,
 * `childThreadEventFor`).
 *
 * State: `scenario` selects one representative item/notification branch.
 * Bounds: literal scenario enum; one input per state.
 * No constraints or symmetry reductions.
 * Exclusions: process/RPC transport, item notification routing
 * (app-server-session.tla.ts), real process liveness.
 *
 * @covers packages/adapter-codex/src/app-server-collab.ts
 */
import {
  backgroundTerminalEvents,
  backgroundTerminalsFromList,
  childThreadEventFor,
  childThreadIdsFromItem,
  collabAgentEvents,
  subAgentActivityEvents,
} from '../src/app-server-collab.ts';

type Scenario =
  | 'spawn_started'
  | 'spawn_started_no_receivers'
  | 'spawn_started_truncates_title'
  | 'spawn_completed_mixed'
  | 'spawn_completed_unknown'
  | 'resume_started'
  | 'non_spawn_started'
  | 'non_spawn_completed_failed'
  | 'non_spawn_completed_interrupted'
  | 'non_spawn_completed_ok_states'
  | 'activity_started'
  | 'activity_started_no_path'
  | 'activity_completed'
  | 'activity_interrupted'
  | 'activity_unknown'
  | 'activity_missing_id'
  | 'terminals_bad_response'
  | 'terminals_filters_missing_id'
  | 'terminals_command_optional'
  | 'terminal_diff_new_and_gone'
  | 'terminal_diff_retained'
  | 'child_ids_undefined'
  | 'child_ids_activity'
  | 'child_ids_spawn'
  | 'child_ids_other'
  | 'child_event_drops_turn_completed'
  | 'child_event_drops_usage'
  | 'child_event_tags_text'
  | 'child_event_keeps_error';

let scenario: Scenario = 'spawn_started';

export const chooseScenario = (next: Scenario) => {
  scenario = next;
};

type Ev = Record<string, unknown>;
const ev = (value: unknown): Ev => value as Ev;
const list = (value: unknown): Ev[] => value as Ev[];

const collabScenario = () => {
  if (
    scenario === 'spawn_started' ||
    scenario === 'spawn_started_no_receivers' ||
    scenario === 'spawn_started_truncates_title'
  ) {
    const prompt =
      scenario === 'spawn_started_truncates_title'
        ? `${'x'.repeat(90)}\nsecond line`
        : 'Explore the repo\nsecond line';
    const item: Record<string, unknown> = {
      tool: 'spawnAgent',
      prompt,
      receiverThreadIds: scenario === 'spawn_started_no_receivers' ? [] : ['child1', 'child2'],
    };
    return collabAgentEvents(item, 'call1', 'started');
  }
  if (scenario === 'spawn_completed_mixed' || scenario === 'spawn_completed_unknown') {
    return collabAgentEvents(
      {
        tool: 'spawnAgent',
        receiverThreadIds: ['c1', 'c2'],
        agentsStates: {
          c1: { status: 'completed' },
          c2: { status: scenario === 'spawn_completed_unknown' ? 'running' : 'errored' },
        },
      },
      'call1',
      'completed',
    );
  }
  if (scenario === 'resume_started') {
    return collabAgentEvents({ tool: 'resumeAgent', receiverThreadIds: ['r1'] }, 'call2', 'started');
  }
  if (scenario === 'non_spawn_started') {
    return collabAgentEvents(
      {
        tool: 'sendInput',
        prompt: 'hello',
        receiverThreadIds: ['c1'],
        status: 'inProgress',
      },
      'call3',
      'started',
    );
  }
  if (scenario === 'non_spawn_completed_failed') {
    return collabAgentEvents({ tool: 'sendInput', status: 'failed' }, 'call3', 'completed');
  }
  if (scenario === 'non_spawn_completed_interrupted') {
    return collabAgentEvents({ tool: 'sendInput', status: 'interrupted' }, 'call3', 'completed');
  }
  return collabAgentEvents(
    {
      tool: 'sendInput',
      status: 'completed',
      agentsStates: { c1: { status: 'completed' }, c2: { status: 'interrupted' } },
    },
    'call3',
    'completed',
  );
};

export const collabRulesHold = () => {
  if (scenario.startsWith('spawn_') || scenario.startsWith('resume_') || scenario.startsWith('non_spawn_')) {
    const events = list(collabScenario());
    if (scenario === 'spawn_started') {
      return (
        events.length === 2 &&
        events[0]?.['type'] === 'subagent.started' &&
        events[0]['agentId'] === 'child1' &&
        events[0]['parentToolId'] === 'call1' &&
        events[0]['title'] === 'Explore the repo' &&
        events[1]?.['agentId'] === 'child2'
      );
    }
    if (scenario === 'spawn_started_no_receivers') return events.length === 0;
    if (scenario === 'spawn_started_truncates_title') {
      const title = events[0]?.['title'] as string | undefined;
      return events.length === 2 && typeof title === 'string' && title.length === 81 && title.endsWith('…');
    }
    if (scenario === 'spawn_completed_mixed') {
      return (
        events.length === 2 &&
        events[0]?.['type'] === 'subagent.finished' &&
        events[0]['agentId'] === 'c1' &&
        events[0]['status'] === 'ok' &&
        events[1]?.['agentId'] === 'c2' &&
        events[1]['status'] === 'failed'
      );
    }
    if (scenario === 'spawn_completed_unknown') {
      return events.length === 1 && events[0]?.['agentId'] === 'c1' && events[0]['status'] === 'ok';
    }
    if (scenario === 'resume_started') {
      return (
        events.length === 1 && events[0]?.['type'] === 'subagent.started' && events[0]['agentId'] === 'r1'
      );
    }
    if (scenario === 'non_spawn_started') {
      const input = events[0]?.['input'] as Record<string, unknown> | undefined;
      return (
        events.length === 1 &&
        events[0]?.['type'] === 'tool.call' &&
        events[0]['id'] === 'call3' &&
        events[0]['name'] === 'collabAgentToolCall' &&
        events[0]['title'] === 'Agent sendInput' &&
        input?.['tool'] === 'sendInput' &&
        input['prompt'] === 'hello' &&
        Array.isArray(input['receiverThreadIds'])
      );
    }
    if (scenario === 'non_spawn_completed_failed') {
      return events.length === 1 && events[0]?.['type'] === 'tool.result' && events[0]['status'] === 'failed';
    }
    if (scenario === 'non_spawn_completed_interrupted') {
      return (
        events.length === 1 && events[0]?.['type'] === 'tool.result' && events[0]['status'] === 'declined'
      );
    }
    return (
      events.length === 3 &&
      events[0]?.['type'] === 'subagent.finished' &&
      events[0]['status'] === 'ok' &&
      events[1]?.['status'] === 'cancelled' &&
      events[2]?.['type'] === 'tool.result' &&
      events[2]['status'] === 'ok' &&
      events[2]['result'] !== undefined
    );
  }
  return true;
};

export const activityRulesHold = () => {
  if (!scenario.startsWith('activity_')) return true;
  if (scenario === 'activity_missing_id') return subAgentActivityEvents({ kind: 'started' }).length === 0;
  if (scenario === 'activity_unknown') {
    return subAgentActivityEvents({ agentThreadId: 'a1', kind: 'progress' }).length === 0;
  }
  if (scenario === 'activity_started') {
    const events = list(
      subAgentActivityEvents({ agentThreadId: 'a1', kind: 'started', agentPath: '/root/worker' }),
    );
    return (
      events.length === 1 &&
      events[0]?.['type'] === 'subagent.started' &&
      events[0]['agentId'] === 'a1' &&
      events[0]['title'] === 'worker'
    );
  }
  if (scenario === 'activity_started_no_path') {
    const events = list(subAgentActivityEvents({ agentThreadId: 'a1', kind: 'started' }));
    return events.length === 1 && events[0]?.['title'] === undefined;
  }
  if (scenario === 'activity_completed') {
    const events = list(subAgentActivityEvents({ agentThreadId: 'a1', kind: 'completed' }));
    return events[0]?.['type'] === 'subagent.finished' && events[0]['status'] === 'ok';
  }
  const events = list(subAgentActivityEvents({ agentThreadId: 'a1', kind: 'interrupted' }));
  return events[0]?.['type'] === 'subagent.finished' && events[0]['status'] === 'cancelled';
};

export const terminalRulesHold = () => {
  if (scenario === 'terminals_bad_response') return backgroundTerminalsFromList('nope').length === 0;
  if (scenario === 'terminals_filters_missing_id') {
    const rows = backgroundTerminalsFromList({ data: [{ command: 'ls' }, { processId: 'p1' }, null] });
    return rows.length === 1 && rows[0]?.processId === 'p1' && rows[0]?.command === undefined;
  }
  if (scenario === 'terminals_command_optional') {
    const rows = backgroundTerminalsFromList({ data: [{ processId: 'p1', command: 'ls' }] });
    return rows.length === 1 && rows[0]?.command === 'ls';
  }
  if (scenario === 'terminal_diff_new_and_gone') {
    const diff = backgroundTerminalEvents(new Set(['gone']), [{ processId: 'fresh', command: 'ls' }]);
    return (
      diff.events.length === 2 &&
      diff.events[0]?.['type'] === 'task.started' &&
      diff.events[0]?.['taskId'] === 'fresh' &&
      diff.events[0]?.['title'] === 'ls' &&
      diff.events[1]?.['type'] === 'task.finished' &&
      diff.events[1]?.['taskId'] === 'gone' &&
      diff.events[1]?.['status'] === 'ok' &&
      diff.next.has('fresh') &&
      !diff.next.has('gone')
    );
  }
  if (scenario === 'terminal_diff_retained') {
    const diff = backgroundTerminalEvents(new Set(['same']), [{ processId: 'same' }]);
    return diff.events.length === 0 && diff.next.has('same');
  }
  return true;
};

export const childRulesHold = () => {
  if (scenario === 'child_ids_undefined') return childThreadIdsFromItem(undefined).length === 0;
  if (scenario === 'child_ids_activity') {
    return childThreadIdsFromItem({ type: 'subAgentActivity', agentThreadId: 'c1' }).join(',') === 'c1';
  }
  if (scenario === 'child_ids_spawn') {
    return (
      childThreadIdsFromItem({
        type: 'collabAgentToolCall',
        tool: 'spawnAgent',
        receiverThreadIds: ['c1', '', 7, 'c2'],
      }).join(',') === 'c1,c2'
    );
  }
  if (scenario === 'child_ids_other') {
    return (
      childThreadIdsFromItem({ type: 'collabAgentToolCall', tool: 'sendInput', receiverThreadIds: ['c1'] })
        .length === 0
    );
  }
  if (scenario === 'child_event_drops_turn_completed') {
    return childThreadEventFor({ type: 'turn.completed', stopReason: 'end_turn' }, 'a1') === null;
  }
  if (scenario === 'child_event_drops_usage') {
    return childThreadEventFor({ type: 'usage', inputTokens: 1 }, 'a1') === null;
  }
  if (scenario === 'child_event_tags_text') {
    const result = ev(childThreadEventFor({ type: 'text.delta', text: 'hi' }, 'a1'));
    return result['type'] === 'text.delta' && result['text'] === 'hi' && result['agentId'] === 'a1';
  }
  if (scenario === 'child_event_keeps_error') {
    const result = ev(childThreadEventFor({ type: 'error', message: 'boom' }, 'a1'));
    return result['type'] === 'error' && result['message'] === 'boom' && result['agentId'] === undefined;
  }
  return true;
};
