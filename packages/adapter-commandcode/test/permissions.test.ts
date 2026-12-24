/** Permission / choice-prompt mapping for Command Code's ACP request shape. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { draftFromPermissionRequest, optionForOutcome } from '@dirijen/acp';
import { commandCodeAcpSpec, commandCodePermissionFields } from '../src/commandcode.ts';

const options = [
  { optionId: 'allow_once', name: 'Allow once', kind: 'allow_once' },
  { optionId: 'allow_always', name: 'Always allow', kind: 'allow_always' },
  { optionId: 'reject_once', name: 'Reject', kind: 'reject_once' },
  { optionId: 'reject_always', name: 'Always reject', kind: 'reject_always' },
];

test('shell permission request maps title, command, path and all four native options', () => {
  const params = {
    sessionId: 'ses-cc-1',
    toolCall: {
      toolCallId: 'perm_1',
      title: 'Shell: ls -la',
      kind: 'execute',
      status: 'pending',
      rawInput: { command: 'ls -la', cwd: '/workspace' },
      locations: [{ path: '/workspace' }],
    },
    options,
  };
  const { draft, nativeOptions } = draftFromPermissionRequest(
    params,
    commandCodeAcpSpec.attention?.permission,
  );
  assert.equal(draft.kind, 'permission');
  assert.equal(draft.title, 'Shell: ls -la');
  assert.equal(draft.detail, 'Shell: ls -la');
  assert.equal(draft.meta?.['command'], 'ls -la');
  assert.equal(draft.meta?.['path'], '/workspace');
  assert.deepEqual(
    draft.options?.map((option) => option.id),
    ['allow_once', 'allow_always', 'reject_once', 'reject_always'],
  );
  assert.deepEqual(nativeOptions, [
    { optionId: 'allow_once', kind: 'allow_once' },
    { optionId: 'allow_always', kind: 'allow_always' },
    { optionId: 'reject_once', kind: 'reject_once' },
    { optionId: 'reject_always', kind: 'reject_always' },
  ]);
  assert.equal(commandCodePermissionFields.command({ rawInput: { cmd: 'pwd' } }), 'pwd');
});

test('permission outcomes bind to the matching native option id', () => {
  const { nativeOptions } = draftFromPermissionRequest(
    {
      toolCall: { toolCallId: 'perm_1', title: 'Edit', rawInput: {} },
      options,
    },
    commandCodeAcpSpec.attention?.permission,
  );
  assert.deepEqual(optionForOutcome({ type: 'approved' }, nativeOptions), { optionId: 'allow_once' });
  assert.deepEqual(optionForOutcome({ type: 'rejected' }, nativeOptions), { optionId: 'reject_once' });
  assert.deepEqual(optionForOutcome({ type: 'timed_out' }, nativeOptions), { optionId: 'reject_once' });
  assert.deepEqual(optionForOutcome({ type: 'cancelled' }, nativeOptions), { optionId: 'reject_once' });
  assert.deepEqual(optionForOutcome({ type: 'deferred' }, nativeOptions), { optionId: 'reject_once' });
  assert.deepEqual(optionForOutcome({ type: 'selected', optionId: 'allow_always' }, nativeOptions), {
    optionId: 'allow_always',
  });
});

test('Command Code ask_user_question and plan approval arrive as selectable choice prompts', () => {
  const params = {
    sessionId: 'ses-cc-1',
    toolCall: {
      toolCallId: 'question_1',
      title: 'Which database should we use?',
      kind: 'other',
      status: 'pending',
      rawInput: { question: 'Which database should we use?', options: ['Postgres', 'SQLite'] },
    },
    options: [
      { optionId: 'option_0', name: 'Postgres', kind: 'allow_once' },
      { optionId: 'option_1', name: 'SQLite', kind: 'allow_once' },
    ],
  };
  const { draft, nativeOptions } = draftFromPermissionRequest(
    params,
    commandCodeAcpSpec.attention?.permission,
  );
  assert.equal(draft.kind, 'permission');
  assert.equal(draft.title, 'Which database should we use?');
  assert.deepEqual(
    draft.options?.map((option) => option.label),
    ['Postgres', 'SQLite'],
  );
  assert.deepEqual(optionForOutcome({ type: 'selected', optionId: 'option_1' }, nativeOptions), {
    optionId: 'option_1',
  });
  assert.deepEqual(optionForOutcome({ type: 'approved' }, nativeOptions), { optionId: 'option_0' });
});
