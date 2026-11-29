/**
 * agy's `ask_question` is a decision QUESTION that ends the turn — not a
 * permission request and not a tool card. The vocabulary lives here, in agy's
 * wrapper, never in the ACP transport.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { questionFromUpdate } from '../src/agy.ts';

/** The genuine `ask_question` tool call captured from agy 1.5.19. */
const ASK = {
  sessionUpdate: 'tool_call',
  toolCallId: 'call_16818727818184560450',
  name: 'ask_question',
  status: 'in_progress',
  kind: 'other',
  title: 'Run ask_question',
  args: {
    questions: [
      {
        is_multi_select: false,
        options: ['(Recommended) SQLite', 'Postgres'],
        question: 'Which database would you like to use for your small app?',
      },
    ],
  },
};

test('Q1 — an ask_question tool call becomes a question, not a tool card', () => {
  const draft = questionFromUpdate(ASK);
  assert.ok(draft, 'recognised as an ask');
  assert.equal(draft.kind, 'question');
  assert.equal(draft.behaviour, 'turn-ending', 'the harness ends the turn to ask');
  assert.equal(draft.title, 'Which database would you like to use for your small app?');

  const questions = draft.questions ?? [];
  assert.equal(questions.length, 1);
  const options = questions[0]?.options ?? [];
  assert.deepEqual(
    options.map((o) => o.label),
    ['(Recommended) SQLite', 'Postgres'],
    'the choices a human needs are preserved',
  );
  assert.equal(questions[0]?.multi, false);
  // The detail is what a chat UI renders under the title.
  assert.match(String(draft.detail), /Recommended\) SQLite/);
});

test('Q2 — ordinary tool calls are NOT mistaken for questions', () => {
  const asUpdate = (name: string, args: unknown) => ({ sessionUpdate: 'tool_call', name, args });
  assert.equal(questionFromUpdate(asUpdate('read_file', { Path: '/x' })), null);
  assert.equal(questionFromUpdate(asUpdate('run_command', { CommandLine: 'ls' })), null);
  assert.equal(questionFromUpdate(asUpdate('ask_question', { questions: [] })), null);
  assert.equal(questionFromUpdate(undefined), null);
});
