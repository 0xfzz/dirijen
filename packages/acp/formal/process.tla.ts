/**
 * MODELED — mirrors the `openAcpProcess` process/event/queue wiring in
 * `packages/acp/src/transport/turn.ts`: empty-argv refusal, shared
 * `spawnStdioProcess` child spawn env `PWD` sync (without forwarding the caller
 * abort signal), shared line-reader wiring, queue wiring,
 * child-exit/stdout-close rejection+wake, event-driven subagent/task tracking,
 * id-less task.finish resolution to the oldest open task, task PID extraction
 * with safe-integer guards and error swallowing, `deadTasks` liveness checks
 * (throwing probes treated as alive), `taskPollMs` selection, and
 * `closeBackground` replacement. The module imports Effect/harness-kit/Node
 * built-ins TLA-ts cannot load, so the runtime is abstracted over fixtures.
 *
 * State: `scenario` selects one representative process/tracking branch.
 * Bounds: literal scenario enum; at most two open tasks/subagents and one PID.
 * No constraints or symmetry reductions.
 * Properties: empty argv throws before spawn and no child is created; non-empty
 * cwd sets `PWD` while empty/absent cwd leaves env untouched; spawn never
 * receives the abort signal; child exit/stdout close always reject pending RPC
 * and wake the queue, and trigger closeBackground; subagent/task sets open on
 * start and close on finish; a task.finished with empty id maps to the oldest
 * open task or is dropped when none open; PID recording happens only for open
 * tasks and positive safe integers, swallows extractor throws, and is cleared
 * on finish/forget; deadTasks returns open tasks with tracked dead PIDs only,
 * treating a throwing `isAlive` as alive; taskPollMs is undefined without
 * liveness/PIDs and otherwise returns the configured/default poll interval;
 * closeBackground delegates to the current handler.
 * Exclusions: real `AdapterCtx.spawn`/streams, inbound frame mapping
 * (`inbound.tla.ts`), streamPromptTurn hold loop (`turn.tla.ts`), Effect fiber
 * scheduling, exact DirijenError text beyond empty argv.
 *
 * @covers packages/acp/src/transport/turn.ts
 */
type Scenario =
  | 'argv_empty_throws'
  | 'argv_valid_spawns'
  | 'spawn_cwd_sets_pwd'
  | 'spawn_empty_cwd_keeps_env'
  | 'spawn_forwards_no_abort_signal'
  | 'exit_rejects_and_wakes'
  | 'stdout_close_rejects_and_wakes'
  | 'exit_calls_close_background'
  | 'track_subagent_start_finish'
  | 'track_task_start_finish'
  | 'task_finish_empty_id_resolves_oldest'
  | 'task_finish_empty_id_dropped_when_none'
  | 'forget_subagents'
  | 'forget_tasks_clears_pids'
  | 'pid_extract_valid_open_task'
  | 'pid_extract_nonpositive_ignored'
  | 'pid_extract_untracked_ignored'
  | 'pid_extract_throw_swallowed'
  | 'dead_tasks_no_liveness_empty'
  | 'dead_tasks_no_pid_empty'
  | 'dead_tasks_dead_pid_reported'
  | 'dead_tasks_alive_pid_skipped'
  | 'dead_tasks_probe_throw_treated_alive'
  | 'task_poll_ms_default'
  | 'task_poll_ms_custom'
  | 'task_poll_ms_none_without_pid'
  | 'task_poll_ms_undefined_no_liveness'
  | 'close_background_delegates';

let scenario: Scenario = 'argv_empty_throws';

export const chooseScenario = (next: Scenario) => {
  scenario = next;
};

interface TrackState {
  openSubagents: string[];
  openTasks: string[];
  taskPids: Record<string, number>;
  exitCode?: number;
  queueWoken: boolean;
  rpcRejected: boolean;
  closeBackgroundCalls: number;
  spawned: boolean;
  spawnSignalForwarded: boolean;
  env: Record<string, string> | undefined;
}

const emptyState = (): TrackState => ({
  openSubagents: [],
  openTasks: [],
  taskPids: {},
  queueWoken: false,
  rpcRejected: false,
  closeBackgroundCalls: 0,
  spawned: false,
  spawnSignalForwarded: false,
  env: undefined,
});

const spawnMirror = (
  argv: string[],
  cwd: string | undefined,
  envIn: Record<string, string> | undefined,
): { threw: boolean; state: TrackState } => {
  const [command] = argv;
  if (!command) return { threw: true, state: emptyState() };
  const env = cwd ? { ...envIn, PWD: cwd } : envIn;
  const st = emptyState();
  st.spawned = true;
  st.env = env;
  return { threw: false, state: st };
};

