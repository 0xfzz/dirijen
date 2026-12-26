#!/usr/bin/env node
/**
 * `demo-agent` — a stand-in harness so this sample runs with **no CLI installed**.
 *
 * It speaks the same NDJSON + stdio-attention convention the exec transport
 * compiles against, so nothing here is special-cased: the core spawns it, maps
 * its lines, routes its attention requests, and projects its events into a
 * transcript exactly as it would for `claude` or `opencode`.
 *
 * What it demonstrates, in one turn:
 *
 *   session.started → thinking.delta → text.delta*  → plan
 *                   → tool.call/tool.result          (one block, status moves)
 *                   → permission.request             (blocking; waits for you)
 *                   → text.delta*                    (reflects your answer)
 *                   → usage → turn.completed
 *
 * Flags (all set by the spec in `demo-spec.ts`, not by hand):
 *   --prompt <text>   the prompt, in argv, so stdin is purely the answer channel
 *   --resume <id>     continue a previous session
 *   --model <id>      echoed in `session.started`, so the model picker is visible
 *   --ask             ask a turn-ending *question* instead of finishing
 *   --no-perm         skip the blocking permission ask
 *   --fail            fail the turn (to show the error path)
 *   --fast            no inter-chunk delay
 *   --stay            stay alive for another turn instead of exiting
 *   --hang            start, then never finish (to exercise interrupt / timeout)
 *   --crash           die mid-turn with no result and no error event
 *   --garbage         interleave non-JSON and unknown-shape lines with real ones
 *   --huge            emit one very large delta (backpressure / frame size)
 *   --unicode         emit multi-byte text split awkwardly across chunks
 *   --context-window  report a context window (and its occupancy) with the result
 *   --background-task start a shell task (`sh-test-1`) and never finish it
 */
import { createInterface } from 'node:readline';

const argv = process.argv.slice(2);
const has = (flag) => argv.includes(flag);
const val = (flag) => {
  const i = argv.indexOf(flag);
  return i >= 0 ? argv[i + 1] : undefined;
};

const FAST = has('--fast');
const out = (obj) => process.stdout.write(`${JSON.stringify(obj)}\n`);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, FAST ? 0 : ms));

const sessionId = val('--resume') ?? `demo-${Math.random().toString(36).slice(2, 10)}`;
const wantsPermission = !has('--no-perm');
const wantsQuestion = has('--ask');
const wantsFailure = has('--fail');
const stay = has('--stay');
const hang = has('--hang');
const backgroundTask = has('--background-task');
const crash = has('--crash');
const garbage = has('--garbage');
const huge = has('--huge');
const unicode = has('--unicode');
const contextWindow = Number(val('--context-window')) || undefined;
// A harness that reports its window, so the composer's meter can be exercised.
const contextUsage = contextWindow
  ? { context_tokens: Math.floor(contextWindow * 0.22), context_window: contextWindow }
  : {};

let pending = null;
let busy = false;
let asks = 0;

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  if (!line.trim()) return;
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    message = { type: 'prompt', text: line };
  }
  // The answer to an ask arrives on stdin — that is what `keepStdinOpen` is for.
  if (message.type === 'permission_response') {
    const resolve = pending;
    pending = null;
    resolve?.(message.outcome ?? { type: 'cancelled' });
    return;
  }
  if (!busy) void turn(message.text ?? line);
});

/** Publish a request and wait for the answer (the blocking case). */
function ask(payload) {
  asks += 1;
  out({ type: 'permission_request', id: payload.id ?? `ask-${asks}`, ...payload });
  return new Promise((resolve) => {
    pending = resolve;
  });
}

/** Word by word, so the UI's streaming is visible rather than instantaneous. */
async function stream(text) {
  for (const chunk of text.match(/\S+\s*/g) ?? []) {
    out({ type: 'delta', text: chunk });
    await sleep(16);
  }
}

const refused = (outcome) =>
  outcome.type === 'rejected' ||
  outcome.type === 'cancelled' ||
  outcome.type === 'timed_out' ||
  (outcome.type === 'selected' && /^(reject|no)/.test(String(outcome.optionId)));

const describe = (outcome) =>
  outcome.type === 'selected' ? `(you chose: ${outcome.optionId})` : `(you: ${outcome.type})`;

const visiblePrompt = (text) =>
  String(text ?? '')
    .replace(/<dirijen_skills\b[^>]*>[\s\S]*?<\/dirijen_skills>/g, '')
    .replace(/<dirijen_skill\b[^>]*>[\s\S]*?<\/dirijen_skill>/g, '')
    .trim();

