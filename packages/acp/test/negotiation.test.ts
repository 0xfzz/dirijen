/**
 * ACP negotiation: the agent's own answer is the only honest source of what it
 * supports, and what it does not advertise is REFUSED, not merely reported.
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { test } from 'node:test';
import { createDirijen, type Dirijen } from '@dirijen/core';
import {
  type AcpAdapterSpec,
  acpCapabilities,
  defineAcpAdapter,
  modesFromSession,
  negotiatedCapabilities,
} from '../src/index.ts';

/** A minimal ACP agent that advertises nothing beyond protocolVersion. */
const BARE_ACP = `
import { createInterface } from 'node:readline';
const send = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line);
  if (m.method === 'initialize') return send({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: 1 } });
  if (m.method === 'session/new') return send({ jsonrpc: '2.0', id: m.id, result: { sessionId: 'n1' } });
  if (m.method === 'session/prompt') return send({ jsonrpc: '2.0', id: m.id, result: { stopReason: 'end_turn' } });
});
`;

async function bootAcp(t: TestContext, agentSource: string): Promise<{ dirijen: Dirijen; dir: string }> {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-conf-'));
  const agent = join(dir, 'agent.mjs');
  await writeFile(agent, agentSource);
  const spec: AcpAdapterSpec = {
    id: 'bare',
    name: 'Bare ACP',
    probe: { binary: 'node' },
    argv: ['node', agent],
    auth: { allowed: ['none'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
    resumeArgv: (id) => ['node', agent, '--resume', id],
    attention: { structured: false, onNoAnswer: 'deny' },
  };
  const dirijen = await createDirijen({ stateDir: dir, adapters: [defineAcpAdapter(spec)] });
  t.after(async () => {
    await dirijen.close();
    await rm(dir, { recursive: true, force: true });
  });
  return { dirijen, dir };
}

test('acp — an omitted capability means unsupported, per the spec', () => {
  const none = negotiatedCapabilities({ protocolVersion: 1 });
  assert.deepEqual(none, {
    loadSession: false,
    canResume: false,
    canClose: false,
    promptImage: false,
    mcpHttp: false,
    mcpSse: false,
  });

  // The shape agy 1.5.19 really sends (from the recorded fixture).
  const agy = negotiatedCapabilities({
    protocolVersion: 1,
    agentCapabilities: {
      loadSession: true,
      promptCapabilities: { image: true, audio: false, embeddedContext: true },
      sessionCapabilities: { resume: {}, close: {}, load: {}, list: {} },
    },
  });
  assert.equal(agy.loadSession, true);
  assert.equal(agy.canResume, true);
  assert.equal(agy.canClose, true);
  assert.equal(agy.promptImage, true);
  // agy sends NO mcpCapabilities, so HTTP/SSE MCP must be refused for it.
  assert.equal(agy.mcpHttp, false);
  assert.equal(agy.mcpSse, false);
});

test("acp — the agent's own mode ids are what we read", () => {
  const modes = modesFromSession({
    currentModeId: 'default',
    availableModes: [
      { id: 'default', name: 'Default', description: 'Ask before edits.' },
      { id: 'accept-edits', name: 'Accept edits' },
      { id: 'auto', name: 'Auto', description: 'Approve safe commands.' },
      { id: 'plan', name: 'Plan' },
    ],
  });
  assert.deepEqual(
    modes.map((m) => m.id),
    ['default', 'accept-edits', 'auto', 'plan'],
  );
  assert.equal(modes[0]?.detail, 'Ask before edits.');
  assert.deepEqual(modesFromSession(undefined), []);
});

test('acp — resuming is refused when the agent advertises no way to resume', async (t) => {
  const { dirijen, dir } = await bootAcp(t, BARE_ACP);
  const s = await dirijen.sessions.create({ adapterId: 'bare', cwd: dir, onNoAnswer: 'deny' });
  await dirijen.sessions.prompt(s.id, 'first'); // establishes a nativeId, and a live process

  // A live process serves the next turn without resuming. Closing it forces the reopen.
  await dirijen.sessions.resume(s.id);
  const turn = await dirijen.sessions.prompt(s.id, 'second'); // this one must resume
  assert.equal(turn.stopReason, 'error');
  const session = await dirijen.sessions.get(s.id);
  assert.match(String(session.error), /resume|loadSession/i);
});

test('acp — an inline image is refused when the agent cannot take one', async (t) => {
  const { dirijen, dir } = await bootAcp(t, BARE_ACP);
  const s = await dirijen.sessions.create({ adapterId: 'bare', cwd: dir, onNoAnswer: 'deny' });
  await dirijen.sessions.prompt(s.id, 'hi', {
    attachments: [{ uri: 'data:image/png;base64,AAAA', mediaType: 'image/png' }],
  });
  assert.match(String((await dirijen.sessions.get(s.id)).error), /inline image/i);
});

test('acp — an http MCP server is refused when the agent only guarantees stdio', async (t) => {
  const { dirijen, dir } = await bootAcp(t, BARE_ACP);
  const s = await dirijen.sessions.create({
    adapterId: 'bare',
    cwd: dir,
    onNoAnswer: 'deny',
    mcpServers: [{ name: 'remote', transport: 'http', url: 'https://example.com/mcp' }],
  });
  await dirijen.sessions.prompt(s.id, 'hi');
  assert.match(String((await dirijen.sessions.get(s.id)).error), /MCP over 'http'/i);
});

test('capabilities — ACP delivers MCP, images, commands and cancel natively; fork only by extension', () => {
  const base: AcpAdapterSpec = {
    id: 'bare',
    name: 'Bare ACP',
    probe: { binary: 'node' },
    argv: ['node', 'agent.mjs'],
    auth: { allowed: ['none'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
    resumeArgv: (id) => ['node', 'agent.mjs', '--resume', id],
    attention: { structured: false, onNoAnswer: 'deny' },
  };
  const caps = acpCapabilities(base);
  assert.equal(caps.mcp, true);
  assert.equal(caps.images, true);
  assert.equal(caps.commands, true);
  assert.equal(caps.cancel, true, 'an ACP agent honours session/cancel unless it opts out');
  assert.equal(caps.fork, false, 'ACP v1 defines no session/fork');
  assert.equal(caps.modes, false, 'no mode flag and no set method');

  assert.equal(acpCapabilities({ ...base, cancel: false }).cancel, false);
  const forking = acpCapabilities({ ...base, fork: { method: 'session/fork', params: () => ({}) } });
  assert.equal(forking.fork, true, 'declared by the spec, not assumed by protocol');
  const moding = acpCapabilities({
    ...base,
    modes: { set: { method: 'session/set_mode', params: () => ({}) } },
  });
  assert.equal(moding.modes, true, 'a declared set method delivers modes');
});
