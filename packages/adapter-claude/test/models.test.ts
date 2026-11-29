/**
 * The model catalogue a Claude Code wrapper can offer.
 *
 * Claude Code has no command that lists its models, and it does not validate one
 * either: an id it does not know is announced as `unrecognized_model` and then
 * attempted anyway. So the wrapper STATES the catalogue (`models.known`) — there
 * is nothing to enumerate, and no query whose empty answer could be told apart
 * from a failure.
 *
 * Stating it creates exactly one risk: a rename upstream leaves us advertising
 * something the CLI no longer accepts. The help test below holds the documented
 * aliases against the binary's own `--help`. It skips, not fails, when the binary
 * is absent, so a machine without Claude Code can still run the suite (same
 * convention as test/help.ts).
 *
 * Concrete ids cannot be checked offline at all — they come from the CLI's own
 * model registry — so the exact list is pinned here instead. Adding a model
 * upstream means editing src/claude.ts and this expectation together, which is the
 * point: the catalogue cannot drift silently.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { claudeSpec } from '../src/claude.ts';
import { helpOf } from './help.ts';

const stated = claudeSpec.models?.known ?? [];
const ids = stated.map((model) => model.id);

/** Aliases `claude --help` names outright. Renamed upstream, and this fails. */
const documented = ['opus', 'sonnet', 'fable'];

/**
 * Resolved by the CLI but absent from `--help`, so no offline check can pin it.
 * Verified against Claude Code 2.1.332, whose own alias table carries
 * `fable -> claude-fable-5-2`, `opus -> claude-opus-5-5`,
 * `sonnet -> claude-sonnet-5-5`, `haiku -> claude-haiku-5-5`.
 */
const undocumented = ['haiku'];

test('the catalogue offers the current generation, older ones, and the aliases', () => {
  assert.deepEqual(ids, [
    // The four the CLI's registry marks `main` — current generation.
    'claude-opus-5-5',
    'claude-sonnet-5-5',
    'claude-haiku-5-5',
    'claude-fable-5-2',
    // Previous generations, marked `overflow` but still accepted.
    'claude-opus-5',
    'claude-sonnet-5',
    'claude-opus-4-8',
    'claude-opus-4-7',
    'claude-opus-4-6',
    'claude-opus-4-1-20250805',
    'claude-sonnet-4-6',
    'claude-haiku-4-5-20251001',
    'claude-fable-5-1',
    'claude-fable-5',
    // Aliases, which the CLI resolves and which follow their family.
    'opus',
    'sonnet',
    'haiku',
    'fable',
  ]);
});

test('no id appears twice', () => {
  assert.equal(new Set(ids).size, ids.length, `duplicate ids: ${ids.join(', ')}`);
});

test('the labels are distinct, so the picker is not rows that read the same', () => {
  const labels = stated.map((model) => model.name ?? model.id);
  // The composer renders the label as the row text. When every entry carried the
  // CLI's own "an alias for the latest model", the popover showed that one
  // sentence four times: correct data, unusable picker.
  assert.equal(
    new Set(labels).size,
    labels.length,
    `duplicate labels read as one model: ${labels.join(' / ')}`,
  );
});

test('every alias is either documented by --help or a justified extra', () => {
  for (const id of ids) {
    // A concrete id is the CLI's own registry name; only the short aliases are
    // prose it documents, so only those need justifying here.
    if (id.startsWith('claude-')) continue;
    assert.ok(
      documented.includes(id) || undocumented.includes(id),
      `${id} is neither named in --help nor listed as a verified extra`,
    );
  }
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