async function turn(text) {
  busy = true;

  out({
    type: 'system',
    subtype: 'init',
    session_id: sessionId,
    cwd: process.cwd(),
    model: val('--model') ?? 'demo-1',
  });

  if (backgroundTask) {
    // A backgrounded shell: started, never finished. The turn still completes
    // around it, leaving a `running` task block the UI must surface honestly.
    out({ type: 'task_start', task_id: 'sh-test-1', kind: 'shell', title: 'sleep 30 && echo done' });
  }

  if (hang) {
    // Alive, silent, and never finishing: only an interrupt or a timeout ends it.
    await new Promise(() => {});
  }

  if (crash) {
    out({ type: 'delta', text: 'about to die ' });
    process.exit(9);
  }

  if (garbage) {
    process.stdout.write('this is not json at all\n');
    process.stdout.write('{"type":"delta"\n');
    out({ type: 'totally_unknown_event', payload: { a: 1 } });
    out({ type: 'delta' });
    out(null);
    process.stdout.write('\n\n');
  }

  if (huge) out({ type: 'delta', text: 'x'.repeat(512 * 1024) });

  if (unicode) {
    for (const chunk of ['日本', '語 ', '🙂', '👨‍👩‍👧 ', 'ñ ', '\u202e', ' end ']) {
      out({ type: 'delta', text: chunk });
    }
  }

  await stream(
    `Looking at "${visiblePrompt(text) || 'your request'}" — let me check the working tree first. `,
  );
  out({
    type: 'thinking',
    text: 'The prompt is short, so I should gather context before answering.',
  });

  out({
    type: 'plan',
    title: 'Plan',
    steps: [
      { title: 'Inspect the working tree', status: 'in_progress' },
      { title: 'Run the checks', status: 'pending' },
      { title: 'Report back', status: 'pending' },
    ],
  });

  // One tool call, reported as a call and then a result — the transcript folds
  // these into ONE block whose status moves pending -> ok.
  out({ type: 'tool_use', id: 't1', name: 'Glob', input: { pattern: '**/*.ts' } });
  await sleep(40);
  out({ type: 'tool_result', id: 't1', status: 'ok', result: { files: 42 }, title: 'Glob' });

  if (wantsQuestion) {
    // Turn-ending: the agent asks and FINISHES the turn. The answer is the NEXT
    // turn, not a reply inside this one — so no `pending` resolver is awaited.
    out({
      type: 'permission_request',
      id: `q-${++asks}`,
      kind: 'question',
      behaviour: 'turn-ending',
      title: 'Which database?',
      detail: 'Which database should the project use?',
      canDefer: true,
      questions: [
        {
          id: 'q1',
          prompt: 'Which database should the project use?',
          multi: false,
          options: [
            { id: 'sqlite', label: 'SQLite', detail: 'zero-config, file-based' },
            { id: 'postgres', label: 'Postgres', detail: 'needs a server' },
          ],
        },
      ],
    });
    if (has('--ask-delay')) await sleep(150);
    out({ type: 'result', subtype: 'success', stop_reason: 'end_turn', session_id: sessionId });
    busy = false;
    if (!stay) process.exit(0);
    return;
  }

  if (wantsPermission) {
    // Blocking: the turn waits here. Answer it in the UI and this resumes.
    const outcome = await ask({
      kind: 'permission',
      title: 'Run a command?',
      detail: 'Bash: rm -rf ./scratch',
      tool: 'Bash',
      command: 'rm -rf ./scratch',
      path: './scratch',
      canDefer: false,
      options: [
        { id: 'allow', label: 'Allow once', kind: 'allow_once' },
        { id: 'always', label: 'Always allow Bash', kind: 'allow_always' },
        { id: 'reject', label: 'Reject', kind: 'reject_once', severity: 'dangerous' },
      ],
    });

    await stream(`\n\n${describe(outcome)} `);

    if (refused(outcome)) {
      await stream('Understood — leaving the files alone. ');
      out({
        type: 'result',
        subtype: 'success',
        stop_reason: 'refusal',
        session_id: sessionId,
        usage: { input_tokens: 21, output_tokens: 9, ...contextUsage },
      });
      busy = false;
      if (!stay) process.exit(0);
      return;
    }
  }

  if (wantsFailure) {
    out({ type: 'error', message: 'the demo agent was told to fail', fatal: true });
    out({
      type: 'result',
      subtype: 'error_during_execution',
      stop_reason: 'error',
      session_id: sessionId,
    });
    busy = false;
    process.exit(3);
  }

  await stream('The tree has 42 TypeScript files and the checks are green. ');
  await stream('Nothing to fix — tell me what to change next. ');

  out({
    type: 'result',
    subtype: 'success',
    stop_reason: 'end_turn',
    session_id: sessionId,
    usage: { input_tokens: 128, output_tokens: 64, ...contextUsage },
  });

  busy = false;
  if (!stay) process.exit(0);
}

const argvPrompt = val('--prompt');
if (argvPrompt !== undefined) {
  void turn(argvPrompt);
}
