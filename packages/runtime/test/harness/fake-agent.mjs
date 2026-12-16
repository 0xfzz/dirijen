#!/usr/bin/env node
/**
 * A stand-in harness for tests, the demo, and conformance.
 *
 * It speaks the NDJSON + stdio-attention convention our T1 manifest compiles
 * against, so the whole core — registry, exec transport, FSM, attention router,
 * transcript — runs end to end with **no external CLI** and no network.
 */
import { createInterface } from 'node:readline';

const args = process.argv.slice(2);
const has = (flag) => args.includes(flag);
const val = (flag) => {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : undefined;
};

const out = (obj) => process.stdout.write(`${JSON.stringify(obj)}\n`);
/** Exit cleanly; the parent guards against the resulting EPIPE. */
const done = () => process.exit(0);

const resumeId = val('--resume');
const sessionId = resumeId ?? `fake-${Math.random().toString(36).slice(2, 10)}`;
const wantPermission = has('--perm');
// Like a harness whose question tool ASKS and then ENDS the turn (behaviour: turn-ending).
const wantQuestion = has('--ask-question');
const wantFail = has('--fail');
const wantCommands = has('--commands');
const argvPrompt = val('--prompt');

let busy = false;
let pendingAnswer = null;
let turnCount = 0;

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });

rl.on('line', (line) => {
  if (!line.trim()) return;
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    message = { type: 'prompt', text: line };
  }
  if (message.type === 'permission_response') {
    const resolve = pendingAnswer;
    pendingAnswer = null;
    resolve?.(message.outcome ?? { type: 'cancelled' });
    return;
  }
  if (!busy) void runTurn(message.text ?? line);
});

async function askPermission() {
  turnCount += 1;
  const id = `perm-${turnCount}`;
  out({
    type: 'permission_request',
    id,
    kind: 'permission',
    title: 'Run a command?',
    detail: 'rm -rf /tmp/scratch',
    tool: 'Bash',
    command: 'rm -rf /tmp/scratch',
    canDefer: false,
    options: [
      { id: 'yes', label: 'Allow once', kind: 'allow_once' },
      { id: 'no', label: 'Reject', kind: 'reject_once' },
    ],
  });
  return await new Promise((resolve) => {
    pendingAnswer = resolve;
  });
}

async function askQuestion() {
  turnCount += 1;
  out({
    type: 'permission_request',
    id: `q-${turnCount}`,
    kind: 'question',
    behaviour: 'turn-ending',
    title: 'Which database?',
    detail: 'Which database would you like to use?\n  - SQLite\n  - Postgres',
    canDefer: true,
    questions: [
      {
        id: 'q1',
        prompt: 'Which database would you like to use?',
        options: [
          { id: '1:SQLite', label: 'SQLite' },
          { id: '1:Postgres', label: 'Postgres' },
        ],
        multi: false,
      },
    ],
  });
  // Deliberately NO await: a turn-ending ask finishes the turn immediately.
}

async function runTurn(text) {
  if (busy) return;
  busy = true;

  // Like a harness that advertises its slash commands on the SAME line as the session id.
  const init = {
    type: 'system',
    subtype: 'init',
    session_id: sessionId,
    cwd: process.cwd(),
    model: 'fake-1',
  };
  if (wantCommands) init.slash_commands = ['deploy', 'review'];
  out(init);
  out({ type: 'delta', text: `echo: ${text}` });

  if (wantQuestion) {
    await askQuestion();
    out({ type: 'result', subtype: 'success', stop_reason: 'end_turn', session_id: sessionId });
    busy = false;
    if (!has('--stay')) return done();
    return;
  }

  if (wantPermission) {
    const outcome = await askPermission();
    const suffix = outcome.optionId ? `${outcome.type}:${outcome.optionId}` : outcome.type;
    out({ type: 'delta', text: ` [${suffix}]` });
    const refused =
      outcome.type === 'rejected' ||
      outcome.type === 'cancelled' ||
      outcome.type === 'timed_out' ||
      (outcome.type === 'selected' && outcome.optionId === 'no');
    if (refused) {
      busy = false;
      out({ type: 'result', subtype: 'success', stop_reason: 'refusal', session_id: sessionId });
      if (!has('--stay')) return done();
      return;
    }
  }

  out({ type: 'tool_use', id: 'tool-1', name: 'Read', input: { path: 'README.md' } });
  out({ type: 'tool_result', id: 'tool-1', status: 'ok', result: { bytes: 42 } });

  if (wantFail) {
    busy = false;
    out({ type: 'result', subtype: 'error_during_execution', stop_reason: 'error', session_id: sessionId });
    process.exit(3);
  }

  out({
    type: 'result',
    subtype: 'success',
    session_id: sessionId,
    stop_reason: 'end_turn',
    response: `echo: ${text}`,
    usage: { input_tokens: 10, output_tokens: 5 },
  });

  busy = false;
  if (!has('--stay')) return done();
}

if (argvPrompt !== undefined) {
  void runTurn(argvPrompt);
} else if (process.stdin.isTTY) {
  // No prompt and no stdin — nothing to do.
  process.exit(0);
}
