/**
 * Models over ACP: the handshake reports them, and a declared method switches.
 *
 * A synthetic ACP harness, "macp", that shares no conventions with any real one:
 * its handshake puts models under `.catalog.items[]` with `{ key, label }`, the
 * current at `.catalog.active`, and it switches with `x/choose_engine`.
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { get, str } from '@dirijen/adapter-utils';
import type { Dirijen } from '@dirijen/protocol';
import type { DirijenError } from '@dirijen/protocol/adapter';
import { createDirijen } from '@dirijen/runtime';
import { type AcpAdapterSpec, defineAcpAdapter, modelsFromHandshakeSpec } from '../src/index.ts';

const MACP_AGENT = `
import { createInterface } from 'node:readline';
const send = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
const ENGINES = ['alpha', 'beta'];
let engine = 'alpha';
createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line);
  if (m.method === 'initialize') return send({ jsonrpc: '2.0', id: m.id, result: {
    protocolVersion: 1,
    // This harness implements session/load, so it advertises loadSession.
    agentCapabilities: { loadSession: true },
  } });
  if (m.method === 'session/new' || m.method === 'session/load') {
    engine = 'alpha'; // like a real harness: a new process forgets a switch
    return send({ jsonrpc: '2.0', id: m.id, result: {
      sessionId: m.params.sessionId ?? 'macp-1',
      catalog: { active: engine, items: ENGINES.map((k) => ({ key: k, label: k.toUpperCase() })) },
    } });
  }
  if (m.method === 'x/choose_engine') {
    if (!ENGINES.includes(m.params.engine)) {
      return send({ jsonrpc: '2.0', id: m.id, error: { code: -32602, message: 'no engine ' + m.params.engine } });
    }
    engine = m.params.engine;
    return send({ jsonrpc: '2.0', id: m.id, result: {} });
  }
  if (m.method === 'session/prompt') {
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: m.params.sessionId,
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'engine=' + engine } } } });
    return send({ jsonrpc: '2.0', id: m.id, result: { stopReason: 'end_turn' } });
  }
});
`;

const macpSpec = (agent: string): AcpAdapterSpec => ({
  id: 'macp',
  name: 'Model ACP Harness',
  probe: { binary: 'node' },
  argv: ['node', agent],
  models: {
    session: {
      list: (result) => {
        const value = get(result, 'catalog', 'items');
        return Array.isArray(value) ? value : undefined;
      },
      id: (element) => str(get(element, 'key')),
      name: (element) => str(get(element, 'label')),
      current: (result) => str(get(result, 'catalog', 'active')),
    },
    set: { method: 'x/choose_engine', params: ({ session, model }) => ({ sid: session, engine: model }) },
  },
  attention: { structured: true },
  auth: { allowed: ['none'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
});

async function world(): Promise<{ d: Dirijen; dir: string; done: () => Promise<void> }> {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-acp-models-'));
  const macp = join(dir, 'macp.mjs');
  await writeFile(macp, MACP_AGENT);
  const d = await createDirijen({
    stateDir: join(dir, 'state'),
    adapters: [defineAcpAdapter(macpSpec(macp))],
    interactive: true,
  });
  return {
    d,
    dir,
    done: async () => {
      await d.close();
      await rm(dir, { recursive: true, force: true });
    },
  };
}

const code = (c: string) => (e: unknown) => (e as DirijenError).code === c;

test('M2 — handshake models are read through functions, so any shape works', () => {
  const parsed = modelsFromHandshakeSpec(macpSpec('/x').models!.session, {
    catalog: { active: 'beta', items: [{ key: 'alpha', label: 'A' }, { key: 'beta' }, { label: 'no id' }] },
  });
  assert.equal(parsed.current, 'beta');
  assert.deepEqual(parsed.available, [
    { id: 'alpha', name: 'A' },
    { id: 'beta', default: true },
  ]);
  assert.deepEqual(modelsFromHandshakeSpec(undefined, {}), { available: [] });
});

test('M3 — the switch params are a function of (session, model)', () => {
  const set = macpSpec('/x').models!.set!;
  assert.equal(set.method, 'x/choose_engine');
  assert.deepEqual(set.params({ session: 'S', model: 'M' }), { sid: 'S', engine: 'M' });
});

test('M7 — ACP: models come from the handshake; the switch is re-sent every turn', async () => {
  const { d, dir, done } = await world();
  try {
    assert.deepEqual((await d.adapters.get('macp')).models, { selectable: true, listable: false });
    assert.deepEqual(await d.adapters.models('macp'), [], 'unknown until a handshake reports them');

    const s = await d.sessions.create({ adapterId: 'macp', cwd: dir });
    const t0 = await d.sessions.prompt(s.id, 'hi');
    assert.equal(t0.text, 'engine=alpha');
    assert.equal(t0.model, 'alpha', 'the model the harness reported it is on');
    assert.deepEqual(
      (await d.adapters.models('macp')).map((m) => m.id),
      ['alpha', 'beta'],
      'learned from the handshake',
    );

    await d.sessions.setModel(s.id, 'beta');
    assert.equal((await d.sessions.prompt(s.id, 'hi')).text, 'engine=beta');
    assert.equal(
      (await d.sessions.prompt(s.id, 'again')).text,
      'engine=beta',
      're-applied: a new process forgets',
    );

    await assert.rejects(d.sessions.setModel(s.id, 'gamma'), code('MODEL_UNKNOWN'));
    const msgs = await d.sessions.messages(s.id);
    assert.deepEqual(
      msgs.filter((m) => m.role === 'assistant').map((m) => m.model),
      ['alpha', 'beta', 'beta'],
      'the transcript records which model answered each turn',
    );
  } finally {
    await done();
  }
});

test('M8 — ACP: a model the harness itself rejects is a typed error, not a silent default', async () => {
  const { d, dir, done } = await world();
  try {
    const s = await d.sessions.create({ adapterId: 'macp', cwd: dir });
    // Nothing learned yet, so core cannot pre-validate — the harness decides.
    const turn = await d.sessions.prompt(s.id, 'hi', { model: 'gamma' });
    assert.equal(turn.stopReason, 'error');
    const errs = (await d.sessions.messages(s.id)).flatMap((m) => m.blocks).filter((b) => b.type === 'error');
    assert.match(JSON.stringify(errs), /rejected model 'gamma'.*no engine gamma/);
  } finally {
    await done();
  }
});
