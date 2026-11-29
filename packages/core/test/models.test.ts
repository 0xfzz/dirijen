/**
 * Model selection — listing, validating, switching, recording — after the switch
 * to TypeScript specs.
 *
 * A synthetic harness that shares no conventions with any real one:
 *
 *   "mexec"  — exec. Selects with `--engine <id>`, lists with `catalog --plain`,
 *              printing `* id :: name` lines amid noise.
 *   "nolist" — the same, with no way to list.
 *
 * Models reported in-band (an ACP handshake) are `@dirijen/acp`'s tests; a real
 * harness's model list is its wrapper's.
 */

import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createDirijen, type Dirijen } from '@dirijen/core';
import { defineAdapter } from '@dirijen/core/adapter';
import type { Model } from '../src/contract/adapter.ts';
import type { ExecAdapterSpec } from '../src/contract/adapter-spec.ts';
import type { DirijenError } from '../src/core/errors.ts';
import { str } from '../src/data/get.ts';

// --- synthetic exec harness -------------------------------------------------

const MEXEC_AGENT = `
const args = process.argv.slice(2);
if (args[0] === 'catalog') {
  process.stdout.write('Loading catalog...\\n* swift-1 :: Swift One\\n* deep-2 :: Deep Two\\n\\n(2 engines)\\n');
  process.exit(0);
}
const i = args.indexOf('--engine');
const engine = i >= 0 ? args[i + 1] : 'factory-default';
let input = '';
process.stdin.on('data', (c) => (input += c));
process.stdin.on('end', () => {
  const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
  out({ t: 'hello', sid: 'mx-1', engine });
  out({ t: 'say', text: 'engine=' + engine });
  out({ t: 'bye' });
});
`;

/** `* id :: name` lines amid noise — the parser is now just a function. */
const parseCatalog = (stdout: string): Model[] =>
  stdout
    .split(/\r?\n/)
    .map((line) => /^\* (\S+) :: (.+)$/.exec(line))
    .filter((m): m is RegExpExecArray => m !== null)
    .map((m) => ({ id: (m[1] as string).trim(), name: (m[2] as string).trim() }));

