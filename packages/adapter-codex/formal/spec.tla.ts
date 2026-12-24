/**
 * MODELED — mirrors the Codex one-shot exec wrapper rules in
 * `packages/adapter-codex/src/codex.ts`: `parseCodexLoginStatus` (including the
 * "logged in" / "not logged in" precedence and exit-0 rule), command/result
 * helpers, and the `codexSpec.rules` stream classification (session.started,
 * text.delta, tool.call, tool.result status/result merging, turn.failed error,
 * turn.completed, raw fallback). The module imports `@dirijen/exec`, whose
 * transitive Node/platform built-ins TLA-ts cannot load, so the rules are
 * mirrored here. The long-lived app-server path is covered by the other Codex
 * models.
 *
 * State: `scenario` selects one representative input branch.
 * Bounds: 21 representative fixtures covering login statuses, command string
 * forms, result status precedence, tool rule fields, error fallback and unknown
 * lines.
 * No constraints or symmetry reductions.
 * Properties: login precedence/exit-code/API-key/email mapping; command strings
 * join string arrays and omit empty ones; declined status wins over exit codes,
 * failed status/nonzero exits map failed, zero/undefined maps ok; tool rules
 * emit shell/execute with command input/title; turn.failed maps provider error
 * with fallback; turn.completed maps end_turn; unknown lines fall back to raw.
 * Exclusions: process spawn/NDJSON transport, config/capability wiring,
 * `codex-mcp.ts` discovery, app-server protocol, exact sanitizeAuthLabel
 * truncation beyond safe labels.
 *
 * @covers packages/adapter-codex/src/codex.ts
 */
type Scenario =
  | 'login_exit0_wins'
  | 'login_api_key'
  | 'login_exit1_unauth'
  | 'login_not_logged_in'
  | 'login_logged_in'
  | 'login_unknown'
  | 'session_started'
  | 'text_delta'
  | 'tool_call_string'
  | 'tool_call_array'
  | 'tool_call_empty_array'
  | 'tool_result_ok'
  | 'tool_result_failed_exit'
  | 'tool_result_camel'
  | 'tool_result_declined_wins'
  | 'turn_failed_message'
  | 'turn_failed_fallback'
  | 'turn_completed'
  | 'unknown_raw'
  | 'missing_fields'
  | 'api_key_negation';

let scenario: Scenario = 'login_exit0_wins';

export const chooseScenario = (next: Scenario) => {
  scenario = next;
};

const str = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined;

const num = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;

const get = (root: unknown, ...path: Array<string | number>): unknown => {
  let cursor: unknown = root;
  for (const key of path) {
    if (cursor === null || cursor === undefined) return undefined;
    if (typeof key === 'number') {
      if (!Array.isArray(cursor)) return undefined;
      cursor = cursor[key];
    } else {
      if (typeof cursor !== 'object' || Array.isArray(cursor)) return undefined;
      cursor = (cursor as Record<string, unknown>)[key];
    }
  }
  return cursor;
};

