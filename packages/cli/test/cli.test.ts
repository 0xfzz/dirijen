/** The CLI's pure parts: argument parsing and the command table, with no runtime. */

import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { parseArgs } from '../src/cli/args.ts';
import { type CliContext, COMMANDS, HELP } from '../src/cli/commands.ts';
import { loadWrappers } from '../src/cli/wrappers.ts';
import { fakeCliPorts } from './fake-cli-ports.ts';

test('parseArgs — the command defaults to help', () => {
  assert.equal(parseArgs([]).command, 'help');
  assert.equal(parseArgs(['sessions']).command, 'sessions');
});

test('parseArgs — a value flag takes its value, so it is not a positional', () => {
  const args = parseArgs(['run', 'mytool', '--cwd', '/w', 'say hi']);
  assert.equal(args.flag('cwd'), '/w');
  assert.equal(args.positional(0), 'mytool');
  assert.equal(args.positional(1), 'say hi');
});

test('parseArgs — a boolean flag never swallows the positional after it', () => {
  const args = parseArgs(['models', '--json', 'mytool']);
  assert.equal(args.has('json'), true);
  assert.equal(args.positional(0), 'mytool');
  assert.equal(args.flag('json'), undefined, 'a boolean has no value');
});

test('parseArgs — a trailing value flag with nothing after it is just present', () => {
  const args = parseArgs(['run', 'a', 'p', '--model']);
  assert.equal(args.has('model'), true);
  assert.equal(args.flag('model'), undefined);
});

test('parseArgs — repeatable flags, --flag=value, and last-wins value flags', () => {
  const args = parseArgs([
    'run',
    '--adapter',
    './a.ts',
    '--adapter=./b.ts',
    '--cwd=/first',
    '--cwd',
    '/second',
    '--json',
    'mytool',
    'hello',
  ]);
  assert.deepEqual(args.all('adapter'), ['./a.ts', './b.ts']);
  assert.equal(args.flag('cwd'), '/second');
  assert.equal(args.has('json'), true);
  assert.equal(args.positional(0), 'mytool');
  assert.equal(args.positional(1), 'hello');

  const models = parseArgs(['models', '--refresh', 'mytool']);
  assert.equal(models.has('refresh'), true);
  assert.equal(models.positional(0), 'mytool');
});

test('commands — every command in the help text is registered', () => {
  const listed = [...HELP.matchAll(/^ {2}dirijen (\w+)/gm)].map((m) => m[1]);
  for (const name of listed)
    assert.ok(COMMANDS[name as string], `'${name}' is documented but not registered`);
});

test('commands — a missing positional is a usage error, before any runtime is opened', async () => {
  let opened = false;
  const ctx: CliContext = {
    ...fakeCliPorts(),
    args: parseArgs(['models']),
    withRuntime: async () => {
      opened = true;
    },
  };
  assert.throws(() => COMMANDS['models']?.(ctx), /usage: dirijen models <adapter>/);
  assert.equal(opened, false);
});

test('loadWrappers — resolves directory specifiers via dirijen.adapter.json and rejects invalid factory returns', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-cli-wrappers-'));
  try {
    await writeFile(join(dir, 'dirijen.adapter.json'), JSON.stringify({ entry: './entry.mjs' }), 'utf8');
    await writeFile(
      join(dir, 'entry.mjs'),
      `export function createAdapter() {
        return {
          contract: '1',
          id: 'dir-test',
          name: 'Dir Test',
          tier: 'T2',
          capabilities: { streaming: false, resume: false, mcp: false, images: false },
          auth: { allowed: ['none'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
          attention: { structured: false, kinds: [], outcomes: [], persistence: 'none', policyBinding: false, policyIntercept: false },
          probe: async () => ({ installed: true, binary: 'dir-test', version: '1', auth: { state: 'unknown' } }),
          async *run() { yield { type: 'turn.completed', stopReason: 'end_turn' }; },
        };
      }\n`,
      'utf8',
    );
    const loaded = await loadWrappers([dir]);
    assert.deepEqual(
      loaded.adapters.map((a) => a.id),
      ['dir-test'],
    );

    const badFile = join(dir, 'bad.mjs');
    await writeFile(badFile, 'export function createAdapter() { return { notAnAdapter: true }; }\n', 'utf8');
    await assert.rejects(() => loadWrappers([badFile]), /export createAdapter\(\)/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
