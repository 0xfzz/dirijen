/**
 * OpenCode — a TypeScript adapter spec.
 *
 * VERIFIED 2026-11-28 against `opencode 1.18.35`, `opencode run --format json`,
 * model `opencode/deepseek-v4.1-flash-free`. Fixtures: test/fixtures/opencode-*.ndjson.
 *
 * Ground truth changed three things from the first draft:
 *
 *   1. There is NO init/session-begins line. The session id is `sessionID` on
 *      EVERY line, so "announce the session when that field exists" matches every
 *      line and — first-match-wins — swallows all text and tools. The session is
 *      announced on `step_start` instead.
 *   2. Text lives at `part.text`, not `text`.
 *   3. A tool is reported ONCE, already finished: `type:"tool_use"` with
 *      `part.state.status = "completed"` and the output inline. There is no
 *      separate result line, so the event carries `name` alongside the result.
 *
 * Turn end is `step_finish` with `part.reason`: `"stop"` ends the turn,
 * `"tool-calls"` means another step follows.
 */
import { type ExecAdapterSpec, get, type Line, num, str } from '@dirijen/core/adapter';
import { readOpencodeHistory } from './opencode-history.ts';
import { listOpencodeSessions } from './opencode-sessions.ts';

const part = (line: Line): unknown => get(line, 'part');
const status = (line: Line): unknown => get(part(line), 'state', 'status');

/** Every field of a finished tool call: name + input + output arrive together. */
const toolFields = {
  id: (l: Line) => str(get(part(l), 'callID')),
  name: (l: Line) => str(get(part(l), 'tool')),
  input: (l: Line) => get(part(l), 'state', 'input'),
  result: (l: Line) => get(part(l), 'state', 'output'),
  title: (l: Line) => str(get(part(l), 'title')),
};

/**
 * `opencode models` prints one "<provider>/<model>" id per line, no names. Ids may
 * contain spaces ("omniroute/aihorde/AAM XL"), so the whole trimmed line is the id:
 * a stricter pattern silently dropped 113 of 2075 real models. Shared by both specs.
 */
export const opencodeModels = {
  args: ['models'],
  parse: (stdout: string) =>
    stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => /^[^\s/][^/]*\/\S/.test(line))
      .map((id) => ({ id })),
};

export const opencodeSpec: ExecAdapterSpec = {
  id: 'opencode',
  name: 'OpenCode',
  homepage: 'https://opencode.ai',
  tier: 'T1',

  probe: {
    binary: 'opencode',
    version: { args: ['--version'], regex: /(\d+\.\d+\.\d+)/ },
  },

  // mcp is NOT claimed: OpenCode reads MCP servers from opencode.json only, and
  // `opencode run` has no flag that would let us deliver one.
  capabilities: { streaming: true, resume: true },

  launch: {
    argv: ['opencode', 'run', '--format', 'json'],
    // `opencode run [message..]` takes the prompt as a positional argument.
    prompt: {},
    resume: { flag: '--session' },
    model: { flag: '--model' },
    // `opencode run -f file` inlines the file; repeat one flag per attachment.
    attach: { flag: '-f', repeat: true },
    // `--fork` requires `--continue`/`--session`, so like claude the id goes
    // through `resume` and the switch is emitted bare.
    fork: { flag: '--fork', bare: true },
  },

  rules: [
    // 1. The session id rides on every line; announce it on the turn's first step.
    {
      event: 'session.started',
      when: (l) => l.type === 'step_start',
      set: { sessionId: (l) => str(l.sessionID) },
    },

    // 2. Assistant text. NOT a delta — each `text` line is a complete block.
    { event: 'text.delta', when: (l) => l.type === 'text', set: { text: (l) => str(get(part(l), 'text')) } },

    // 3. A finished tool call. The first rule classifies success; the second is the
    //    catch-all for any other status.
    {
      event: 'tool.result',
      when: (l) => l.type === 'tool_use' && status(l) === 'completed',
      set: { ...toolFields, status: () => 'ok' },
    },
    {
      event: 'tool.result',
      when: (l) => l.type === 'tool_use',
      set: { ...toolFields, status: () => 'failed' },
    },

    // 4. A step that ends in "stop" ends the turn; "tool-calls" continues it.
    //    ORDER MATTERS: this narrow rule must precede the broad `usage` rule, or
    //    `usage` swallows the turn end. The final `step_finish` carries BOTH the
    //    turn end and that step's tokens, so the totals ride on
    //    `turn.completed.usage` rather than being dropped.
    {
      event: 'turn.completed',
      when: (l) => l.type === 'step_finish' && get(part(l), 'reason') === 'stop',
      set: {
        stopReason: () => 'end_turn',
        'usage.inputTokens': (l) => num(get(part(l), 'tokens', 'input')),
        'usage.outputTokens': (l) => num(get(part(l), 'tokens', 'output')),
      },
    },

    // 5. Token accounting, per step.
    //
    // opencode reports no window SIZE — only what a step moved. Context is what
    // the model was HANDED, so it is input + cache read, deliberately not
    // `tokens.total`, which adds the model's own output. There is no denominator
    // to pair it with, so the meter shows the count alone rather than inventing
    // one.
    {
      event: 'usage',
      when: (l) => l.type === 'step_finish',
      set: {
        inputTokens: (l) => num(get(part(l), 'tokens', 'input')),
        outputTokens: (l) => num(get(part(l), 'tokens', 'output')),
        cachedInputTokens: (l) => num(get(part(l), 'tokens', 'cache', 'read')),
        contextTokens: (l) => {
          const input = num(get(part(l), 'tokens', 'input'));
          const read = num(get(part(l), 'tokens', 'cache', 'read'));
          if (input === undefined && read === undefined) return undefined;
          return (input ?? 0) + (read ?? 0);
        },
      },
    },

    // 6. Errors.
    {
      event: 'error',
      when: (l) => l.type === 'error',
      set: { message: (l) => str(get(l, 'error', 'data', 'message')) },
    },
  ],

  // `opencode run` has no approval channel and no way to fail closed on a prompt:
  // `--auto` is the only switch, and it is all-or-nothing. So we never ask.
  attention: { structured: false, onNoAnswer: 'deny' },

  // `opencode models` prints one "<provider>/<model>" id per line, no names. Ids
  // may contain spaces ("omniroute/aihorde/AAM XL"), so the whole trimmed line is
  // the id — a stricter pattern silently dropped 113 of 2075 real models.
  models: { list: opencodeModels },

  login: { argv: ['opencode', 'auth', 'login'] },

  auth: {
    allowed: ['api-key', 'oauth-personal', 'cloud'],
    orchestratorConsumerOAuth: 'allowed',
    requiresUnmodifiedBinary: true,
  },

  // Its own sessions, from the SQLite store via `opencode db` — NOT from
  // `opencode session list`, which prints nothing on this build. See
  // opencode-sessions.ts.
  nativeSessions: listOpencodeSessions,
  nativeHistory: readOpencodeHistory,

  resumeArgv: (nativeId) => ['opencode', '--session', nativeId],
};
