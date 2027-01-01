import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { MessageCoordinationTarget } from '@dirijen/web-sdk';
import {
  coordinationTargetsNotInText,
  findCoordinationTargetSpans,
} from '../src/client/coordination/target-mentions.ts';

const SPAWN: MessageCoordinationTarget = {
  referenceId: 'ref-spawn',
  kind: 'agent-profile',
  label: 'fast-coder',
  name: 'fast-coder',
  profileId: 'fast-coder',
};
const ATTACH: MessageCoordinationTarget = {
  referenceId: 'ref-attach',
  kind: 'agent-session',
  label: 'Design review',
  name: 'Design review',
  sessionId: 'ses_1',
};

const covered = (text: string, targets: readonly MessageCoordinationTarget[]) =>
  findCoordinationTargetSpans(text, targets).map((span) => text.slice(span.start, span.end));

test('a target named by the composer token or the server label is drawn inline once', () => {
  assert.deepEqual(covered('@spawn:fast-coder say hello', [SPAWN]), ['@spawn:fast-coder']);
  assert.deepEqual(covered('fast-coder say hello', [SPAWN]), ['fast-coder']);
  assert.deepEqual(covered('ask @agent:Design-review and Design review', [ATTACH]), [
    '@agent:Design-review',
    'Design review',
  ]);
  assert.deepEqual(coordinationTargetsNotInText('fast-coder say hello', [SPAWN, ATTACH]), [ATTACH]);
});

test('a label inside a longer token or path does not count as a mention', () => {
  for (const text of ['fast-coder-2 hi', '@session:fast-coder hi', 'src/fast-coder hi', 'say hello']) {
    assert.deepEqual(covered(text, [SPAWN]), [], text);
    assert.deepEqual(coordinationTargetsNotInText(text, [SPAWN]), [SPAWN], text);
  }
});

test('a hidden synthetic body keeps every target in the strip', () => {
  assert.deepEqual(coordinationTargetsNotInText('fast-coder', [SPAWN], true), [SPAWN]);
});