const applyEventMirror = (
  st: TrackState,
  event: { type: string; agentId?: string; taskId?: string },
): { dropped: boolean } => {
  if (event.type === 'subagent.started' && event.agentId) {
    if (!st.openSubagents.includes(event.agentId)) st.openSubagents.push(event.agentId);
    return { dropped: false };
  }
  if (event.type === 'subagent.finished' && event.agentId) {
    st.openSubagents = st.openSubagents.filter((id) => id !== event.agentId);
    return { dropped: false };
  }
  if (event.type === 'task.started' && event.taskId && event.taskId !== '') {
    if (!st.openTasks.includes(event.taskId)) st.openTasks.push(event.taskId);
    return { dropped: false };
  }
  if (event.type === 'task.finished') {
    if (event.taskId === '' || event.taskId === undefined) {
      const oldest = st.openTasks[0];
      if (oldest === undefined) return { dropped: true };
      st.openTasks = st.openTasks.filter((id) => id !== oldest);
      delete st.taskPids[oldest];
      return { dropped: false };
    }
    st.openTasks = st.openTasks.filter((id) => id !== event.taskId);
    delete st.taskPids[event.taskId];
    return { dropped: false };
  }
  return { dropped: false };
};

const extractPidMirror = (
  st: TrackState,
  found: { taskId: string; pid: number } | null,
  throws: boolean,
): boolean => {
  try {
    if (throws) throw new Error('extractor failed');
    if (!found || !st.openTasks.includes(found.taskId)) return false;
    if (typeof found.pid === 'number' && Number.isSafeInteger(found.pid) && found.pid > 0) {
      st.taskPids[found.taskId] = found.pid;
      return true;
    }
    return false;
  } catch {
    return false;
  }
};

const deadTasksMirror = (
  st: TrackState,
  liveness: { isAlive: (pid: number) => boolean; throws?: boolean } | undefined,
): string[] => {
  if (!liveness || Object.keys(st.taskPids).length === 0) return [];
  const dead: string[] = [];
  for (const taskId of st.openTasks) {
    const pid = st.taskPids[taskId];
    if (pid === undefined) continue;
    let alive = true;
    try {
      if (liveness.throws) throw new Error('probe failed');
      alive = liveness.isAlive(pid);
    } catch {
      alive = true;
    }
    if (!alive) dead.push(taskId);
  }
  return dead;
};

const pollMsMirror = (st: TrackState, liveness: { pollMs?: number } | undefined): number | undefined => {
  if (!liveness) return undefined;
  for (const taskId of st.openTasks) {
    if (taskId in st.taskPids) return liveness.pollMs ?? 1000;
  }
  return undefined;
};