const mexecSpec = (agent: string): ExecAdapterSpec => ({
  id: 'mexec',
  name: 'Model Exec Harness',
  probe: { binary: 'node' },
  launch: { argv: ['node', agent], prompt: { via: 'stdin' }, model: { flag: '--engine' } },
  rules: [
    {
      event: 'session.started',
      when: (l) => l.t === 'hello',
      set: { sessionId: (l) => str(l.sid), model: (l) => str(l.engine) },
    },
    { event: 'text.delta', when: (l) => l.t === 'say', set: { text: (l) => str(l.text) } },
    { event: 'turn.completed', when: (l) => l.t === 'bye', set: { stopReason: () => 'end_turn' } },
  ],
  models: { list: { args: [agent, 'catalog', '--plain'], parse: parseCatalog } },
  attention: { structured: false, onNoAnswer: 'deny' },
  auth: { allowed: ['none'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
  resumeArgv: (id) => ['node', agent, '--continue', id],
});

/** The same harness with no list command: its models are unknown, not none. */
const nolistSpec = (agent: string): ExecAdapterSpec => {
  const { models: _models, ...rest } = mexecSpec(agent);
  return { ...rest, id: 'nolist', name: 'No-list Exec Harness' };
};

/**
 * Models that are documented rather than enumerable: no command prints them, so
 * the wrapper states them (`models.known`).
 */
const statedSpec = (agent: string): ExecAdapterSpec => ({
  ...mexecSpec(agent),
  id: 'stated',
  name: 'Stated Catalogue Harness',
  models: {
    known: [
      { id: 'opus', name: 'alias for the latest model' },
      { id: 'sonnet', name: 'alias for the latest model' },
      { id: 'sonnet', name: 'a repeat must not survive' },
    ],
  },
});

async function world(): Promise<{ d: Dirijen; dir: string; done: () => Promise<void> }> {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-models-'));
  const mexec = join(dir, 'mexec.mjs');
  await writeFile(mexec, MEXEC_AGENT);
  const d = await createDirijen({
    stateDir: join(dir, 'state'),
    adapterSpecs: [mexecSpec(mexec), nolistSpec(mexec), statedSpec(mexec)],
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

// --- pure data --------------------------------------------------------------

test('M1 — a list command is parsed by the spec, not by a regex option', () => {
  const spec = mexecSpec('/x').models!.list!;
  // The spec owns the format; core owns dedupe (see M5, where a real list is read).
  assert.deepEqual(spec.parse('Loading...\n* a :: A\n* b :: B\n\n(2)\n'), [
    { id: 'a', name: 'A' },
    { id: 'b', name: 'B' },
  ]);
});

test('M4 — no list means "unknown", not "none": selection is still allowed', async () => {
  const { d, dir, done } = await world();
  try {
    // nolist declares no list command: nothing is known, and that must not
    // block a selection — the harness is the judge of an id we cannot check.
    assert.deepEqual(await d.adapters.models('nolist'), []);
    const s = await d.sessions.create({
      adapterId: 'nolist',
      cwd: dir,
      model: 'anything-1',
      onNoAnswer: 'deny',
    });
    assert.equal((await d.sessions.prompt(s.id, 'hi')).text, 'engine=anything-1');
  } finally {
    await done();
  }
});

test('M4b — a stated catalogue is listable without a command to run', async () => {
  const { d, done } = await world();
  try {
    // The harness publishes its models as documentation, not as output: nothing
    // is spawned, yet the picker has something to offer.
    assert.deepEqual((await d.adapters.get('stated')).models, { selectable: true, listable: true });
    assert.deepEqual(await d.adapters.models('stated'), [
      { id: 'opus', name: 'alias for the latest model' },
      { id: 'sonnet', name: 'alias for the latest model' },
    ]);
  } finally {
    await done();
  }
});

test('M4c — an empty stated catalogue is still "unknown": nothing is promised', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-models-'));
  const empty: ExecAdapterSpec = { ...nolistSpec('node'), id: 'empty', models: { known: [] } };
  const d = await createDirijen({ stateDir: join(dir, 's'), adapterSpecs: [empty] });
  try {
    // `[]` is not a catalogue: reporting listable would promise a picker that
    // can never be filled.
    assert.deepEqual((await d.adapters.get('empty')).models, { selectable: true, listable: false });
    assert.deepEqual(await d.adapters.models('empty'), []);
  } finally {
    await d.close();
    await rm(dir, { recursive: true, force: true });
  }
});

// --- exec transport ---------------------------------------------------------

test('M5 — exec: list via the spec, select via the declared flag', async () => {
  const { d, dir, done } = await world();
  try {
    assert.deepEqual((await d.adapters.get('mexec')).models, { selectable: true, listable: true });
    assert.deepEqual(await d.adapters.models('mexec'), [
      { id: 'swift-1', name: 'Swift One' },
      { id: 'deep-2', name: 'Deep Two' },
    ]);

    const s = await d.sessions.create({ adapterId: 'mexec', cwd: dir, onNoAnswer: 'deny' });
    assert.equal(
      (await d.sessions.prompt(s.id, 'hi')).text,
      'engine=factory-default',
      'no model = the harness default',
    );

    await d.sessions.setModel(s.id, 'deep-2');
    const t1 = await d.sessions.prompt(s.id, 'hi');
    assert.equal(t1.text, 'engine=deep-2');
    assert.equal(t1.model, 'deep-2');
    assert.equal((await d.sessions.get(s.id)).activeModel, 'deep-2', 'reported by the harness');

    const t2 = await d.sessions.prompt(s.id, 'hi', { model: 'swift-1' });
    assert.equal(t2.text, 'engine=swift-1', 'a per-turn override applies to that turn');
    assert.equal((await d.sessions.get(s.id)).model, 'deep-2', '...and does not change the selection');

    await d.sessions.setModel(s.id, null);
    assert.equal((await d.sessions.get(s.id)).model, undefined);
    assert.equal((await d.sessions.prompt(s.id, 'hi')).text, 'engine=factory-default');
  } finally {
    await done();
  }
});

test('M6 — an unknown model is refused before anything runs, with suggestions', async () => {
  const { d, dir, done } = await world();
  try {
    const s = await d.sessions.create({ adapterId: 'mexec', cwd: dir, onNoAnswer: 'deny' });
    await assert.rejects(d.sessions.setModel(s.id, 'deep'), (e: unknown) => {
      assert.equal((e as DirijenError).code, 'MODEL_UNKNOWN');
      assert.match(String((e as DirijenError).hint), /deep-2/);
      return true;
    });
    await assert.rejects(d.sessions.prompt(s.id, 'hi', { model: 'nope' }), code('MODEL_UNKNOWN'));
    const after = await d.sessions.get(s.id);
    assert.equal(after.model, undefined);
    assert.equal(after.state, 'idle', 'a refused model never half-starts a turn');
  } finally {
    await done();
  }
});

// --- ACP transport ----------------------------------------------------------

test('M9 — an adapter with no declared way to select refuses a model instead of ignoring it', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-models-'));
  const fixed = defineAdapter({
    id: 'fixed',
    name: 'Fixed Model',
    auth: { allowed: ['none'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
    capabilities: { selectModel: false },
    probe: async () => ({ installed: true, binary: 'x', version: '1', auth: { state: 'unknown' } }),
    async *run() {
      yield { type: 'turn.completed', stopReason: 'end_turn' };
    },
    resumeArgv: () => ['fixed'],
  });
  const d = await createDirijen({ adapters: [fixed], stateDir: join(dir, 's') });
  try {
    assert.deepEqual((await d.adapters.get('fixed')).models, { selectable: false, listable: false });
    await assert.rejects(
      d.sessions.create({ adapterId: 'fixed', cwd: dir, model: 'x', onNoAnswer: 'deny' }),
      code('MODEL_UNSUPPORTED'),
    );
    const s = await d.sessions.create({ adapterId: 'fixed', cwd: dir, onNoAnswer: 'deny' });
    await assert.rejects(d.sessions.setModel(s.id, 'x'), code('MODEL_UNSUPPORTED'));
    await assert.rejects(d.sessions.prompt(s.id, 'hi', { model: 'x' }), code('MODEL_UNSUPPORTED'));
  } finally {
    await d.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('M10 — the model selection survives a restart; the change is in the event log', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-models-'));
  const agent = join(dir, 'mexec.mjs');
  await writeFile(agent, MEXEC_AGENT);
  const opts = { stateDir: join(dir, 'state'), adapterSpecs: [mexecSpec(agent)] };
  try {
    const a = await createDirijen(opts);
    const s = await a.sessions.create({ adapterId: 'mexec', cwd: dir, onNoAnswer: 'deny' });
    await a.sessions.setModel(s.id, 'swift-1');
    await a.close();

    const log = (await readFile(join(dir, 'state', 'events.ndjson'), 'utf8'))
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as { stream: string; event: { type: string; model?: string } });
    assert.ok(
      log.some(
        (i) => i.stream === 'runtime' && i.event.type === 'session.model' && i.event.model === 'swift-1',
      ),
      'the change is a durable session.model event',
    );

    const b = await createDirijen(opts);
    assert.equal((await b.sessions.get(s.id)).model, 'swift-1');
    assert.equal((await b.sessions.prompt(s.id, 'hi')).text, 'engine=swift-1');
    await b.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
