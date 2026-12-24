/**
 * The `claude -p` interactive channel, over its stream-json control protocol.
 *
 * `claude -p` removes its ask tools from a headless session, so a model that tries
 * to ask (`AskUserQuestion`, or `ToolSearch`-ing for `ask_user`) is refused. One
 * flag hands them back — `--permission-prompt-tool stdio` — and each ask arrives as
 * a `can_use_tool` control frame that MUST be answered on stdin or the tool dies.
 *
 * The fixture is a real capture (claude 2.1.332):
 *   claude -p --output-format stream-json --verbose \
 *     --input-format stream-json --permission-prompt-tool stdio --model sonnet
 * with the prompt sent as a `user` frame and the sheet answered by this reply path.
 */

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { buildLaunch, compileRules } from '@dirijen/exec';
import type { AttentionBinding, AttentionRequestDraft, RunOptions } from '@dirijen/protocol/adapter';
import { claudeSpec } from '../src/claude.ts';
import { claudeControl, claudePromptFrame, claudeReply } from '../src/claude-control.ts';

const FIXTURE = new URL('./fixtures/claude-control-question.ndjson', import.meta.url).pathname;

const askFrame = (tool: string, input: unknown) => ({
  type: 'control_request',
  request_id: 'req_1',
  request: { subtype: 'can_use_tool', tool_name: tool, input },
});

const colourQuestion = {
  questions: [
    {
      question: 'Which colour should I use?',
      header: 'Colour',
      multiSelect: false,
      options: [
        { label: 'Red', description: 'Use red.' },
        { label: 'Blue', description: 'Use blue.' },
      ],
    },
  ],
};

interface ClaudeControlReply {
  type: string;
  response: {
    request_id: string;
    response: {
      behavior: string;
      message?: string;
      updatedInput?: {
        answers?: Record<string, string | string[]>;
        questions?: unknown;
      };
    };
  };
}

/** Narrow a control reply for the assertions below without `any`. */
const asControlReply = (reply: unknown): ClaudeControlReply => reply as ClaudeControlReply;

/** The `updatedInput` our reply carries, for the assertions below. */
const updatedInput = (reply: unknown) => asControlReply(reply).response.response.updatedInput;

// --- the question ------------------------------------------------------------

test('a can_use_tool question becomes a blocking question draft', () => {
  const draft = claudeControl.ask(askFrame('AskUserQuestion', colourQuestion));
  assert.ok(draft, 'the frame is recognised as an ask');
  assert.equal(draft.kind, 'question');
  // Unlike `agy` (whose question ENDS the turn), claude blocks and the answer
  // resumes the same turn — measured, not assumed.
  assert.equal(draft.behaviour, 'blocking');
  assert.equal(draft.meta?.tool, 'AskUserQuestion');
  assert.equal(draft.questions?.length, 1);
  assert.equal(draft.questions?.[0]?.prompt, 'Which colour should I use?');
  assert.equal(draft.questions?.[0]?.header, 'Colour');
  assert.equal(draft.questions?.[0]?.multi, false);
  assert.deepEqual(
    draft.questions?.[0]?.options?.map((option) => option.label),
    ['Red', 'Blue'],
  );
  assert.deepEqual(
    draft.questions?.[0]?.options?.map((option) => option.detail),
    ['Use red.', 'Use blue.'],
  );
});

test('a free-text question has no options and still becomes a draft', () => {
  const draft = claudeControl.ask(
    askFrame('AskUserQuestion', { questions: [{ question: 'Which repo?', header: 'Repo' }] }),
  );
  assert.ok(draft);
  assert.equal(draft.questions?.[0]?.prompt, 'Which repo?');
  assert.equal(draft.questions?.[0]?.options, undefined, 'absent means free text, not empty');
});

test('an option choice answers with the QUESTION TEXT as the key', () => {
  const draft = claudeControl.ask(askFrame('AskUserQuestion', colourQuestion));
  assert.ok(draft);
  // This is the shape the reference web UI sends when a question is buttons.
  const reply = asControlReply(claudeReply(draft, { type: 'selected', optionId: 'q1o2' }));
  assert.equal(reply.type, 'control_response');
  assert.equal(reply.response.request_id, 'req_1');
  assert.equal(reply.response.response.behavior, 'allow');
  assert.deepEqual(updatedInput(reply)?.answers, { 'Which colour should I use?': 'Blue' });
  // The CLI validates the answer against the questions, so they must round-trip.
  assert.deepEqual(updatedInput(reply)?.questions, colourQuestion.questions);
});

