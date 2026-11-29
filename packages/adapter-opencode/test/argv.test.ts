/**
 * The argv this wrapper builds is argv `opencode run` actually accepts.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildLaunch, capabilitiesFor, permissionModesFrom } from '@dirijen/core/adapter';
import { opencodeSpec } from '../src/opencode.ts';
import { assertFlagsDocumented, BASE } from './help.ts';

test('argv — fork is `--session <id> --fork`: the switch never takes the id', () => {
  const argv = buildLaunch(opencodeSpec, { ...BASE, fork: 'PARENT' }).argv;
  assert.ok(argv.includes('--session') && argv.includes('--fork'));
  assert.equal(argv[argv.indexOf('--session') + 1], 'PARENT', 'the id is the value of --session');
  assert.notEqual(argv[argv.indexOf('--fork') + 1], 'PARENT', '--fork takes no value');
  assert.ok(!buildLaunch(opencodeSpec, { ...BASE, resume: 'R' }).argv.includes('--fork'));
});

test('capabilities — file attachments and fork; no MCP flag and no mode flag', () => {
  const caps = capabilitiesFor(opencodeSpec, { selectModel: true });
  assert.equal(caps.images, true);
  assert.equal(caps.fork, true);
  assert.equal(caps.mcp, false, 'MCP is opencode.json only');
  assert.equal(caps.modes, false, 'opencode has no mode flag at all');
  assert.deepEqual(permissionModesFrom(opencodeSpec.permissions?.modes), [], 'so it advertises none');
});

test('conformance — opencode documents every flag we emit', (t) => {
  assertFlagsDocumented(
    t,
    opencodeSpec,
    'opencode',
    ['run', '--help'],
    [
      { name: 'model', opts: { ...BASE, model: 'm' } },
      { name: 'fork', opts: { ...BASE, fork: 'R' } },
      { name: 'file', opts: { ...BASE, attachments: [{ uri: '/tmp/a.png' }] } },
    ],
  );
});
