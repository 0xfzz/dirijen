/**
 * CLI argv invariants: generated argv from known boolean/string flag tokens
 * (both `--name value` and `--name=value` forms, plus a `--` separator after
 * which everything is positional) parses exactly as a small in-test oracle
 * simulating `node:util` parseArgs over the flattened argv predicts.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fc from 'fast-check';
import { parseArgs } from '../src/cli/args.ts';
import { fcParams } from './setup-fc.ts';

// Mirrors the declarations in `src/cli/args.ts`.
const BOOLEAN_FLAGS = ['json', 'refresh', 'compact', 'start', 'global', 'stdin'] as const;
const STRING_FLAGS = [
  'adapter',
  'cwd',
  'state-dir',
  'model',
  'permission',
  'policy',
  'agent',
  'kind',
  'tool',
  'command',
  'to',
  'goal',
  'session',
  'file',
  'query',
  'limit',
  'snippets',
  'tail',
  'max-chars',
  'format',
] as const;

/** Values never start with `-`, so a value token can never be mistaken for a flag. */
const valueArb = fc
  .tuple(fc.constantFrom('a', 'b', 'Z', '0'), fc.string({ unit: 'binary' }))
  .map(([lead, rest]) => `${lead}${rest}`);

type Token =
  | { kind: 'bool'; name: string }
  | { kind: 'string'; name: string; value: string; equalsForm: boolean }
  | { kind: 'positional'; value: string }
  | { kind: 'separator' };

const tokenArb: fc.Arbitrary<Token> = fc.oneof(
  fc.record({ kind: fc.constant<'bool'>('bool'), name: fc.constantFrom(...BOOLEAN_FLAGS) }),
  fc.record({
    kind: fc.constant<'string'>('string'),
    name: fc.constantFrom(...STRING_FLAGS),
    value: valueArb,
    equalsForm: fc.boolean(),
  }),
  fc.record({ kind: fc.constant<'positional'>('positional'), value: valueArb }),
  fc.constant<Token>({ kind: 'separator' }),
);

const flatten = (tokens: readonly Token[]): string[] =>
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
      if ((BOOLEAN_FLAGS as readonly string[]).includes(name)) {
        bools.add(name);
        continue;
      }
      // Known string flag: `=value` inline, else the next token is the value.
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

test('property: argv parsing matches the oracle for generated flag tokens', () => {
  fc.assert(
    fc.property(fc.string({ unit: 'binary' }), fc.array(tokenArb, { maxLength: 16 }), (command, tokens) => {
      const rest = flatten(tokens);
      const args = parseArgs([command, ...rest]);
      const expected = oracle(rest);

      assert.equal(args.command, command);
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
