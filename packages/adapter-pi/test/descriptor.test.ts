import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import { test } from 'node:test';
import { classifyFailureMessage, normalizeToolEvent } from '@dirijen/harness-kit';
import type { AgentEvent } from '@dirijen/protocol/adapter';
import { PI_DESCRIPTOR, PI_RPC_ARGV, piToolFormats, piTools } from '../src/index.ts';

const packageRoot = new URL('../', import.meta.url).pathname;

test('pi manifest, package metadata, and descriptor agree', async () => {
  const manifest = JSON.parse(await readFile(`${packageRoot}dirijen.adapter.json`, 'utf8')) as Record<
    string,
    unknown
  >;
  const pkg = JSON.parse(await readFile(`${packageRoot}package.json`, 'utf8')) as Record<string, unknown>;
  assert.equal(manifest['id'], PI_DESCRIPTOR.id);
  assert.equal(manifest['displayName'], PI_DESCRIPTOR.displayName);
  assert.equal(manifest['description'], PI_DESCRIPTOR.description);
  assert.equal(manifest['homepage'], PI_DESCRIPTOR.homepage);
  assert.equal(manifest['contractVersion'], PI_DESCRIPTOR.contractVersion);
  assert.equal(manifest['entry'], PI_DESCRIPTOR.entry);
  assert.equal(pkg['name'], '@dirijen/adapter-pi');
  assert.deepEqual(PI_RPC_ARGV, [PI_DESCRIPTOR.binary, ...PI_DESCRIPTOR.rpcArgs]);
  const settings = manifest['settingsSchema'] as { properties?: Record<string, unknown> };
  for (const key of ['binary', 'extraArgs', 'env', 'agentDir', 'sessionDir', 'loginProvider']) {
    assert.ok(settings.properties?.[key] !== undefined, `manifest settingsSchema exposes ${key}`);
  }
  await stat(`${packageRoot}assets/icon-light.svg`);
  await stat(`${packageRoot}assets/icon-dark.svg`);
});

test('pi descriptor namespace paths and limits mirror the adapter contract', () => {
  assert.equal(PI_DESCRIPTOR.env.agentDir, 'PI_CODING_AGENT_DIR');
  assert.equal(PI_DESCRIPTOR.env.sessionDir, 'PI_CODING_AGENT_SESSION_DIR');
  assert.equal(PI_DESCRIPTOR.paths.mcpFile, 'mcp.json');
  assert.equal(PI_DESCRIPTOR.paths.trustFile, 'trust.json');
  assert.equal(PI_DESCRIPTOR.paths.authFile, 'auth.json');
  assert.equal(PI_DESCRIPTOR.limits.headerSniffBytes, 32);
  assert.equal(PI_DESCRIPTOR.limits.maxInlineDataTextBytes, 65_536);
  assert.equal(PI_DESCRIPTOR.timeouts.versionProbeMs, 5_000);
  assert.equal(classifyFailureMessage('429 rate limit'), 'rate_limit');
});

test('pi tool formats preserve payload behavior with adapter-owned aliases', () => {
  assert.equal(piTools.formats, piToolFormats);
  const legacyPiTools = { classify: piTools.classify };
  const events: AgentEvent[] = [
    {
      type: 'tool.call',
      id: 'edit-1',
      name: 'edit',
      kind: 'edit',
      input: { path: '/workspace/a.ts', oldText: 'one', newText: 'two' },
    },
    {
      type: 'tool.call',
      id: 'write-1',
      name: 'write',
      kind: 'edit',
      input: { path: '/workspace/b.ts', content: 'hello\nworld' },
    },
    {
      type: 'tool.call',
      id: 'grep-1',
      name: 'grep',
      kind: 'search',
      input: { pattern: 'needle', path: '/workspace/src', glob: '*.ts' },
    },
    {
      type: 'tool.call',
      id: 'ls-1',
      name: 'ls',
      kind: 'read',
      input: { path: '/workspace' },
    },
    {
      type: 'tool.call',
      id: 'bash-1',
      name: 'bash',
      kind: 'execute',
      input: { command: 'ls -la', cwd: '/workspace' },
    },
  ];

  for (const [index, event] of events.entries()) {
    assert.deepEqual(
      normalizeToolEvent(event, piTools),
      normalizeToolEvent(event, legacyPiTools),
      `pi format parity for #${index}`,
    );
  }

  const edit = normalizeToolEvent(events[0]!, piTools);
  assert.equal(edit.type === 'tool.call' ? edit.activity?.changes?.[0]?.path : undefined, '/workspace/a.ts');
  const write = normalizeToolEvent(events[1]!, piTools);
  assert.equal(write.type === 'tool.call' ? write.activity?.changes?.[0]?.change : undefined, 'create');
  const grep = normalizeToolEvent(events[2]!, piTools);
  assert.deepEqual(grep.type === 'tool.call' ? grep.activity?.subject : undefined, {
    type: 'search',
    query: 'needle',
    path: '/workspace/src',
    glob: '*.ts',
  });
});
