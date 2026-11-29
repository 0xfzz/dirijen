/**
 * The model catalogue a Claude Code wrapper can offer.
 *
 * Claude Code has no command that lists its models, and it does not validate one
 * either: an id it does not know is announced as `unrecognized_model` and then
 * attempted anyway. So the wrapper STATES the aliases (`models.known`) — there is
 * nothing to enumerate, and no query whose failure could be told apart from an
 * empty answer.
 *
 * Stating them creates exactly one risk: that a rename upstream leaves us
 * advertising something the CLI no longer accepts. The help test below holds the
 * documented aliases against the binary's own `--help`. It skips, not fails, when
 * the binary is absent, so a machine without Claude Code can still run the suite
 * (same convention as test/help.ts).
 *
 * `haiku` is deliberately kept outside that gate: the CLI resolves it, but
 * `--help` never names it. Keeping the extras in their own list lets the help
 * check stay strict instead of being loosened for every entry.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { claudeSpec } from '../src/claude.ts';
import { helpOf } from './help.ts';

const stated = claudeSpec.models?.known ?? [];

/** Aliases `claude --help` names outright. Renamed upstream, and this fails. */
const documented = ['opus', 'sonnet', 'fable'];

/**
 * Resolved by the CLI but absent from `--help`, so no offline check can pin them.
 * Verified against Claude Code 2.1.332, whose own alias table carries
 * `fable -> claude-fable-5-2`, `opus -> claude-opus-5-5`,
 * `sonnet -> claude-sonnet-5-5`, `haiku -> claude-haiku-5-5`.
 */
const undocumented = ['haiku'];

test('the wrapper states the aliases Claude Code resolves', () => {
  assert.deepEqual(
    stated.map((model) => model.id),
    ['opus', 'sonnet', 'haiku', 'fable'],
  );
});

test('every stated id is either documented by --help or a justified extra', () => {
  for (const model of stated) {
    assert.ok(
      documented.includes(model.id) || undocumented.includes(model.id),
      `${model.id} is neither named in --help nor listed as a verified extra`,
    );
  }
});

test('the labels are distinct, so the picker is not four identical rows', () => {
  const labels = stated.map((model) => model.name ?? model.id);
  // The composer renders the label as the row text. When every label was the
  // CLI's own "an alias for the latest model", the popover showed the same
  // sentence four times and the catalogue was unusable despite being correct.
  assert.equal(
    new Set(labels).size,
    labels.length,
    `duplicate labels read as one model: ${labels.join(' / ')}`,
  );
});

test('every documented alias is still named in the CLI’s own --help', (t) => {
  const help = helpOf('claude', ['--help']);
  if (help === null) {
    t.skip('claude is not installed');
    return;
  }
  for (const id of documented) {
    assert.match(
      help,
      new RegExp(`'${id}'`),
      `claude --help no longer names '${id}' — update models.known in src/claude.ts`,
    );
  }
});
