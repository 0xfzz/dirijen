/**
 * The argv this wrapper builds is argv `codex exec` actually accepts.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildLaunch, capabilitiesFor, permissionModesFrom } from '@dirijen/core/adapter';
import { codexSpec } from '../src/codex.ts';
import { assertFlagsDocumented, BASE, helpOf } from './help.ts';

test('argv — fork and resume are SUBCOMMANDS that take the id (`codex exec fork <id>`)', () => {
  const fork = buildLaunch(codexSpec, { ...BASE, fork: 'PARENT' }).argv;
  assert.equal(fork[fork.indexOf('fork') + 1], 'PARENT');
  const resume = buildLaunch(codexSpec, { ...BASE, resume: 'R' }).argv;
  assert.equal(resume[resume.indexOf('resume') + 1], 'R');
});

test('argv — the schema is a staged PATH: inline JSON made every structured turn fail', () => {
  const staged = buildLaunch(
    codexSpec,
    { ...BASE, outputSchema: { type: 'object' } },
    { outputSchema: '/tmp/schema.json' },
  ).argv;
  assert.equal(staged[staged.indexOf('--output-schema') + 1], '/tmp/schema.json');
});

test('capabilities — images, schema, fork and modes; MCP is config-only; effort unverified', () => {
  const caps = capabilitiesFor(codexSpec, { selectModel: true });
  assert.equal(caps.images, true);
  assert.equal(caps.fork, true);
  assert.equal(caps.structuredOutput, true);
  assert.equal(caps.mcp, false, 'no launch flag can deliver MCP');
  assert.equal(caps.modes, true, 'permissions.flag (--sandbox) delivers modes');
  assert.equal(caps.effort, false, 'never verified, so not claimed');
  assert.deepEqual(
    permissionModesFrom(codexSpec.permissions?.modes).map((m) => m.id),
    ['ask', 'accept-edits', 'bypass'],
    'codex has no plan mode',
  );
});

test('conformance — codex documents every flag and subcommand we emit', (t) => {
  const help = helpOf('codex', ['exec', '--help']);
  if (help === null) {
    t.skip('codex is not installed here');
    return;
  }
  assertFlagsDocumented(
    t,
    codexSpec,
    'codex',
    ['exec', '--help'],
    [
      { name: 'model', opts: { ...BASE, model: 'm' } },
      { name: 'dirs', opts: { ...BASE, addDirs: ['/tmp'] } },
      { name: 'mode', opts: { ...BASE, permissionMode: 'ask' } },
      { name: 'schema', opts: { ...BASE, outputSchema: { type: 'object' } } },
      { name: 'image', opts: { ...BASE, attachments: [{ uri: '/tmp/a.png' }] } },
    ],
  );
  // fork/resume are SUBCOMMANDS here, so they are words in the help, not flags.
  assert.ok(help.includes('fork'), 'codex exec has a fork subcommand');
  assert.ok(help.includes('resume'), 'codex exec has a resume subcommand');
});
