/**
 * DIRECT + MODELED — exercises the pure agy protocol/control seam
 * `packages/adapter-agy/src/agy-events-pure.ts` directly (`questionFromUpdate`,
 * `agyCompactFromTurn`, `parseAgyLoginStatus`), which `packages/adapter-agy/src/agy.ts`
 * re-exports and delegates to. `backgroundFromUpdate` now lives in `agy-markers.ts`
 * and consumes `@dirijen/acp`'s shared update-text helper, whose acp package root
 * pulls Node/platform/Effect modules TLA-ts cannot load, so its rules are mirrored
 * here. Also mirrors the remaining agy rules whose modules pull Node/platform I/O:
 *   - `src/agy-mcp.ts`: MCP table parsing, status/transport normalization and
 *     config entry validation;
 *   - `src/index.ts`: launch argv/login/probe composition from adapter options.
 *
 * State: `scenario` selects one representative input branch.
 * Bounds: literal scenario enum; one input per state.
 * No constraints or symmetry reductions.
 * Exclusions: process spawning, filesystem config reads/writes, real auth
 * commands, exact formatted question detail text beyond prompt/option joins.
 *
 * @covers packages/adapter-agy/src/agy.ts packages/adapter-agy/src/agy-events-pure.ts packages/adapter-agy/src/agy-mcp.ts packages/adapter-agy/src/index.ts
 */
import type { AgentEvent } from '@dirijen/protocol/adapter';
import { agyCompactFromTurn, parseAgyLoginStatus, questionFromUpdate } from '../src/agy-events-pure.ts';

// --- local mirror of `backgroundFromUpdate` + shared ACP update text walk -------

type Rec = Record<string, unknown>;
const asObj = (value: unknown): Rec | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Rec) : undefined;
const asStr = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined;

const textsFromAcpUpdateMirror = (record: Rec): string[] => {
  const texts: string[] = [];
  const push = (value: unknown): void => {
    const text = asStr(value);
    if (text) texts.push(text);
    const rec = asObj(value);
    if (rec) {
      const own = asStr(rec['text']) ?? asStr(asObj(rec['content'])?.['text']) ?? asStr(rec['output']);
      if (own) texts.push(own);
    }
  };
  if (Array.isArray(record['content'])) {
    for (const item of record['content']) {
      push(item);
      push(asObj(item)?.['content']);
    }
  } else {
    push(record['content']);
  }
  push(record['rawOutput']);
  return texts;
};

const AGY_TASK_ID_PATTERN = '[A-Za-z0-9._-]+\\/task-\\d+';

const backgroundFromUpdate = (update: unknown): AgentEvent[] | null => {
  const record = asObj(update);
  if (!record) return null;
  const kind = String(record['sessionUpdate'] ?? '');
  const joined = textsFromAcpUpdateMirror(record).join('\n');
  const startedRe = new RegExp(
    `^Tool is running as a background task with task id:\\s*(${AGY_TASK_ID_PATTERN})\\s*$`,
    'm',
  );
  const descRe = /^Task Description:\s*([^\n]+)/m;
  const finishedRe = new RegExp(
    `Task id "(${AGY_TASK_ID_PATTERN})" (finished with result|was canceled|was cancelled)`,
  );
  const senderRe = new RegExp(`sender=\\s*(${AGY_TASK_ID_PATTERN})\\b`);

  if (kind === 'tool_call_update') {
    if (record['status'] !== undefined && record['status'] !== 'completed') return null;
    if (record['kind'] !== undefined && record['kind'] !== 'execute') return null;
    if (record['name'] !== undefined && record['name'] !== 'run_command') return null;
    const rawOut = asObj(record['rawOutput']);
    if (rawOut && (typeof rawOut['exit_code'] === 'number' || typeof rawOut['exitCode'] === 'number')) {
      return null;
    }
    if (/^Command exited with code\b/m.test(joined)) return null;
    const started = startedRe.exec(joined);
    if (!started) return null;
    const taskId = started[1] ?? '';
    const title = descRe.exec(joined)?.[1]?.trim();
    return [{ type: 'task.started', taskId, kind: 'shell', ...(title ? { title } : {}) }];
  }

  if (kind !== 'agent_message_chunk' && kind !== 'user_message_chunk') return null;
  const finished =
    finishedRe.exec(joined) ??
    (() => {
      const sender = senderRe.exec(joined);
      return sender && /finished with result/.test(joined)
        ? [sender[0], sender[1], 'finished with result']
        : null;
    })();
  if (!finished) return null;
  const taskId = finished[1] ?? '';
  const verb = finished[2] ?? '';
  const status = verb.startsWith('was') ? 'cancelled' : /command failed/i.test(joined) ? 'failed' : 'ok';
  return [{ type: 'task.finished', taskId, status }];
};