test('an `answers` record is accepted, keyed by question id or by prompt', () => {
  const draft = claudeControl.ask(askFrame('AskUserQuestion', colourQuestion));
  assert.ok(draft);
  const byId = claudeReply(draft, { type: 'answers', values: { q1: 'Red' } });
  assert.deepEqual(updatedInput(byId)?.answers, { 'Which colour should I use?': 'Red' });
  const byPrompt = claudeReply(draft, {
    type: 'answers',
    values: { 'Which colour should I use?': ['Red', 'Blue'] },
  });
  assert.deepEqual(updatedInput(byPrompt)?.answers, {
    'Which colour should I use?': ['Red', 'Blue'],
  });
});

test('a refusal is a deny, not an empty answer set the model would read as a reply', () => {
  const draft = claudeControl.ask(askFrame('AskUserQuestion', colourQuestion));
  assert.ok(draft);
  for (const outcome of [
    { type: 'cancelled' },
    { type: 'rejected' },
    { type: 'timed_out' },
    { type: 'deferred' },
  ] as const) {
    const reply = asControlReply(claudeReply(draft, outcome));
    assert.equal(reply.response.response.behavior, 'deny', `denied on ${outcome.type}`);
    assert.ok(reply.response.response.message, 'and it says why');
    assert.equal(updatedInput(reply), undefined, 'no answers were invented');
  }
});

test('a prototype-named question never resolves an inherited answer value', () => {
  const draft = claudeControl.ask(
    askFrame('AskUserQuestion', { questions: [{ question: 'constructor', header: 'Mine' }] }),
  );
  assert.ok(draft);
  const noOwnValue = asControlReply(claudeReply(draft, { type: 'answers', values: {} }));
  assert.equal(
    noOwnValue.response.response.behavior,
    'deny',
    'Object.prototype.constructor is not a valid answer',
  );
  const ownValue = asControlReply(
    claudeReply(draft, { type: 'answers', values: { constructor: 'own answer' } }),
  );
  assert.equal(ownValue.response.response.behavior, 'allow');
  const answers = updatedInput(ownValue)?.answers;
  assert.ok(answers && Object.hasOwn(answers, 'constructor'));
  assert.equal(answers['constructor'], 'own answer');
});

// --- permissions and plans ---------------------------------------------------

test('a tool approval becomes a permission draft that allow/deny answers', () => {
  const draft = claudeControl.ask(
    askFrame('Bash', { command: 'rm -rf /tmp/scratch', description: 'Remove scratch' }),
  );
  assert.ok(draft);
  assert.equal(draft.kind, 'permission');
  assert.equal(draft.behaviour, 'blocking');
  assert.equal(draft.meta?.tool, 'Bash');
  assert.equal(draft.meta?.command, 'rm -rf /tmp/scratch');
  assert.deepEqual(
    draft.options?.map((option) => option.kind),
    ['allow_once', 'reject_once'],
  );
  assert.equal(asControlReply(claudeReply(draft, { type: 'approved' })).response.response.behavior, 'allow');
  assert.equal(asControlReply(claudeReply(draft, { type: 'rejected' })).response.response.behavior, 'deny');
});

test('the plan tools are plans, and a UI option id still decides them', () => {
  const draft = claudeControl.ask(askFrame('ExitPlanMode', { plan: 'do the thing' }));
  assert.ok(draft);
  assert.equal(draft.kind, 'plan');
  assert.equal(
    asControlReply(claudeReply(draft, { type: 'selected', optionId: 'allow' })).response.response.behavior,
    'allow',
  );
  assert.equal(
    asControlReply(claudeReply(draft, { type: 'selected', optionId: 'deny' })).response.response.behavior,
    'deny',
  );
});

