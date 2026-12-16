/**
 * The argv this wrapper builds is argv `claude` actually accepts.
 *
 * Shape tests pin the CLI's real conventions (they were each a bug once); the
 * existence test checks every flag against `claude --help` when it is installed.
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { buildLaunch, capabilitiesFor, defineExecAdapter } from '@dirijen/exec';
import { createDirijen } from '@dirijen/runtime';
import { claudeSpec } from '../src/claude.ts';
import { assertFlagsDocumented, BASE } from './help.ts';

test('argv — fork is `--resume <id> --fork-session`: the switch never takes the id', () => {
  const argv = buildLaunch(claudeSpec, { ...BASE, fork: 'PARENT' }).argv;
  const resumeAt = argv.indexOf('--resume');
  const forkAt = argv.indexOf('--fork-session');
  assert.equal(argv[resumeAt + 1], 'PARENT', 'the id is the value of --resume');
  assert.ok(forkAt > resumeAt, 'the switch follows the resume it modifies');
  assert.equal(forkAt, argv.length - 1, '--fork-session is last, so it can take no value');

  const resume = buildLaunch(claudeSpec, { ...BASE, resume: 'R' }).argv;
  assert.equal(resume.at(-1), 'R');
  assert.ok(!resume.includes('--fork-session'), 'a plain resume is not a fork');
});

test('argv — the schema is inline JSON (`--json-schema <schema>`), MCP config is a staged file', () => {
  const inline = buildLaunch(claudeSpec, { ...BASE, outputSchema: { type: 'object' } }).argv;
  assert.equal(inline[inline.indexOf('--json-schema') + 1], '{"type":"object"}');

  const mcp = buildLaunch(
    claudeSpec,
    {
      ...BASE,
      mcpServers: [
        { name: 'db', transport: 'stdio', command: 'pg-mcp', env: [{ name: 'K', value: 'secret' }] },
      ],
    },
    { mcpConfig: '/tmp/mcp.json' },
  ).argv;
  assert.equal(mcp[mcp.indexOf('--mcp-config') + 1], '/tmp/mcp.json');
  assert.ok(!mcp.some((token) => token.includes('secret')), 'credentials never enter the argv');
});

test('capabilities — MCP, fork, schema, effort and commands; no images in `-p` mode', () => {
  const caps = capabilitiesFor(claudeSpec, { selectModel: true });
  assert.equal(caps.mcp, true);
  assert.equal(caps.fork, true);
  assert.equal(caps.structuredOutput, true);
  assert.equal(caps.commands, true);
  assert.equal(caps.effort, true, 'claude has --effort');
  // No image flag in `-p` mode (images need stream-json), so it stays honestly false.
  assert.equal(caps.images, false);
});

test('effort — the declared levels are the documented `--effort` set', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-claude-effort-'));
  const dirijen = await createDirijen({ adapters: [defineExecAdapter(claudeSpec)], stateDir: dir });
  try {
    const info = await dirijen.adapters.get('claude');
    assert.deepEqual(
      info.effort.levels.map((level) => level.id),
      ['low', 'medium', 'high', 'xhigh', 'max'],
      '`claude --help` documents exactly these five levels',
    );
    // And the adapter-level declaration the registry reads agrees.
    assert.deepEqual(
      defineExecAdapter(claudeSpec)
        .effortLevels?.()
        .map((level) => level.id),
      ['low', 'medium', 'high', 'xhigh', 'max'],
    );
  } finally {
    await dirijen.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("permissions — all four canonical modes map onto claude's own", async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-claude-'));
  const dirijen = await createDirijen({ adapters: [defineExecAdapter(claudeSpec)], stateDir: dir });
  try {
    const info = await dirijen.adapters.get('claude');
    assert.deepEqual(
      info.permissions.modes.map((m) => m.id),
      ['ask', 'accept-edits', 'plan', 'bypass'],
    );
  } finally {
    await dirijen.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('conformance — claude documents every flag we emit', (t) => {
  assertFlagsDocumented(
    t,
    claudeSpec,
    'claude',
    ['--help'],
    [
      { name: 'resume', opts: { ...BASE, resume: 'R' } },
      { name: 'fork', opts: { ...BASE, fork: 'R' } },
      { name: 'model', opts: { ...BASE, model: 'm' } },
      { name: 'dirs', opts: { ...BASE, addDirs: ['/tmp'] } },
      { name: 'mode', opts: { ...BASE, permissionMode: 'ask' } },
      { name: 'schema', opts: { ...BASE, outputSchema: { type: 'object' } } },
      { name: 'effort', opts: { ...BASE, effort: 'high' } },
    ],
  );
});
