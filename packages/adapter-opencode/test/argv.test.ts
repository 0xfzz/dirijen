/**
 * The argv this wrapper builds is argv `opencode run` actually accepts.
 */
import assert from 'node:assert/strict';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { buildLaunch, capabilitiesFor, permissionModesFrom } from '@dirijen/exec';
import { createAdapter, opencodeAcpSpec, opencodeProbeAuth, opencodeSpec } from '../src/index.ts';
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

test('ACP launch never passes --standalone to `opencode acp` (unsupported flag in v2)', async () => {
  assert.deepEqual(opencodeAcpSpec.argv, ['opencode', 'acp']);

  const dir = await mkdtemp(join(tmpdir(), 'dirijen-oc-acp-argv-'));
  const bin = join(dir, 'opencode');
  const script = `#!/usr/bin/env node
import { createInterface } from 'node:readline';
if (process.argv.slice(2).includes('--standalone')) {
  process.stderr.write('Unrecognized flag: --standalone in command opencode acp\\n');
  process.exit(1);
}
const send = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
createInterface({ input: process.stdin }).on('line', (line) => {
  if (!line.trim()) return;
  const m = JSON.parse(line);
  if (m.method === 'initialize') return send({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: 1 } });
  if (m.method === 'session/new') return send({ jsonrpc: '2.0', id: m.id, result: { sessionId: 'ses_ok' } });
});
`;
  await writeFile(bin, script);
  await chmod(bin, 0o755);
  try {
    const adapter = createAdapter({ binary: bin, standalone: true });
    const session = await adapter.openSession?.({ sessionId: 'acp-argv-test', cwd: dir });
    assert.ok(session, 'ACP session initialized cleanly without --standalone');
    assert.equal(session.nativeId, 'ses_ok');
    await session.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('opencodeProbeAuth toggles --standalone and sets a generous timeout when standalone is enabled', () => {
  const standaloneProbe = opencodeProbeAuth(true);
  assert.equal(standaloneProbe.kind, 'anyOf');
  const standaloneCmd = standaloneProbe.checks[0];
  assert.equal(standaloneCmd?.kind, 'command');
  assert.ok(standaloneCmd.args.includes('--standalone'));
  assert.ok((standaloneCmd.timeoutMs ?? 0) >= 10_000);

  const attachedProbe = opencodeProbeAuth(false);
  assert.equal(attachedProbe.kind, 'anyOf');
  const attachedCmd = attachedProbe.checks[0];
  assert.equal(attachedCmd?.kind, 'command');
  assert.ok(!attachedCmd.args.includes('--standalone'));
});
