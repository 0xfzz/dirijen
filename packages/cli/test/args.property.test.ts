/**
 * CLI argv invariants: generated argv from a command descriptor's declared
 * boolean/string options (`--name value` and `--name=value` forms, plus a `--`
 * separator after which everything is positional) parses exactly as a small
 * in-test oracle over the same descriptor predicts. Unknown flags reject.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fc from 'fast-check';
import { parseArgs } from '../src/cli/args.ts';
import { CLI_COMMAND_SPECS, commandSpecFor, type OptionSpec } from '../src/cli/registry.ts';
import { fcParams } from './setup-fc.ts';

const RECALL_SPEC = commandSpecFor('recall', CLI_COMMAND_SPECS);
assert.ok(RECALL_SPEC, 'recall command descriptor must exist');

const BOOLEAN_FLAGS = RECALL_SPEC.options
  .filter((option) => option.type === 'boolean')
  .map((option) => option.name);
const STRING_FLAGS = RECALL_SPEC.options
  .filter((option) => option.type === 'string')
  .map((option) => option.name);
const OPTION_BY_NAME = new Map<string, OptionSpec>(
  RECALL_SPEC.options.map((option) => [option.name, option]),
);

/** Values never start with `-`, so a value token can never be mistaken for a flag. */
const valueArb = fc
  .tuple(fc.constantFrom('a', 'b', 'Z', '0'), fc.string({ unit: 'binary' }))
  .map(([lead, rest]) => `${lead}${rest}`);

type Unit =
  | { kind: 'bool'; name: string }
  | { kind: 'string'; name: string; value: string; equalsForm: boolean }
  | { kind: 'positional'; value: string }
  | { kind: 'separator' };

const unitArb: fc.Arbitrary<Unit> = fc.oneof(
  fc.record({ kind: fc.constant<'bool'>('bool'), name: fc.constantFrom(...BOOLEAN_FLAGS) }),
  fc.record({
    kind: fc.constant<'string'>('string'),
    name: fc.constantFrom(...STRING_FLAGS),
    value: valueArb,
    equalsForm: fc.boolean(),
  }),
  fc.record({ kind: fc.constant<'positional'>('positional'), value: valueArb }),
  fc.constant<Unit>({ kind: 'separator' }),
);

const flatten = (tokens: readonly Unit[]): string[] =>
  tokens.flatMap((token) => {
    switch (token.kind) {
      case 'bool':
        return [`--${token.name}`];
      case 'string':
        return token.equalsForm ? [`--${token.name}=${token.value}`] : [`--${token.name}`, token.value];
      case 'positional':
        return [token.value];
      case 'separator':
        return ['--'];
      default:
        return [];
    }
  });

interface Oracle {
  strings: Map<string, string[]>;
  bools: Set<string>;
  positionals: string[];
}

/** Simulate parseArgs over the flattened post-command argv. */
function oracle(flat: readonly string[]): Oracle {
  const strings = new Map<string, string[]>();
  const bools = new Set<string>();
  const positionals: string[] = [];
  let afterSeparator = false;
  for (let i = 0; i < flat.length; i += 1) {
    const token = flat[i] ?? '';
    if (afterSeparator) {
      positionals.push(token);
      continue;
    }
    if (token === '--') {
      afterSeparator = true;
      continue;
    }
    if (token.startsWith('--')) {
      const eq = token.indexOf('=');
      const name = eq === -1 ? token.slice(2) : token.slice(2, eq);
      const option = OPTION_BY_NAME.get(name);
      assert.ok(option, `unexpected flag --${name}`);
      if (option.type === 'boolean') {
        assert.equal(eq, -1, 'boolean flags have no inline value');
        bools.add(name);
        continue;
      }
      let value: string;
      if (eq === -1) {
        i += 1;
        value = flat[i] ?? '';
      } else {
        value = token.slice(eq + 1);
      }
      const list = strings.get(name) ?? [];
      list.push(value);
      strings.set(name, list);
      continue;
    }
    positionals.push(token);
  }
  return { strings, bools, positionals };
}

test('property: argv parsing matches the descriptor oracle for generated flag tokens', async () => {
  await fc.assert(
    fc.property(fc.array(unitArb, { maxLength: 16 }), (tokens) => {
      const rest = flatten(tokens);
      const args = parseArgs(['recall', ...rest]);
      const expected = oracle(rest);

      assert.equal(args.command, 'recall');
      for (const name of STRING_FLAGS) {
        const values = expected.strings.get(name) ?? [];
        assert.deepEqual(args.all(name), values, `all(--${name})`);
        assert.equal(
          args.flag(name),
          values.length > 0 ? values[values.length - 1] : undefined,
          `flag(--${name})`,
        );
        assert.equal(args.has(name), values.length > 0, `has(--${name})`);
      }
      for (const name of BOOLEAN_FLAGS) {
        assert.equal(args.has(name), expected.bools.has(name), `has(--${name})`);
      }
      expected.positionals.forEach((positional, index) => {
        assert.equal(args.positional(index), positional, `positional(${index})`);
      });
      assert.equal(args.positional(expected.positionals.length), undefined, 'no extra positional');
    }),
    fcParams,
  );
});

test('property: unknown flags reject with an error naming the flag and command', async () => {
  await fc.assert(
    fc.property(
      fc
        .string({ minLength: 1, maxLength: 20, unit: 'binary' })
        .map((suffix) => `bogus-${suffix.replaceAll('-', '_')}`),
      (name) => {
        // `--name=value` splits at the first `=`, so that part is the flag.
        const flag = `--${name}`.split('=', 1)[0] as string;
        assert.throws(
          () => parseArgs(['recall', 'q', `--${name}=value`]),
          new RegExp(`unknown flag '${flag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}' for 'dirijen recall'`),
        );
      },
    ),
    { ...fcParams, examples: [['bogus-=\u0000']] },
  );
});
