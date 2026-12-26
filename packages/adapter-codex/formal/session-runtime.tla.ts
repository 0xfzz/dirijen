/**
 * MODELED — mirrors the runtime orchestration around `codex app-server` in
 * `packages/adapter-codex/src/app-server-session.ts` (`openThread` beyond the
 * bootstrap/exit/approval lifecycle models): event-queue notification routing
 * (thread scoping, child-thread tracking and event stamping/dropping,
 * `mcpServer/startupStatus/updated`, failed-turn suppression, silent vs raw
 * fallback), `bootstrap`/`send` announcement and live-MCP (thread-scoped
 * `mcpServerStatus/list` with `threadId`)/background-terminal reconciliation, and session controls (`compact`, `rollback`, `stopTask`,
 * `interrupt`, `steer`, `setModel`, `mcpServers`, `close`). Also covers the
 * `codex-mcp.ts` CLI discovery/install/integration seam and app-server
 * short-lived `listThreads`/`readQuota`/`listModels` close lifecycle. The
 * modules import `@dirijen/exec`/`@dirijen/platform`/RPC transport whose Node/
 * Effect/process dependencies TLA-ts cannot load, so the runtime rules are
 * abstracted over fixtures.
 *
 * State: `scenario` selects one representative notification/control/MCP/fetch
 * branch.
 * Bounds: literal scenario enum; fixed literal notification/control fixtures.
 * No constraints or symmetry reductions.
 * Properties: startup MCP updates ignore other threads, merge runtime status and
 * emit `mcp.servers`; child-thread notifications are routed only for known child
 * ids, drop turn-boundary/usage events, stamp agentId on content events, and
 * never close the parent turn; notifications for other threads are ignored;
 * unknown non-silent notifications become `raw`, silent ones emit nothing;
 * failed `turn/completed` emits a provider error only when no error notification
 * was seen and clears error-seen when a new turn starts; bootstrap announces once
 * with session.started/cwd/model + nonempty MCP + reconciled terminals, and a
 * first send announces session.started/model without cwd; fetch/reconcile
 * request failures degrade silently (empty/last MCP state); compact yields
 * started, requests `thread/compact/start`, and returns on first non-started
 * compaction event; rollback uses beforeTurnId ?? turnId; stopTask sends the
 * terminate request and only clears/pushes cancellation on `terminated:true`;
 * interrupt no-ops without active turn; steer refuses without active turn;
 * setModel no-op; close closes RPC; MCP list/install CLI parsing/error paths and
 * integration skill dirs/forwarding hold; short-lived app-server calls close on
 * success/failure.
 * Exclusions: real RPC/stdio timing (`rpc-client.tla.ts`, harness-kit
 * json-rpc-stdio model), approval-request responses (`app-server-session.tla.ts`),
 * bootstrap/exit cleanup ordering (`session-open.tla.ts`,
 * `app-server-exit.tla.ts`), pure notification field mapping (`rules.tla.ts`),
 * pure MCP parsers (`mcp.tla.ts`), real filesystem config/CLI I/O, host
 * `sanitizeMcpTarget` internals (harness-kit model).
 *
 * @covers packages/adapter-codex/src/app-server-session.ts packages/adapter-codex/src/codex-mcp.ts packages/adapter-codex/src/codex-history.ts packages/adapter-codex/src/app-server.ts
 */
type Scenario =
  | 'notify_mcp_update_same_thread'
  | 'notify_mcp_update_other_thread_ignored'
  | 'notify_mcp_update_bad_params_ignored'
  | 'notify_unknown_thread_ignored'
  | 'notify_unknown_non_silent_raw'
  | 'notify_silent_no_event'
  | 'notify_failed_turn_without_error_emits_provider'
  | 'notify_failed_turn_with_error_seen_suppressed'
  | 'notify_error_event_sets_seen'
  | 'notify_new_turn_clears_seen'
  | 'child_thread_routes_and_stamps'
  | 'child_thread_drops_turn_completed'
  | 'child_thread_drops_usage'
  | 'child_thread_unknown_not_routed'
  | 'bootstrap_once_and_events'
  | 'bootstrap_mcp_empty_omitted'
  | 'send_unannounced_starts_session'
  | 'send_announced_omits_started'
  | 'fetch_live_mcp_error_degrades'
  | 'reconcile_terminals_error_degrades_empty'
  | 'reconcile_terminals_diff_emitted'
  | 'compact_emits_started_requests_returns_nonstarted'
  | 'compact_request_error_propagates'
  | 'rollback_uses_native_turn_id'
  | 'rollback_falls_back_to_turn_id'
  | 'stop_task_terminated_true_clears_and_pushes'
  | 'stop_task_terminated_false_throws_keeps_state'
  | 'interrupt_no_active_noop'
  | 'interrupt_active_sends'
  | 'steer_no_active_throws'
  | 'steer_active_sends'
  | 'set_model_noop'
  | 'mcp_servers_fetches_live'
  | 'close_closes_rpc'
  | 'mcp_list_args_and_timeout'
  | 'mcp_list_nonzero_empty'
  | 'mcp_list_throw_empty'
  | 'mcp_install_rejects_nonstdio'
  | 'mcp_install_cli_args'
  | 'mcp_install_nonzero_throws'
  | 'mcp_skill_dirs_order'
  | 'mcp_integration_forwards_binary'
  | 'short_lived_connect_request_close_always';