type Scenario =
  | 'q_not_question'
  | 'q_single'
  | 'q_many'
  | 'q_none'
  | 'q_flat'
  | 'bg_start'
  | 'bg_start_no_desc'
  | 'bg_non_completed'
  | 'bg_wrong_kind'
  | 'bg_exited_meta'
  | 'bg_exited_text'
  | 'bg_finish_ok'
  | 'bg_finish_failed'
  | 'bg_finish_cancelled'
  | 'bg_finish_sender'
  | 'bg_stabilized'
  | 'cp_error'
  | 'cp_not_end'
  | 'cp_refusal'
  | 'cp_ok'
  | 'cp_usage_only'
  | 'cp_min'
  | 'login_ok'
  | 'login_ok_no_match'
  | 'login_exit1'
  | 'login_exit2_text'
  | 'login_exit2_other'
  | 'login_token_label'
  | 'mcp_header'
  | 'mcp_stdio'
  | 'mcp_http'
  | 'mcp_sse'
  | 'mcp_short'
  | 'mcp_no_target'
  | 'mcp_install_stdio'
  | 'mcp_install_bare'
  | 'mcp_install_http'
  | 'mcp_install_missing_url'
  | 'mcp_install_missing_command'
  | 'launch_default'
  | 'launch_custom_binary'
  | 'launch_no_pps'
  | 'launch_extra_pps'
  | 'launch_extra_tail'
  | 'launch_appdata'
  | 'launch_appdata_extra';

let scenario: Scenario = 'q_single';

export const chooseScenario = (next: Scenario) => {
  scenario = next;
};

// --- direct production mappings -----------------------------------------------

export const questionRulesHold = () => {
  if (!scenario.startsWith('q_')) return true;
  if (scenario === 'q_not_question') {
    return questionFromUpdate({ sessionUpdate: 'tool_call', name: 'other' }) === null;
  }
  if (scenario === 'q_none') {
    return (
      questionFromUpdate({ sessionUpdate: 'tool_call', name: 'ask_question', args: { questions: [] } }) ===
      null
    );
  }
  if (scenario === 'q_flat') {
    const draft = questionFromUpdate({
      sessionUpdate: 'tool_call',
      name: 'ask_question',
      question: 'Flat?',
      options: ['A', 'B'],
      is_multi_select: true,
    });
    return (
      draft !== null &&
      draft.behaviour === 'turn-ending' &&
      draft.title === 'Flat?' &&
      draft.questions?.length === 1 &&
      draft.questions[0]?.id === 'q1' &&
      draft.questions[0]?.multi === true &&
      draft.questions[0]?.options?.length === 2 &&
      draft.questions[0]?.options?.[0]?.id === '1:A'
    );
  }
  if (scenario === 'q_single') {
    const draft = questionFromUpdate({
      sessionUpdate: 'tool_call',
      name: 'ask_question',
      args: {
        questions: [
          {
            id: 'pick',
            question: 'Pick one',
            is_multi_select: true,
            options: [{ label: 'Alpha', value: 'a' }, { label: 'Beta' }],
          },
        ],
      },
    });
    return (
      draft !== null &&
      draft.kind === 'question' &&
      draft.behaviour === 'turn-ending' &&
      draft.title === 'Pick one' &&
      draft.canDefer === true &&
      draft.questions?.length === 1 &&
      draft.questions[0]?.id === 'pick' &&
      draft.questions[0]?.multi === true &&
      draft.questions[0]?.options?.[0]?.id === 'a' &&
      draft.questions[0]?.options?.[1]?.id === '2:Beta' &&
      draft.detail === 'Pick one\n  - Alpha\n  - Beta'
    );
  }
  const draft = questionFromUpdate({
    sessionUpdate: 'tool_call',
    name: 'ask_question',
    args: {
      questions: [
        { question: 'First' },
        { question: '   ' },
        { question: 'Second', options: ['yes', 'no'], is_multi_select: false },
      ],
    },
  });
  return (
    draft !== null &&
    draft.questions?.length === 2 &&
    draft.questions[0]?.id === 'q1' &&
    draft.questions[0]?.multi === false &&
    draft.questions[0]?.options === undefined &&
    draft.questions[1]?.id === 'q3' &&
    draft.questions[1]?.options?.length === 2 &&
    draft.title === 'First'
  );
};