test('frames that are not asks are left alone', () => {
  assert.equal(claudeControl.ask({ type: 'assistant' }), null);
  assert.equal(claudeControl.ask({ type: 'control_request', request: { subtype: 'initialize' } }), null);
  // The CLI's ack of our own requests is bookkeeping, not a request of its own.
  assert.equal(claudeControl.ack?.({ type: 'control_response' }), true);
  assert.equal(claudeControl.ack?.({ type: 'assistant' }), false);
});

// --- the launch gate ---------------------------------------------------------

const attention = (interactive: boolean): AttentionBinding => ({
  canAsk: true,
  interactive,
  onNoAnswer: 'deny',
});

test('the interactive flags and the stream-json prompt appear ONLY when someone can answer', () => {
  const opts: RunOptions = {
    sessionId: 'ses_1',
    prompt: 'ask me something',
    cwd: '/tmp/x',
    attention: attention(true),
  };
  const live = buildLaunch(claudeSpec, opts, {});
  assert.ok(live.argv.includes('--permission-prompt-tool'), 'the ask channel is opened');
  assert.ok(live.argv.includes('stdio'));
  assert.ok(live.argv.includes('--input-format'));
  assert.equal(live.keepStdinOpen, true, 'the answer has a pipe to go back down');
  assert.deepEqual(JSON.parse(live.stdin ?? ''), claudePromptFrame('ask me something'));

  // Nobody is reading: don't invite a question that would have no answer, and
  // the prompt stays plain text on a stdin we close.
  const quiet = buildLaunch(claudeSpec, { ...opts, attention: attention(false) }, {});
  assert.ok(!quiet.argv.includes('--permission-prompt-tool'));
  assert.ok(!quiet.argv.includes('--input-format'), 'stdin is not a control channel');
  assert.equal(quiet.keepStdinOpen, false);
  assert.equal(quiet.stdin, 'ask me something\n');
});

// --- the whole path, against the real capture ---------------------------------

test('replaying the real capture consumes the ask and writes the answer back', async () => {
  const lines = (await readFile(FIXTURE, 'utf8')).trim().split('\n');
  const drafts: AttentionRequestDraft[] = [];
  const replies: string[] = [];
  const binding: AttentionBinding = {
    ...attention(true),
    onRequest: async (draft) => {
      drafts.push(draft);
      return { type: 'selected', optionId: 'q1o1' };
    },
  };
  const mapLine = compileRules(claudeSpec.rules, {
    format: 'ndjson',
    structured: true,
    attention: binding,
    cwd: '/tmp/x',
    control: claudeControl,
  });

  const events: string[] = [];
  let rawsForAsk = 0;
  for (const line of lines) {
    for (const event of await mapLine(line, (data) => replies.push(data))) {
      events.push(event.type);
      if (event.type === 'raw') rawsForAsk += 1;
    }
  }

  assert.equal(drafts.length, 1, 'the real ask reached the consumer exactly once');
  assert.equal(drafts[0]?.kind, 'question');
  assert.equal(drafts[0]?.questions?.[0]?.prompt, 'Which colour should I use?');
  assert.equal(rawsForAsk, 0, 'an answered ask is not also dumped as raw');

  assert.equal(replies.length, 1, 'and exactly one answer went back');
  const reply = JSON.parse(replies[0] as string);
  assert.equal(reply.response.request_id, 'db1f0268-b424-412a-96dd-9b2c9770d1ad');
  assert.deepEqual(reply.response.response.updatedInput.answers, {
    'Which colour should I use?': 'Red',
  });

  // The turn still ends, and the answer is visible to the transcript.
  assert.ok(events.includes('turn.completed'));
  assert.ok(events.includes('text.delta'));
});

test('with nobody reading, the ask is denied rather than left hanging', async () => {
  const lines = (await readFile(FIXTURE, 'utf8')).trim().split('\n');
  const replies: string[] = [];
  const binding: AttentionBinding = {
    canAsk: false,
    interactive: false,
    onNoAnswer: 'deny',
  };
  const mapLine = compileRules(claudeSpec.rules, {
    format: 'ndjson',
    structured: true,
    attention: binding,
    cwd: '/tmp/x',
    control: claudeControl,
  });
  for (const line of lines) await mapLine(line, (data) => replies.push(data));

  assert.equal(replies.length, 1);
  assert.equal(JSON.parse(replies[0] as string).response.response.behavior, 'deny');
});
