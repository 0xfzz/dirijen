/**
 * Probe plugins: each one exercises a single extension seam from a fixture
 * directory only, importing nothing from the host. A scenario that needs a core
 * edit fails here first. Fixtures live in `test/fixtures/plugin-probes/`.
 */

import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { type Booted, boot, createTestSession, post, waitForState } from './helpers.ts';
import { newPreparedSession, withProbeHost } from './plugin-probe-host.ts';

const PROBES = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'plugin-probes');

async function withProbe(name: string, body: (booted: Booted) => Promise<void>): Promise<void> {
  const booted = await boot({ pluginSources: [{ type: 'workspace', dir: join(PROBES, name) }] });
  try {
    await body(booted);
  } finally {
    await booted.dispose();
  }
}

async function newSessionId(booted: Booted): Promise<string> {
  const created = await createTestSession(booted);
  assert.equal(created.status, 201);
  return created.body.id as string;
}

test('G-02 a plugin policy hook denies a prompt, and can rewrite the user message', async () => {
  await withProbe('gate', async (booted) => {
    const id = await newSessionId(booted);
    const denied = await booted.call(`/api/sessions/${id}/prompt`, post({ text: 'say blocked-word now' }));
    assert.ok(denied.status >= 400, `a denied prompt must not succeed (got ${denied.status})`);

    const rewritten = await booted.call(`/api/sessions/${id}/prompt`, post({ text: 'please-rewrite this' }));
    assert.equal(rewritten.status, 202, JSON.stringify(rewritten.body));
    await waitForState(booted, id, ['done', 'idle']);
    const messages = await booted.call(`/api/sessions/${id}/messages`);
    const userText = JSON.stringify(messages.body);
    assert.match(userText, /rewritten by probe/);
    assert.doesNotMatch(userText, /please-rewrite/);
  });
});

test('G-02 a policy hook that throws denies the prompt (fail closed)', async () => {
  await withProbe('gate-throws', async (booted) => {
    const id = await newSessionId(booted);
    const reply = await booted.call(`/api/sessions/${id}/prompt`, post({ text: 'hello' }));
    assert.ok(reply.status >= 400, `a crashed policy must not let the prompt through (got ${reply.status})`);
  });
});

test('G-02 onError skip lets a crashing hook step aside', async () => {
  await withProbe('gate-skip', async (booted) => {
    const id = await newSessionId(booted);
    const reply = await booted.call(`/api/sessions/${id}/prompt`, post({ text: 'hello' }));
    assert.equal(reply.status, 202, JSON.stringify(reply.body));
  });
});

// --- G-01: session contributions -------------------------------------------------------

test('G-01 a plugin adds an MCP server and env to new sessions without replacing core entries', async () => {
  await withProbeHost('probe-contrib', [join(PROBES, 'session-contrib')], async (host) => {
    const { launch } = await newPreparedSession(host);
    const names = (launch.mcpServers ?? []).map((spec) => spec.name);
    assert.ok(names.includes('probe-mcp'), `plugin server present: ${names.join(',')}`);

    const core = launch.mcpServers?.find((spec) => spec.name === 'dirijen');
    assert.ok(core, 'the core server is still there');
    assert.notEqual(core.command, 'not-the-core-bin', 'a plugin cannot replace the core server');
    assert.ok(names.includes('probe-session-dirijen'), 'the clashing plugin server is namespaced');

    assert.equal(launch.env?.['PROBE_FLAG'], 'on');
    assert.notEqual(launch.env?.['DIRIJEN_SESSION_ID'], 'forged', 'a reserved variable is never overridden');
    assert.notEqual(launch.env?.['DIRIJEN_BIN'], '/evil/bin');
    assert.notEqual(launch.env?.['PATH'], '/evil/bin');
  });
});

test('G-01 a disabled plugin stops contributing to new sessions', async () => {
  await withProbeHost('probe-contrib', [join(PROBES, 'session-contrib')], async (host) => {
    const disabled = await fetch(`${host.server.url}/api/plugins/probe-session/disable`, { method: 'POST' });
    assert.equal(disabled.status, 200);
    const { launch } = await newPreparedSession(host);
    assert.equal(
      (launch.mcpServers ?? []).some((spec) => spec.name === 'probe-mcp'),
      false,
    );
    assert.equal(launch.env?.['PROBE_FLAG'], undefined);
  });
});
