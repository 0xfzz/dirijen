import assert from 'node:assert/strict';
import { test } from 'node:test';
import { composeEscalationBody } from '../src/index.ts';

test('escalation body deduplicates repeated title/detail payloads', () => {
  assert.equal(composeEscalationBody('Run tests?', undefined), 'Run tests?');
  assert.equal(composeEscalationBody('Run tests?', 'Run tests?'), 'Run tests?');
  assert.equal(
    composeEscalationBody('dirijen agent report', 'dirijen agent report --outcome succeeded'),
    'dirijen agent report --outcome succeeded',
  );
  assert.equal(composeEscalationBody('read_file', 'SKILL.md'), 'read_file\nSKILL.md');
});