function parseLogin(result: { stdout: string; stderr: string; exitCode: number }) {
  const combined = `${result.stdout}\n${result.stderr}`.trim();
  if (result.exitCode === 0 || (/logged in/i.test(combined) && !/not logged in/i.test(combined))) {
    const isApiKey = /api[\s_-]*key/i.test(combined);
    const emailMatch = /([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/.exec(combined);
    const rawAccount = emailMatch?.[1];
    const account =
      rawAccount && rawAccount.length < 40 && !/[\s@]/.test(rawAccount.replace('@', ''))
        ? rawAccount
        : undefined;
    return {
      state: 'authenticated',
      mode: isApiKey ? 'api-key' : 'oauth-personal',
      account,
      provider: isApiKey ? 'api-key' : 'chatgpt',
    };
  }
  if (result.exitCode === 1 || /not logged in/i.test(combined)) {
    return {
      state: 'unauthenticated',
      reason: combined.length > 160 ? `${combined.slice(0, 157)}...` : combined || 'Not logged in to Codex',
    };
  }
  return null;
}

const commandStringOf = (line: Record<string, unknown>): string | undefined => {
  const raw = get(line, 'item', 'command');
  if (typeof raw === 'string') return raw;
  if (Array.isArray(raw)) {
    const parts: string[] = [];
    for (const value of raw) if (typeof value === 'string') parts.push(value);
    return parts.length > 0 ? parts.join(' ') : undefined;
  }
  return undefined;
};

const commandResultStatus = (line: Record<string, unknown>): 'ok' | 'failed' | 'declined' => {
  const status = str(get(line, 'item', 'status'));
  if (status === 'declined' || status === 'cancelled') return 'declined';
  const exitCode = num(get(line, 'item', 'exit_code')) ?? num(get(line, 'item', 'exitCode'));
  if (status === 'failed' || (exitCode !== undefined && exitCode !== 0)) return 'failed';
  return 'ok';
};

const commandResultOf = (
  line: Record<string, unknown>,
): { exitCode?: number; output?: string } | undefined => {
  const exitCode = num(get(line, 'item', 'exit_code')) ?? num(get(line, 'item', 'exitCode'));
  const output = str(get(line, 'item', 'aggregated_output')) ?? str(get(line, 'item', 'aggregatedOutput'));
  if (exitCode === undefined && output === undefined) return undefined;
  return {
    ...(exitCode !== undefined ? { exitCode } : {}),
    ...(output !== undefined ? { output } : {}),
  };
};

const itemType = (line: Record<string, unknown>): unknown => get(line, 'item', 'type');

function classify(line: Record<string, unknown>): { event: string; fields: Record<string, unknown> } {
  if (line['type'] === 'thread.started') {
    const sessionId = str(line['thread_id']);
    return { event: 'session.started', fields: sessionId === undefined ? {} : { sessionId } };
  }
  if (line['type'] === 'item.completed' && itemType(line) === 'agent_message') {
    const text = str(get(line, 'item', 'text'));
    return { event: 'text.delta', fields: text === undefined ? {} : { text } };
  }
  if (line['type'] === 'item.started' && itemType(line) === 'command_execution') {
    const id = str(get(line, 'item', 'id'));
    const command = commandStringOf(line);
    return {
      event: 'tool.call',
      fields: {
        ...(id === undefined ? {} : { id }),
        name: 'shell',
        kind: 'execute',
        ...(command === undefined ? {} : { input: { command }, title: command }),
      },
    };
  }
  if (line['type'] === 'item.completed' && itemType(line) === 'command_execution') {
    const id = str(get(line, 'item', 'id'));
    const command = commandStringOf(line);
    const result = commandResultOf(line);
    return {
      event: 'tool.result',
      fields: {
        ...(id === undefined ? {} : { id }),
        name: 'shell',
        kind: 'execute',
        status: commandResultStatus(line),
        ...(result === undefined ? {} : { result }),
        ...(command === undefined ? {} : { input: { command }, title: command }),
      },
    };
  }
  if (line['type'] === 'turn.failed') {
    const message = str(get(line, 'error', 'message')) ?? 'codex reported a failed turn';
    return { event: 'error', fields: { message } };
  }
  if (line['type'] === 'turn.completed') {
    return { event: 'turn.completed', fields: { stopReason: 'end_turn' } };
  }
  return { event: 'raw', fields: {} };
}

export const codexSpecRulesHold = () => {
  if (scenario === 'login_exit0_wins') {
    const r = parseLogin({ stdout: 'not logged in', stderr: '', exitCode: 0 });
    return r !== null && r.state === 'authenticated' && r.mode === 'oauth-personal';
  }
  if (scenario === 'login_api_key') {
    const r = parseLogin({ stdout: 'logged in with API key user@example.com', stderr: '', exitCode: 2 });
    return (
      r !== null &&
      r.state === 'authenticated' &&
      r.mode === 'api-key' &&
      r.provider === 'api-key' &&
      r.account === 'user@example.com'
    );
  }
  if (scenario === 'login_exit1_unauth') {
    const r = parseLogin({ stdout: '', stderr: 'whoami', exitCode: 1 });
    return r !== null && r.state === 'unauthenticated' && r.reason === 'whoami';
  }
  if (scenario === 'login_not_logged_in') {
    const r = parseLogin({ stdout: 'Not logged in', stderr: '', exitCode: 2 });
    return r !== null && r.state === 'unauthenticated';
  }
  if (scenario === 'login_logged_in') {
    const r = parseLogin({ stdout: 'You are logged in', stderr: '', exitCode: 2 });
    return r !== null && r.state === 'authenticated';
  }
  if (scenario === 'login_unknown') {
    return parseLogin({ stdout: 'something else', stderr: '', exitCode: 2 }) === null;
  }
  if (scenario === 'session_started') {
    const r = classify({ type: 'thread.started', thread_id: 't1' });
    return r.event === 'session.started' && r.fields['sessionId'] === 't1';
  }
  if (scenario === 'text_delta') {
    const r = classify({ type: 'item.completed', item: { type: 'agent_message', text: 'hi' } });
    return r.event === 'text.delta' && r.fields['text'] === 'hi';
  }
  if (scenario === 'tool_call_string') {
    const r = classify({
      type: 'item.started',
      item: { type: 'command_execution', id: 'c1', command: 'ls -la' },
    });
    const input = r.fields['input'] as Record<string, unknown> | undefined;
    return (
      r.event === 'tool.call' &&
      r.fields['id'] === 'c1' &&
      r.fields['name'] === 'shell' &&
      r.fields['kind'] === 'execute' &&
      r.fields['title'] === 'ls -la' &&
      input?.['command'] === 'ls -la'
    );
  }
  if (scenario === 'tool_call_array') {
    const r = classify({
      type: 'item.started',
      item: { type: 'command_execution', id: 'c2', command: ['bash', '-lc', 'echo hi'] },
    });
    const input = r.fields['input'] as Record<string, unknown> | undefined;
    return (
      r.event === 'tool.call' &&
      r.fields['title'] === 'bash -lc echo hi' &&
      input?.['command'] === 'bash -lc echo hi'
    );
  }
  if (scenario === 'tool_call_empty_array') {
    const r = classify({
      type: 'item.started',
      item: { type: 'command_execution', id: 'c3', command: [] },
    });
    return r.event === 'tool.call' && r.fields['input'] === undefined && r.fields['title'] === undefined;
  }
  if (scenario === 'tool_result_ok') {
    const r = classify({
      type: 'item.completed',
      item: { type: 'command_execution', id: 'c1', command: 'true', exit_code: 0, aggregated_output: 'ok' },
    });
    const result = r.fields['result'] as Record<string, unknown> | undefined;
    return (
      r.event === 'tool.result' &&
      r.fields['status'] === 'ok' &&
      result?.['exitCode'] === 0 &&
      result?.['output'] === 'ok'
    );
  }
  if (scenario === 'tool_result_failed_exit') {
    const r = classify({
      type: 'item.completed',
      item: { type: 'command_execution', id: 'c1', command: 'false', exit_code: 2 },
    });
    const result = r.fields['result'] as Record<string, unknown> | undefined;
    return (
      r.event === 'tool.result' &&
      r.fields['status'] === 'failed' &&
      result?.['exitCode'] === 2 &&
      result?.['output'] === undefined
    );
  }
  if (scenario === 'tool_result_camel') {
    const r = classify({
      type: 'item.completed',
      item: { type: 'command_execution', id: 'c1', command: 'x', exitCode: 0, aggregatedOutput: 'camel' },
    });
    const result = r.fields['result'] as Record<string, unknown> | undefined;
    return (
      r.event === 'tool.result' &&
      r.fields['status'] === 'ok' &&
      result?.['exitCode'] === 0 &&
      result?.['output'] === 'camel'
    );
  }
  if (scenario === 'tool_result_declined_wins') {
    const r = classify({
      type: 'item.completed',
      item: { type: 'command_execution', id: 'c1', command: 'x', status: 'cancelled', exit_code: 9 },
    });
    return r.event === 'tool.result' && r.fields['status'] === 'declined';
  }
  if (scenario === 'turn_failed_message') {
    const r = classify({ type: 'turn.failed', error: { message: 'boom' } });
    return r.event === 'error' && r.fields['message'] === 'boom';
  }
  if (scenario === 'turn_failed_fallback') {
    const r = classify({ type: 'turn.failed', error: {} });
    return r.event === 'error' && r.fields['message'] === 'codex reported a failed turn';
  }
  if (scenario === 'turn_completed') {
    const r = classify({ type: 'turn.completed' });
    return r.event === 'turn.completed' && r.fields['stopReason'] === 'end_turn';
  }
  if (scenario === 'unknown_raw') {
    const r = classify({ type: 'mystery', item: {} });
    return r.event === 'raw';
  }
  if (scenario === 'missing_fields') {
    const r = classify({
      type: 'item.completed',
      item: { type: 'command_execution' },
    });
    return (
      r.event === 'tool.result' &&
      r.fields['id'] === undefined &&
      r.fields['input'] === undefined &&
      r.fields['result'] === undefined &&
      r.fields['status'] === 'ok'
    );
  }
  if (scenario === 'api_key_negation') {
    const r = parseLogin({ stdout: 'not logged in with API key', stderr: '', exitCode: 0 });
    return r !== null && r.state === 'authenticated' && r.mode === 'api-key';
  }
  return true;
};