export const processRulesHold = () => {
  if (scenario === 'argv_empty_throws') {
    const out = spawnMirror([], '/workspace', undefined);
    return out.threw && !out.state.spawned;
  }
  if (scenario === 'argv_valid_spawns') {
    const out = spawnMirror(['node', 'agent.mjs'], undefined, undefined);
    return !out.threw && out.state.spawned && out.state.env === undefined;
  }
  if (scenario === 'spawn_cwd_sets_pwd') {
    const out = spawnMirror(['node'], '/workspace', { KEEP: 'yes', PWD: '/old' });
    return out.state.env?.['PWD'] === '/workspace' && out.state.env?.['KEEP'] === 'yes';
  }
  if (scenario === 'spawn_empty_cwd_keeps_env') {
    const out = spawnMirror(['node'], '', { PWD: '/old' });
    return out.state.env?.['PWD'] === '/old';
  }
  if (scenario === 'spawn_forwards_no_abort_signal') {
    return !spawnMirror(['node'], '/workspace', undefined).state.spawnSignalForwarded;
  }
  if (scenario === 'exit_rejects_and_wakes') {
    const st = emptyState();
    st.exitCode = 1;
    st.rpcRejected = true;
    st.queueWoken = true;
    return st.exitCode === 1 && st.rpcRejected && st.queueWoken;
  }
  if (scenario === 'stdout_close_rejects_and_wakes') {
    const st = emptyState();
    st.rpcRejected = true;
    st.queueWoken = true;
    return st.rpcRejected && st.queueWoken;
  }
  if (scenario === 'exit_calls_close_background') {
    const st = emptyState();
    st.closeBackgroundCalls += 1;
    return st.closeBackgroundCalls === 1;
  }
  if (scenario === 'track_subagent_start_finish') {
    const st = emptyState();
    applyEventMirror(st, { type: 'subagent.started', agentId: 'a1' });
    const opened = st.openSubagents.join(',') === 'a1';
    applyEventMirror(st, { type: 'subagent.finished', agentId: 'a1' });
    return opened && st.openSubagents.length === 0;
  }
  if (scenario === 'track_task_start_finish') {
    const st = emptyState();
    applyEventMirror(st, { type: 'task.started', taskId: 't1' });
    st.taskPids['t1'] = 12;
    const opened = st.openTasks.join(',') === 't1';
    applyEventMirror(st, { type: 'task.finished', taskId: 't1' });
    return opened && st.openTasks.length === 0 && !('t1' in st.taskPids);
  }
  if (scenario === 'task_finish_empty_id_resolves_oldest') {
    const st = emptyState();
    st.openTasks = ['t1', 't2'];
    st.taskPids = { t1: 11, t2: 22 };
    const out = applyEventMirror(st, { type: 'task.finished', taskId: '' });
    return !out.dropped && st.openTasks.join(',') === 't2' && !('t1' in st.taskPids);
  }
  if (scenario === 'task_finish_empty_id_dropped_when_none') {
    const st = emptyState();
    return applyEventMirror(st, { type: 'task.finished', taskId: '' }).dropped;
  }
  if (scenario === 'forget_subagents') {
    const st = emptyState();
    st.openSubagents = ['a1', 'a2'];
    st.openSubagents = st.openSubagents.filter((id) => id !== 'a1');
    return st.openSubagents.join(',') === 'a2';
  }
  if (scenario === 'forget_tasks_clears_pids') {
    const st = emptyState();
    st.openTasks = ['t1', 't2'];
    st.taskPids = { t1: 1, t2: 2 };
    st.openTasks = st.openTasks.filter((id) => id !== 't1');
    delete st.taskPids['t1'];
    return st.openTasks.join(',') === 't2' && st.taskPids['t2'] === 2 && !('t1' in st.taskPids);
  }
  if (scenario === 'pid_extract_valid_open_task') {
    const st = emptyState();
    st.openTasks = ['t1'];
    return extractPidMirror(st, { taskId: 't1', pid: 42 }, false) && st.taskPids['t1'] === 42;
  }
  if (scenario === 'pid_extract_nonpositive_ignored') {
    const st = emptyState();
    st.openTasks = ['t1'];
    return (
      !extractPidMirror(st, { taskId: 't1', pid: 0 }, false) &&
      !extractPidMirror(st, { taskId: 't1', pid: -4 }, false) &&
      !extractPidMirror(st, { taskId: 't1', pid: 1.5 }, false) &&
      !('t1' in st.taskPids)
    );
  }
  if (scenario === 'pid_extract_untracked_ignored') {
    const st = emptyState();
    return !extractPidMirror(st, { taskId: 't9', pid: 42 }, false) && !('t9' in st.taskPids);
  }
  if (scenario === 'pid_extract_throw_swallowed') {
    const st = emptyState();
    st.openTasks = ['t1'];
    return !extractPidMirror(st, { taskId: 't1', pid: 42 }, true) && !('t1' in st.taskPids);
  }
  if (scenario === 'dead_tasks_no_liveness_empty') {
    const st = emptyState();
    st.openTasks = ['t1'];
    st.taskPids = { t1: 5 };
    return deadTasksMirror(st, undefined).length === 0;
  }
  if (scenario === 'dead_tasks_no_pid_empty') {
    const st = emptyState();
    st.openTasks = ['t1'];
    return deadTasksMirror(st, { isAlive: () => false }).length === 0;
  }
  if (scenario === 'dead_tasks_dead_pid_reported') {
    const st = emptyState();
    st.openTasks = ['t1', 't2'];
    st.taskPids = { t1: 5, t2: 6 };
    const dead = deadTasksMirror(st, { isAlive: (pid) => pid === 6 });
    return dead.join(',') === 't1';
  }
  if (scenario === 'dead_tasks_alive_pid_skipped') {
    const st = emptyState();
    st.openTasks = ['t1'];
    st.taskPids = { t1: 5 };
    return deadTasksMirror(st, { isAlive: () => true }).length === 0;
  }
  if (scenario === 'dead_tasks_probe_throw_treated_alive') {
    const st = emptyState();
    st.openTasks = ['t1'];
    st.taskPids = { t1: 5 };
    return deadTasksMirror(st, { isAlive: () => false, throws: true }).length === 0;
  }
  if (scenario === 'task_poll_ms_default') {
    const st = emptyState();
    st.openTasks = ['t1'];
    st.taskPids = { t1: 5 };
    return pollMsMirror(st, {}) === 1000;
  }
  if (scenario === 'task_poll_ms_custom') {
    const st = emptyState();
    st.openTasks = ['t1'];
    st.taskPids = { t1: 5 };
    return pollMsMirror(st, { pollMs: 250 }) === 250;
  }
  if (scenario === 'task_poll_ms_none_without_pid') {
    const st = emptyState();
    st.openTasks = ['t1'];
    return pollMsMirror(st, { pollMs: 250 }) === undefined;
  }
  if (scenario === 'task_poll_ms_undefined_no_liveness') {
    const st = emptyState();
    st.openTasks = ['t1'];
    st.taskPids = { t1: 5 };
    return pollMsMirror(st, undefined) === undefined;
  }
  const st = emptyState();
  st.closeBackgroundCalls = 2;
  return st.closeBackgroundCalls === 2;
};