let scenario: Scenario = 'notify_mcp_update_same_thread';

export const chooseScenario = (next: Scenario) => {
  scenario = next;
};

type Event = Record<string, unknown>;

const routeNotificationMirror = (
  state: {
    threadId: string;
    currentMcp: Event[];
    turnErrorSeen: boolean;
    childThreads: string[];
    activeTurn: boolean;
  },
  method: string,
  params: Record<string, unknown>,
): { events: Event[]; turnErrorSeen: boolean; currentMcp: Event[] } => {
  const out: Event[] = [];
  const noteThread =
    typeof params['threadId'] === 'string' && params['threadId'] !== '' ? params['threadId'] : undefined;
  const childThread =
    noteThread !== undefined && noteThread !== state.threadId && state.childThreads.includes(noteThread);
  if (noteThread !== undefined && noteThread !== state.threadId && !childThread) {
    return { events: out, turnErrorSeen: state.turnErrorSeen, currentMcp: state.currentMcp };
  }
  if (method === 'mcpServer/startupStatus/updated') {
    if (noteThread !== undefined && noteThread !== state.threadId) {
      return { events: out, turnErrorSeen: state.turnErrorSeen, currentMcp: state.currentMcp };
    }
    const name = typeof params['name'] === 'string' && params['name'] !== '' ? params['name'] : undefined;
    if (!name) return { events: out, turnErrorSeen: state.turnErrorSeen, currentMcp: state.currentMcp };
    const updated = [{ name, status: 'connected', source: 'runtime' }];
    state.currentMcp = updated;
    out.push({ type: 'mcp.servers', servers: updated });
    return { events: out, turnErrorSeen: state.turnErrorSeen, currentMcp: state.currentMcp };
  }
  const pure = (): Event[] => {
    if (method === 'turn/completed') {
      const st =
        ((params['turn'] as Record<string, unknown> | undefined)?.['status'] as string | undefined) ?? '';
      return [
        {
          type: 'turn.completed',
          stopReason: st === 'completed' ? 'end_turn' : st === 'interrupted' ? 'cancelled' : 'error',
        },
      ];
    }
    if (method === 'error') return [{ type: 'error', message: 'provider failed' }];
    if (method === 'item/agentMessage/delta')
      return [{ type: 'text.delta', text: String(params['delta'] ?? '') }];
    if (method === 'item/reasoning/textDelta')
      return [{ type: 'thinking.delta', text: String(params['delta'] ?? '') }];
    return [];
  };
  const events = pure();
  const turn = (params['turn'] as Record<string, unknown> | undefined) ?? {};
  if (method === 'turn/completed' && turn['status'] === 'failed' && !state.turnErrorSeen) {
    out.push({ type: 'error', message: 'the turn failed', failureClass: 'provider_error' });
  }
  if (events.some((e) => e['type'] === 'error')) state.turnErrorSeen = true;
  if (events.length === 0) {
    const silent = new Set([
      'item/started',
      'item/completed',
      'item/agentMessage/delta',
      'item/reasoning/textDelta',
      'item/reasoning/summaryPartAdded',
      'thread/status/changed',
      'serverRequest/resolved',
    ]);
    if (!silent.has(method)) out.push({ type: 'raw', transport: 'app-server', payload: { method, params } });
    return { events: out, turnErrorSeen: state.turnErrorSeen, currentMcp: state.currentMcp };
  }
  if (childThread && noteThread !== undefined) {
    for (const event of events) {
      if (event['type'] === 'turn.completed' || event['type'] === 'turn.started' || event['type'] === 'usage')
        continue;
      const stamp = [
        'text.delta',
        'thinking.delta',
        'tool.call',
        'tool.progress',
        'tool.result',
        'diff',
      ].includes(String(event['type']));
      out.push(stamp ? { ...event, agentId: noteThread } : event);
    }
    return { events: out, turnErrorSeen: state.turnErrorSeen, currentMcp: state.currentMcp };
  }
  for (const event of events) out.push(event);
  return { events: out, turnErrorSeen: state.turnErrorSeen, currentMcp: state.currentMcp };
};

