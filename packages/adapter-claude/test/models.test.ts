/**
 * The model catalogue a Claude Code wrapper can offer.
 *
 * Claude Code has no command that lists its models: `--model` takes an alias for
 * the latest model, or a model's full name. So the wrapper STATES the aliases
 * (`models.known`) instead of pretending to enumerate them.
 *
 * Stating them creates exactly one risk — that a rename upstream leaves us
 * advertising something the CLI no longer accepts. That is what the second test
 * is for: it holds the statement against the CLI's own `--help`. It skips, not
 * fails, when the binary is absent, so a machine without Claude Code can still
 * run the suite (same convention as test/help.ts).
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { claudeSpec } from '../src/claude.ts';
import { helpOf } from './help.ts';

const stated = claudeSpec.models?.known ?? [];

test('the wrapper states the aliases Claude Code documents', () => {
  assert.deepEqual(
    stated.map((model) => model.id),
    ['opus', 'sonnet', 'fable'],
  );
  for (const model of stated) {
    // The label is the CLI's own wording, not an invented description.
    assert.equal(model.name, 'alias for the latest model', `${model.id} is described as an alias`);
  }
});

test('every stated alias is still named in the CLI’s own --help', (t) => {
  const help = helpOf('claude', ['--help']);
  if (help === null) {
    t.skip('claude is not installed');
    return;
  }
  for (const model of stated) {
    assert.match(
      help,
      new RegExp(`'${model.id}'`),
      `claude --help no longer names '${model.id}' — update models.known in src/claude.ts`,
    );
  }
});