export const backgroundRulesHold = () => {
  if (!scenario.startsWith('bg_')) return true;
  if (scenario === 'bg_start') {
    const events = backgroundFromUpdate({
      sessionUpdate: 'tool_call_update',
      status: 'completed',
      kind: 'execute',
      name: 'run_command',
      content: [
        'Tool is running as a background task with task id: conv/task-11\nTask Description: Build app',
      ],
    });
    return (
      events?.length === 1 &&
      events[0]?.type === 'task.started' &&
      events[0]?.taskId === 'conv/task-11' &&
      events[0]?.kind === 'shell' &&
      events[0]?.title === 'Build app'
    );
  }
  if (scenario === 'bg_start_no_desc') {
    const events = backgroundFromUpdate({
      sessionUpdate: 'tool_call_update',
      status: 'completed',
      content: ['Tool is running as a background task with task id: conv/task-12'],
    });
    return events?.length === 1 && events[0]?.type === 'task.started' && !('title' in events[0]);
  }
  if (scenario === 'bg_non_completed') {
    return (
      backgroundFromUpdate({
        sessionUpdate: 'tool_call_update',
        status: 'in_progress',
        content: ['Tool is running as a background task with task id: conv/task-1'],
      }) === null
    );
  }
  if (scenario === 'bg_wrong_kind') {
    return (
      backgroundFromUpdate({
        sessionUpdate: 'tool_call_update',
        status: 'completed',
        kind: 'read',
        content: ['Tool is running as a background task with task id: conv/task-1'],
      }) === null
    );
  }
  if (scenario === 'bg_exited_meta') {
    return (
      backgroundFromUpdate({
        sessionUpdate: 'tool_call_update',
        status: 'completed',
        rawOutput: { exit_code: 0 },
        content: ['Tool is running as a background task with task id: conv/task-1'],
      }) === null
    );
  }
  if (scenario === 'bg_exited_text') {
    return (
      backgroundFromUpdate({
        sessionUpdate: 'tool_call_update',
        status: 'completed',
        content: [
          'Command exited with code 0\nTool is running as a background task with task id: conv/task-1',
        ],
      }) === null
    );
  }
  if (scenario === 'bg_finish_ok') {
    const events = backgroundFromUpdate({
      sessionUpdate: 'agent_message_chunk',
      content: ['Task id "conv/task-7" finished with result:\nThe command completed successfully.'],
    });
    return (
      events?.length === 1 &&
      events[0]?.type === 'task.finished' &&
      events[0]?.status === 'ok' &&
      events[0]?.taskId === 'conv/task-7'
    );
  }
  if (scenario === 'bg_finish_failed') {
    const events = backgroundFromUpdate({
      sessionUpdate: 'agent_message_chunk',
      content: ['Task id "conv/task-7" finished with result:\nThe command failed with exit 1'],
    });
    return events?.length === 1 && events[0]?.type === 'task.finished' && events[0]?.status === 'failed';
  }
  if (scenario === 'bg_finish_cancelled') {
    const events = backgroundFromUpdate({
      sessionUpdate: 'agent_message_chunk',
      content: ['Task id "conv/task-7" was canceled by the user'],
    });
    return events?.length === 1 && events[0]?.type === 'task.finished' && events[0]?.status === 'cancelled';
  }
  if (scenario === 'bg_finish_sender') {
    const events = backgroundFromUpdate({
      sessionUpdate: 'agent_message_chunk',
      content: ['sender= conv/task-8\nfinished with result'],
    });
    return events?.length === 1 && events[0]?.type === 'task.finished' && events[0]?.taskId === 'conv/task-8';
  }
  return (
    backgroundFromUpdate({
      sessionUpdate: 'agent_message_chunk',
      content: ['Waiting for input (stabilized)'],
    }) === null
  );
};