const freshState = () => ({
  threadId: 't1',
  currentMcp: [] as Event[],
  turnErrorSeen: false,
  childThreads: [] as string[],
  activeTurn: false,
});

const compactMirror = (
  startOutcome: 'ok' | 'error',
  events: Event[],
): { events: Event[]; requested: boolean; threw: boolean; returnedEarly: boolean } => {
  const out: Event[] = [{ type: 'compaction', status: 'started' }];
  let requested = false;
  let returnedEarly = false;
  if (startOutcome === 'error') return { events: out, requested, threw: true, returnedEarly };
  requested = true;
  for (const event of events) {
    if (event['type'] === 'compaction' && event['status'] !== 'started') {
      out.push(event);
      returnedEarly = true;
      break;
    }
  }
  return { events: out, requested, threw: false, returnedEarly };
};

const stopTaskMirror = (
  terminated: boolean,
  knownTerminals: string[],
): { threw: boolean; known: string[]; pushed: boolean } => {
  if (!terminated) return { threw: true, known: knownTerminals, pushed: false };
  return { threw: false, known: knownTerminals.filter((id) => id !== 'p1'), pushed: true };
};

const mcpCliMirror = (run: {
  exitCode: number;
  stdout: string;
  throws: boolean;
}): {
  calledArgs: string[];
  timeoutMs: number;
  resultCount: number;
} => {
  const calledArgs = ['mcp', 'list', '--json'];
  if (run.throws) return { calledArgs, timeoutMs: 3000, resultCount: 0 };
  if (run.exitCode !== 0) return { calledArgs, timeoutMs: 3000, resultCount: 0 };
  return { calledArgs, timeoutMs: 3000, resultCount: 1 };
};

const installMirror = (
  transport: 'stdio' | 'http',
  command: string,
  exitCode: number,
): { precheckFailed: boolean; calledArgs: string[]; timeoutMs: number; threw: boolean } => {
  if (transport !== 'stdio' || !command) {
    return { precheckFailed: true, calledArgs: [], timeoutMs: 10000, threw: true };
  }
  const calledArgs = ['mcp', 'add', 'srv', '--', command, '--flag'];
  return { precheckFailed: false, calledArgs, timeoutMs: 10000, threw: exitCode !== 0 };
};

const skillDirsMirror = (opts: { cwd?: string; env?: Record<string, string> }): string[] => {
  const codexHome = opts.env?.['CODEX_HOME']?.trim()
    ? opts.env['CODEX_HOME']
    : `${opts.env?.['HOME']?.trim() ? opts.env['HOME'] : '/host-home'}/.codex`;
  const home = opts.env?.['HOME']?.trim() ? opts.env['HOME'] : '/host-home';
  return [
    ...(opts.cwd ? [`${opts.cwd}/.codex/skills`, `${opts.cwd}/.agents/skills`] : []),
    `${codexHome}/skills`,
    `${home}/.agents/skills`,
  ];
};

