/**
 * Model selection — listing, validating, switching, recording — directly against
 * `@dirijen/protocol` and `@dirijen/protocol/adapter`.
 */

import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import type { Dirijen, DirijenError } from '@dirijen/protocol';
import { type AgentAdapter, defineAdapter, type Model } from '@dirijen/protocol/adapter';
import { createDirijen, openSqlDatabase } from '@dirijen/runtime';
import { until } from './helpers.ts';

const execFileAsync = promisify(execFile);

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

/** `* id :: name` lines amid noise. */
const parseCatalog = (stdout: string): Model[] =>
  stdout
    .split(/\r?\n/)
    .map((line) => /^\* (\S+) :: (.+)$/.exec(line))
    .filter((m): m is RegExpExecArray => m !== null)
    .map((m) => ({ id: (m[1] as string).trim(), name: (m[2] as string).trim() }));

function makeModelAdapter(
  agent: string,
  opts: { id: string; name: string; models?: () => Promise<Model[]> },
): AgentAdapter {
  return defineAdapter({
    id: opts.id,
    name: opts.name,
    auth: { allowed: ['none'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
    capabilities: { selectModel: true, streaming: true },
    probe: async () => ({ installed: true, binary: 'node', version: '1', auth: { state: 'unknown' } }),
    ...(opts.models ? { models: opts.models } : {}),
    async *run(runOpts) {
      const argv = [agent, ...(runOpts.model ? ['--engine', runOpts.model] : [])];
      const child = spawn(process.execPath, argv, {
        cwd: runOpts.cwd,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      child.stdin.end(runOpts.prompt);

      let out = '';
      for await (const chunk of child.stdout) out += String(chunk);
      for (const line of out.trim().split('\n')) {
        if (!line) continue;
        const msg = JSON.parse(line) as { t: string; sid?: string; engine?: string; text?: string };
        if (msg.t === 'hello') {
          yield {
            type: 'session.started',
            sessionId: String(msg.sid),
            ...(msg.engine !== undefined ? { model: msg.engine } : {}),
          };
        } else if (msg.t === 'say') {
          yield { type: 'text.delta', text: String(msg.text) };
        } else if (msg.t === 'bye') {
          yield { type: 'turn.completed', stopReason: 'end_turn' };
        }
      }
    },
  });
}

const mexecAdapter = (agent: string): AgentAdapter =>
  makeModelAdapter(agent, {
    id: 'mexec',
    name: 'Model Exec Harness',
    models: async () => {
      const { stdout } = await execFileAsync(process.execPath, [agent, 'catalog', '--plain']);
      return parseCatalog(stdout);
    },
  });

const nolistAdapter = (agent: string): AgentAdapter =>
  makeModelAdapter(agent, { id: 'nolist', name: 'No-list Exec Harness' });

const statedAdapter = (agent: string): AgentAdapter =>
  makeModelAdapter(agent, {
    id: 'stated',
    name: 'Stated Catalogue Harness',
    models: async () => [
      { id: 'opus', name: 'alias for the latest model' },
      { id: 'sonnet', name: 'alias for the latest model' },
    ],
  });

async function world(): Promise<{ d: Dirijen; dir: string; done: () => Promise<void> }> {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-models-'));
  const mexec = join(dir, 'mexec.mjs');
  await writeFile(mexec, MEXEC_AGENT);
  const d = await createDirijen({
    stateDir: join(dir, 'state'),
    adapters: [mexecAdapter(mexec), nolistAdapter(mexec), statedAdapter(mexec)],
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

test('M4 — no list means "unknown", not "none": selection is still allowed', async () => {
  const { d, dir, done } = await world();
  try {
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
    assert.deepEqual((await d.adapters.get('stated')).models, { selectable: true, listable: true });
    assert.deepEqual(await d.adapters.models('stated'), [
      { id: 'opus', name: 'alias for the latest model' },
      { id: 'sonnet', name: 'alias for the latest model' },
    ]);
  } finally {
    await done();
  }
});

test('M4c — no model lister means "unknown": listable is false', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-models-'));
  const empty = makeModelAdapter('node', { id: 'empty', name: 'Empty' });
  const d = await createDirijen({ stateDir: join(dir, 's'), adapters: [empty] });
  try {
    assert.deepEqual((await d.adapters.get('empty')).models, { selectable: true, listable: false });
    assert.deepEqual(await d.adapters.models('empty'), []);
  } finally {
    await d.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('M5 — select, override per turn, and clear back to default', async () => {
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

test('M6 — an unknown model is refused before anything runs', async () => {
  const { d, dir, done } = await world();
  try {
    const s = await d.sessions.create({ adapterId: 'mexec', cwd: dir, onNoAnswer: 'deny' });
    await assert.rejects(d.sessions.setModel(s.id, 'deep'), code('MODEL_UNKNOWN'));
    await assert.rejects(d.sessions.prompt(s.id, 'hi', { model: 'nope' }), code('MODEL_UNKNOWN'));
    const after = await d.sessions.get(s.id);
    assert.equal(after.model, undefined);
    assert.equal(after.state, 'idle', 'a refused model never half-starts a turn');
  } finally {
    await done();
  }
});

test('M11 — a prompt suspended on model validation cannot start a second overlapping turn', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-models-race-'));
  let modelsStarted: (() => void) | undefined;
  let releaseModels: (() => void) | undefined;
  let releaseTurn: (() => void) | undefined;
  const modelsStartedPromise = new Promise<void>((resolve) => {
    modelsStarted = resolve;
  });
  const modelsGate = new Promise<void>((resolve) => {
    releaseModels = resolve;
  });
  const turnGate = new Promise<void>((resolve) => {
    releaseTurn = resolve;
  });
  const raceAdapter = defineAdapter({
    id: 'race',
    name: 'Race Harness',
    auth: { allowed: ['none'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
    capabilities: { streaming: true, selectModel: true },
    probe: async () => ({
      installed: true,
      binary: 'node',
      version: process.version.slice(1),
      auth: { state: 'unknown' },
    }),
    models: async () => {
      modelsStarted?.();
      await modelsGate;
      return [{ id: 'm1', name: 'Model One' }];
    },
    async *run(runOpts) {
      yield { type: 'session.started', sessionId: 'race-session' };
      if (runOpts.prompt === 'second') await turnGate;
      yield { type: 'text.delta', text: `echo:${runOpts.prompt}` };
      yield { type: 'turn.completed', stopReason: 'end_turn' };
    },
  });
  const d = await createDirijen({
    stateDir: join(dir, 'state'),
    adapters: [raceAdapter],
    interactive: true,
  });
  try {
    const s = await d.sessions.create({ adapterId: 'race', cwd: dir, onNoAnswer: 'deny' });
    const first = d.sessions.prompt(s.id, 'first', { model: 'm1' });
    await modelsStartedPromise;
    const second = await d.sessions.prompt(s.id, 'second', { await: false });
    assert.equal(second.completedAt, null);
    releaseModels?.();
    await assert.rejects(first, code('INVALID_STATE'));
    const submitted = await d.events.history({
      sessionId: s.id,
      types: ['prompt.submitted'],
    });
    assert.equal(submitted.length, 1, 'the suspended prompt must not publish a second turn');
    assert.equal((await d.sessions.get(s.id)).state, 'working');
    releaseTurn?.();
    await until(async () => (await d.sessions.get(s.id)).state === 'idle', {
      label: 'second turn to settle',
    });
  } finally {
    releaseModels?.();
    releaseTurn?.();
    await d.close();
    await rm(dir, { recursive: true, force: true });
  }
});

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
  const opts = { stateDir: join(dir, 'state'), adapters: [mexecAdapter(agent)] };
  try {
    const a = await createDirijen(opts);
    const s = await a.sessions.create({ adapterId: 'mexec', cwd: dir, onNoAnswer: 'deny' });
    await a.sessions.setModel(s.id, 'swift-1');
    await a.close();

    const db = openSqlDatabase(join(dir, 'state', 'dirijen.db'), { readonly: true });
    const rows = db.prepare('SELECT data_json FROM core_events ORDER BY seq ASC').all() as Array<{
      data_json: string;
    }>;
    db.close();
    const log = rows.map(
      (r) => JSON.parse(r.data_json) as { stream: string; event: { type: string; model?: string } },
    );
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