export const compactRulesHold = () => {
  if (!scenario.startsWith('cp_')) return true;
  if (scenario === 'cp_error') {
    const events = agyCompactFromTurn({ stopReason: 'end_turn', hadError: true, text: '' });
    return events.length === 1 && events[0]?.type === 'compaction' && events[0]?.status === 'failed';
  }
  if (scenario === 'cp_not_end') {
    const events = agyCompactFromTurn({ stopReason: 'cancelled', hadError: false, text: '' });
    return events.length === 1 && events[0]?.type === 'compaction' && events[0]?.status === 'failed';
  }
  if (scenario === 'cp_refusal') {
    const events = agyCompactFromTurn({
      stopReason: 'end_turn',
      hadError: false,
      text: ' Nothing to compact ',
    });
    return (
      events.length === 2 &&
      events[0]?.type === 'compaction' &&
      events[0]?.status === 'failed' &&
      events[1]?.type === 'error' &&
      events[1]?.message === 'Nothing to compact'
    );
  }
  if (scenario === 'cp_ok') {
    const events = agyCompactFromTurn({
      stopReason: 'end_turn',
      hadError: false,
      text: '',
      turnUsage: { inputTokens: 100, outputTokens: 20, contextWindow: 1000 },
    });
    return (
      events.length === 2 &&
      events[0]?.type === 'compaction' &&
      events[0]?.status === 'completed' &&
      events[0]?.tokensBefore === 100 &&
      events[0]?.tokensAfter === 20 &&
      events[1]?.type === 'usage' &&
      events[1]?.contextTokens === 20 &&
      events[1]?.contextWindow === 1000
    );
  }
  if (scenario === 'cp_usage_only') {
    const events = agyCompactFromTurn({
      stopReason: 'end_turn',
      hadError: false,
      text: '',
      usageUpdate: { contextWindow: 1000 },
    });
    return (
      events.length === 2 &&
      events[0]?.type === 'compaction' &&
      events[0]?.status === 'completed' &&
      !('tokensBefore' in events[0]) &&
      events[1]?.type === 'usage' &&
      events[1]?.contextWindow === 1000
    );
  }
  const events = agyCompactFromTurn({ stopReason: 'end_turn', hadError: false, text: '' });
  return events.length === 1 && events[0]?.type === 'compaction' && events[0]?.status === 'completed';
};

export const loginRulesHold = () => {
  if (!scenario.startsWith('login_')) return true;
  if (scenario === 'login_ok') {
    const result = parseAgyLoginStatus({
      stdout: 'Signed in as alice@example.com (Google)',
      stderr: '',
      exitCode: 0,
    });
    return (
      result?.state === 'authenticated' &&
      result.mode === 'oauth-personal' &&
      result.account === 'alice@example.com' &&
      result.provider === 'Google'
    );
  }
  if (scenario === 'login_ok_no_match') {
    const result = parseAgyLoginStatus({ stdout: 'ready', stderr: '', exitCode: 0 });
    return result?.state === 'authenticated' && result.account === undefined && result.provider === undefined;
  }
  if (scenario === 'login_exit1') {
    const result = parseAgyLoginStatus({ stdout: '', stderr: 'not signed in', exitCode: 1 });
    return result?.state === 'unauthenticated' && result.reason === 'not signed in';
  }
  if (scenario === 'login_exit2_text') {
    const result = parseAgyLoginStatus({ stdout: 'Not logged in', stderr: '', exitCode: 2 });
    return result?.state === 'unauthenticated';
  }
  if (scenario === 'login_exit2_other') {
    return parseAgyLoginStatus({ stdout: 'unexpected failure', stderr: '', exitCode: 2 }) === null;
  }
  const result = parseAgyLoginStatus({
    stdout: 'Signed in as sk-secret-token-value',
    stderr: '',
    exitCode: 0,
  });
  return result?.state === 'authenticated' && result.account === undefined;
};