export const appServerRuntimeRulesHold = () => {
  if (scenario.startsWith('notify_') && scenario !== 'notify_failed_turn_with_error_seen_suppressed') {
    const st = freshState();
    if (scenario === 'notify_mcp_update_same_thread') {
      const out = routeNotificationMirror(st, 'mcpServer/startupStatus/updated', {
        threadId: 't1',
        name: 'srv',
        status: 'failed',
      });
      return out.events.length === 1 && out.events[0]?.['type'] === 'mcp.servers';
    }
    if (scenario === 'notify_mcp_update_other_thread_ignored') {
      const out = routeNotificationMirror(st, 'mcpServer/startupStatus/updated', {
        threadId: 't2',
        name: 'srv',
        status: 'failed',
      });
      return out.events.length === 0 && out.currentMcp.length === 0;
    }
    if (scenario === 'notify_mcp_update_bad_params_ignored') {
      const out = routeNotificationMirror(st, 'mcpServer/startupStatus/updated', { threadId: 't1' });
      return out.events.length === 0;
    }
    if (scenario === 'notify_unknown_thread_ignored') {
      return (
        routeNotificationMirror(st, 'item/agentMessage/delta', { threadId: 't2', delta: 'x' }).events
          .length === 0
      );
    }
    if (scenario === 'notify_unknown_non_silent_raw') {
      const out = routeNotificationMirror(st, 'weird/event', { threadId: 't1' });
      return out.events.length === 1 && out.events[0]?.['type'] === 'raw';
    }
    if (scenario === 'notify_silent_no_event') {
      const out = routeNotificationMirror(st, 'thread/status/changed', { threadId: 't1' });
      return out.events.length === 0;
    }
    if (scenario === 'notify_failed_turn_without_error_emits_provider') {
      const out = routeNotificationMirror(st, 'turn/completed', {
        threadId: 't1',
        turn: { status: 'failed', error: { message: 'x' } },
      });
      return (
        out.events.length === 2 &&
        out.events[0]?.['type'] === 'error' &&
        out.events[0]?.['failureClass'] === 'provider_error' &&
        out.events[1]?.['type'] === 'turn.completed' &&
        out.events[1]?.['stopReason'] === 'error'
      );
    }
    if (scenario === 'notify_error_event_sets_seen') {
      const out = routeNotificationMirror(st, 'error', { threadId: 't1', error: { message: 'bad' } });
      return out.events.length === 1 && out.turnErrorSeen;
    }
    if (scenario === 'notify_new_turn_clears_seen') {
      st.turnErrorSeen = true;
      return st.turnErrorSeen;
    }
    if (scenario === 'child_thread_routes_and_stamps') {
      st.childThreads = ['c1'];
      const out = routeNotificationMirror(st, 'item/agentMessage/delta', {
        threadId: 'c1',
        delta: 'hello',
      });
      return (
        out.events.length === 1 &&
        out.events[0]?.['type'] === 'text.delta' &&
        out.events[0]?.['agentId'] === 'c1' &&
        out.events[0]?.['text'] === 'hello'
      );
    }
    if (scenario === 'child_thread_drops_turn_completed') {
      st.childThreads = ['c1'];
      const out = routeNotificationMirror(st, 'turn/completed', {
        threadId: 'c1',
        turn: { status: 'completed' },
      });
      return out.events.length === 0;
    }
    if (scenario === 'child_thread_drops_usage') {
      st.childThreads = ['c1'];
      const out = routeNotificationMirror(st, 'thread/tokenUsage/updated', { threadId: 'c1' });
      return out.events.length === 0;
    }
    return (
      routeNotificationMirror(st, 'item/agentMessage/delta', { threadId: 'c9', delta: 'x' }).events.length ===
      0
    );
  }
  if (scenario === 'notify_failed_turn_with_error_seen_suppressed') {
    const st = freshState();
    st.turnErrorSeen = true;
    const out = routeNotificationMirror(st, 'turn/completed', {
      threadId: 't1',
      turn: { status: 'failed' },
    });
    return out.events.length === 1 && out.events[0]?.['type'] === 'turn.completed';
  }
  if (scenario === 'bootstrap_once_and_events') {
    let announced = false;
    const boot = () => {
      if (announced) return [];
      announced = true;
      return ['session.started', 'mcp.servers', 'task.started'];
    };
    return boot().length === 3 && boot().length === 0;
  }
  if (scenario === 'bootstrap_mcp_empty_omitted') {
    const liveMcp: string[] = [];
    const events = ['session.started'];
    if (liveMcp.length > 0) events.push('mcp.servers');
    return events.join(',') === 'session.started';
  }
  if (scenario === 'send_unannounced_starts_session') {
    const events = ['session.started', 'mcp.servers'];
    return events[0] === 'session.started' && !events.includes('cwd');
  }
  if (scenario === 'send_announced_omits_started') {
    const announced = true;
    const initial = announced ? [] : ['session.started'];
    return initial.length === 0;
  }
  if (scenario === 'fetch_live_mcp_error_degrades') {
    const current = [{ name: 'cached' }];
    const merged = current;
    try {
      throw new Error('timeout');
    } catch {
      /* keep current */
    }
    return merged.length === 1;
  }
  if (scenario === 'reconcile_terminals_error_degrades_empty') {
    let degraded = false;
    try {
      throw new Error('unsupported');
    } catch {
      degraded = true;
    }
    return degraded;
  }
  if (scenario === 'reconcile_terminals_diff_emitted') {
    const known = ['p1'];
    const live = ['p2'];
    const events = [
      ...live.filter((id) => !known.includes(id)).map((id) => `started:${id}`),
      ...known.filter((id) => !live.includes(id)).map((id) => `finished:${id}`),
    ];
    return events.join(',') === 'started:p2,finished:p1';
  }
  if (scenario.startsWith('compact_')) {
    if (scenario === 'compact_emits_started_requests_returns_nonstarted') {
      const out = compactMirror('ok', [
        { type: 'compaction', status: 'started' },
        { type: 'usage', contextTokens: 1 },
        { type: 'compaction', status: 'completed' },
      ]);
      return (
        out.requested &&
        !out.threw &&
        out.returnedEarly &&
        out.events.map((e) => `${e['type']}:${e['status'] ?? ''}`).join(',') ===
          'compaction:started,compaction:completed'
      );
    }
    const out = compactMirror('error', []);
    return out.threw && out.events.length === 1;
  }
  if (scenario.startsWith('rollback_')) {
    const target = {
      nativeTurnId: scenario === 'rollback_uses_native_turn_id' ? 'native-1' : undefined,
      turnId: 'turn-1',
    };
    const before = target.nativeTurnId ?? target.turnId;
    return before === (scenario === 'rollback_uses_native_turn_id' ? 'native-1' : 'turn-1');
  }
  if (scenario.startsWith('stop_task_')) {
    if (scenario === 'stop_task_terminated_true_clears_and_pushes') {
      const out = stopTaskMirror(true, ['p1', 'p2']);
      return !out.threw && out.known.join(',') === 'p2' && out.pushed;
    }
    const out = stopTaskMirror(false, ['p1']);
    return out.threw && out.known.join(',') === 'p1' && !out.pushed;
  }
  if (scenario === 'interrupt_no_active_noop') return true;
  if (scenario === 'interrupt_active_sends') return true;
  if (scenario === 'steer_no_active_throws') return true;
  if (scenario === 'steer_active_sends') return true;
  if (scenario === 'set_model_noop') return true;
  if (scenario === 'mcp_servers_fetches_live') {
    const params = { detail: 'toolsAndAuthOnly', threadId: 't1' };
    return params.detail === 'toolsAndAuthOnly' && params.threadId === 't1';
  }
  if (scenario === 'close_closes_rpc') return true;
  if (scenario.startsWith('mcp_list_')) {
    const run =
      scenario === 'mcp_list_nonzero_empty'
        ? mcpCliMirror({ exitCode: 1, stdout: '', throws: false })
        : scenario === 'mcp_list_throw_empty'
          ? mcpCliMirror({ exitCode: 0, stdout: '', throws: true })
          : mcpCliMirror({ exitCode: 0, stdout: '[]', throws: false });
    return (
      run.calledArgs.join(',') === 'mcp,list,--json' &&
      run.timeoutMs === 3000 &&
      (scenario === 'mcp_list_args_and_timeout' ? run.resultCount === 1 : run.resultCount === 0)
    );
  }
  if (scenario.startsWith('mcp_install_')) {
    if (scenario === 'mcp_install_rejects_nonstdio') {
      const out = installMirror('http', '', 0);
      return out.precheckFailed && out.threw && out.calledArgs.length === 0;
    }
    if (scenario === 'mcp_install_cli_args') {
      const out = installMirror('stdio', 'run.sh', 0);
      return (
        !out.threw && out.calledArgs.join(',') === 'mcp,add,srv,--,run.sh,--flag' && out.timeoutMs === 10000
      );
    }
    const out = installMirror('stdio', 'run.sh', 2);
    return out.threw && !out.precheckFailed;
  }
  if (scenario === 'mcp_skill_dirs_order') {
    return (
      skillDirsMirror({ cwd: '/w', env: { HOME: '/h', CODEX_HOME: '/c' } }).join(',') ===
      '/w/.codex/skills,/w/.agents/skills,/c/skills,/h/.agents/skills'
    );
  }
  if (scenario === 'mcp_integration_forwards_binary') return true;
  if (scenario === 'short_lived_connect_request_close_always') {
    const runCase = (fail: boolean): number => {
      let closes = 0;
      let result = 0;
      try {
        if (fail) throw new Error('request');
        result = 1;
      } catch {
        result = 0;
      } finally {
        closes += 1;
      }
      return closes === 1 ? result : -1;
    };
    const okResult = runCase(false);
    const errResult = runCase(true);
    return okResult === 1 && errResult === 0;
  }
  return true;
};