// --- modeled agy-mcp rules ----------------------------------------------------

type McpRow = { name: string; status: string; transport: string; target: string };

const normalizeStatus = (raw: string): string => {
  const key = raw.trim().toLowerCase();
  if (key === 'connected' || key === 'ready') return 'connected';
  if (key === 'failed' || key === 'error') return 'failed';
  if (key === 'needs_auth') return 'needs_auth';
  if (key === 'disabled') return 'disabled';
  if (key === 'connecting' || key === 'pending') return 'connecting';
  return 'configured';
};

const mcpTable = (stdout: string): McpRow[] => {
  const rows: McpRow[] = [];
  for (const raw of stdout.split('\n')) {
    const line = raw.trim();
    if (line === '') continue;
    if (/^NAME\s+TYPE\s+STATUS\b/i.test(line)) continue;
    const cells = line.split(/\t+|\s{2,}/).map((cell) => cell.trim());
    const [name, typeRaw, statusRaw, targetRaw] = cells;
    if (!name || !typeRaw || !statusRaw) continue;
    const kind = typeRaw.toLowerCase();
    const transport = kind === 'sse' ? 'sse' : kind === 'http' ? 'http' : 'stdio';
    const isUrl = Boolean(targetRaw && /^https?:\/\//i.test(targetRaw));
    let target = '';
    if (targetRaw !== undefined) {
      if (isUrl) {
        target =
          targetRaw.split(/[?#]/)[0]?.split('://')[0] +
          '://' +
          (targetRaw.split('://')[1]?.split('/')[0] ?? '');
      } else {
        target = targetRaw;
      }
    }
    rows.push({ name, status: normalizeStatus(statusRaw), transport, target });
  }
  return rows;
};

type EntryResult = { ok: boolean; entry: string };
const serverEntry = (transport: string, command: string, url: string, hasEnv: boolean): EntryResult => {
  if (transport !== 'stdio') {
    if (url === '') return { ok: false, entry: '' };
    return { ok: true, entry: `url:${url}` };
  }
  if (command === '') return { ok: false, entry: '' };
  return { ok: true, entry: `command:${command}${hasEnv ? '+env' : ''}` };
};

export const mcpRulesHold = () => {
  if (!scenario.startsWith('mcp_')) return true;
  if (scenario === 'mcp_header') {
    return mcpTable('NAME  TYPE  STATUS  COMMAND/URL').length === 0;
  }
  if (scenario === 'mcp_short') {
    return mcpTable('srv  stdio').length === 0;
  }
  if (scenario === 'mcp_no_target') {
    const rows = mcpTable('srv  stdio  connected');
    return rows.length === 1 && rows[0]?.target === '' && rows[0]?.transport === 'stdio';
  }
  if (scenario === 'mcp_stdio') {
    const rows = mcpTable('srv  stdio  connected  npx foo');
    return (
      rows.length === 1 &&
      rows[0]?.name === 'srv' &&
      rows[0]?.transport === 'stdio' &&
      rows[0]?.status === 'connected' &&
      rows[0]?.target === 'npx foo'
    );
  }
  if (scenario === 'mcp_http') {
    const rows = mcpTable('srv  http  pending  https://example.com/path?token=x');
    return (
      rows.length === 1 &&
      rows[0]?.transport === 'http' &&
      rows[0]?.status === 'connecting' &&
      rows[0]?.target === 'https://example.com'
    );
  }
  if (scenario === 'mcp_sse') {
    return mcpTable('srv  sse  failed  https://example.com')[0]?.transport === 'sse';
  }
  if (scenario === 'mcp_install_stdio') {
    const result = serverEntry('stdio', 'cmd', '', true);
    return result.ok && result.entry === 'command:cmd+env';
  }
  if (scenario === 'mcp_install_bare') {
    const result = serverEntry('stdio', 'cmd', '', false);
    return result.ok && result.entry === 'command:cmd';
  }
  if (scenario === 'mcp_install_http') {
    const result = serverEntry('http', '', 'https://example.com', false);
    return result.ok && result.entry === 'url:https://example.com';
  }
  if (scenario === 'mcp_install_missing_url') {
    return !serverEntry('http', '', '', false).ok;
  }
  return !serverEntry('stdio', '', '', false).ok;
};

// --- modeled agy launch composition (src/index.ts agySpecFor) ----------------

type LaunchConfig = { argv: string[]; login: string[]; probeArgs: string[]; binary: string };

const launchConfig = (
  binaryIn: string | undefined,
  extra: string[],
  processPerSession: boolean,
  appDataDirIn: string | undefined,
): LaunchConfig => {
  const binary = binaryIn ?? 'agy';
  const appDataDir = appDataDirIn?.trim() || undefined;
  const baseArgs = ['acp'];
  if (processPerSession && !extra.includes('--process-per-session')) {
    baseArgs.push('--process-per-session');
  }
  if (appDataDir && !extra.includes('--app-data-dir')) {
    baseArgs.push('--app-data-dir', appDataDir);
  }
  const login = appDataDir ? [binary, 'login', '--app-data-dir', appDataDir] : [binary, 'login'];
  const probeArgs = appDataDir ? ['login', '--status', '--app-data-dir', appDataDir] : ['login', '--status'];
  return { argv: [binary, ...baseArgs, ...extra], login, probeArgs, binary };
};

export const launchRulesHold = () => {
  if (!scenario.startsWith('launch_')) return true;
  if (scenario === 'launch_default') {
    const c = launchConfig(undefined, [], true, undefined);
    return (
      c.binary === 'agy' &&
      c.argv.join(' ') === 'agy acp --process-per-session' &&
      c.login.join(' ') === 'agy login' &&
      c.probeArgs.join(' ') === 'login --status'
    );
  }
  if (scenario === 'launch_custom_binary') {
    const c = launchConfig('/opt/agy', [], true, undefined);
    return (
      c.binary === '/opt/agy' &&
      c.argv.join(' ') === '/opt/agy acp --process-per-session' &&
      c.login.join(' ') === '/opt/agy login'
    );
  }
  if (scenario === 'launch_no_pps') {
    return launchConfig(undefined, [], false, undefined).argv.join(' ') === 'agy acp';
  }
  if (scenario === 'launch_extra_pps') {
    const c = launchConfig(undefined, ['--process-per-session'], true, undefined);
    return c.argv.join(' ') === 'agy acp --process-per-session';
  }
  if (scenario === 'launch_extra_tail') {
    const c = launchConfig(undefined, ['--x'], true, undefined);
    return c.argv.join(' ') === 'agy acp --process-per-session --x';
  }
  if (scenario === 'launch_appdata') {
    const c = launchConfig(undefined, [], true, '  /profile  ');
    return (
      c.argv.join(' ') === 'agy acp --process-per-session --app-data-dir /profile' &&
      c.login.join(' ') === 'agy login --app-data-dir /profile' &&
      c.probeArgs.join(' ') === 'login --status --app-data-dir /profile'
    );
  }
  const c = launchConfig(undefined, ['--app-data-dir', '/x'], true, '/p');
  return (
    c.argv.join(' ') === 'agy acp --process-per-session --app-data-dir /x' &&
    c.login.join(' ') === 'agy login --app-data-dir /p' &&
    c.probeArgs.join(' ') === 'login --status --app-data-dir /p'
  );
};
