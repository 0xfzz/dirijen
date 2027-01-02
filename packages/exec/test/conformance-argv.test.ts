/**
 * Conformance — the argv core's exec builder emits has the shapes real CLIs use.
 *
 * This file exists because of a specific class of bug: **specs tested against
 * themselves**. A fork spec of `{ flag: '--fork-session' }` passed its own test
 * while the real CLI needed `--resume <id> --fork-session`, so the id was handed
 * to the prompt and no fork ever happened.
 *
 * Here core proves the SHAPES with synthetic specs. Whether a particular harness
 * still accepts the flags its wrapper emits (its own `--help`) is that wrapper's
 * test, in its own package.
 */

import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { Dirijen } from '@dirijen/protocol';
import type { RunOptions } from '@dirijen/protocol/adapter';
import { createDirijen } from '@dirijen/runtime';
import {
  attachmentPaths,
  buildLaunch,
  capabilitiesFor,
  defineExecAdapter,
  type ExecAdapterSpec,
} from '../src/index.ts';

const FAKE_AGENT = fileURLToPath(new URL('./harness/fake-agent.mjs', import.meta.url));

const BASE: RunOptions = {
  sessionId: 's',
  cwd: '/tmp',
  prompt: 'hi',
  attention: { canAsk: false, interactive: false, onNoAnswer: 'deny' },
};

// --- 1. shape: the branch flag never swallows the id -------------------------

/** A synthetic exec spec: only `launch` matters to `buildLaunch`. */
const launchSpec = (launch: ExecAdapterSpec['launch']): ExecAdapterSpec => ({
  id: 'shape',
  name: 'Shape',
  probe: { binary: 'node' },
  launch,
  rules: [],
  attention: { structured: false, onNoAnswer: 'deny' },
  auth: { allowed: ['none'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
});

/** `--resume <id> --fork-session`: an on/off switch next to the resume. */
const SWITCH = launchSpec({
  argv: ['tool', '-p'],
  prompt: { via: 'stdin' },
  resume: { flag: '--resume' },
  fork: { flag: '--fork-session', bare: true },
  mcpConfig: { flag: '--mcp-config', file: 'json' },
});
/** `--session <id> --fork`: the same idea through a differently named flag. */
const SESSION = launchSpec({
  argv: ['tool', 'run'],
  resume: { flag: '--session' },
  fork: { flag: '--fork', bare: true },
});
/** `tool fork <id>`: a subcommand that takes the id itself. */
const SUBCOMMAND = launchSpec({
  argv: ['tool', 'exec'],
  resume: { value: 'resume' },
  fork: { value: 'fork' },
});

test('argv — a bare fork flag leaves the id to `resume`, never to the prompt', () => {
  const sw = buildLaunch(SWITCH, { ...BASE, fork: 'PARENT' }).argv;
  const resumeAt = sw.indexOf('--resume');
  const forkAt = sw.indexOf('--fork-session');
  assert.equal(sw[resumeAt + 1], 'PARENT', 'the id is the value of --resume');
  assert.ok(forkAt > resumeAt, 'the switch follows the resume it modifies');
  // The regression itself: the id must never be the VALUE of the switch, which is
  // exactly what `{ flag: '--fork-session' }` did (it ate the id).
  assert.equal(forkAt, sw.length - 1, 'the switch is last, so it can take no value');

  const session = buildLaunch(SESSION, { ...BASE, fork: 'PARENT' }).argv;
  assert.ok(session.includes('--session') && session.includes('--fork'));
  assert.equal(session[session.indexOf('--session') + 1], 'PARENT', 'the id is the value of --session');
  assert.notEqual(session[session.indexOf('--fork') + 1], 'PARENT', '--fork takes no value');

  const sub = buildLaunch(SUBCOMMAND, { ...BASE, fork: 'PARENT' }).argv;
  assert.equal(sub[sub.indexOf('fork') + 1], 'PARENT', 'tool exec fork <id>');
});

test('argv — a plain resume is unaffected by the fork rework', () => {
  assert.equal(buildLaunch(SWITCH, { ...BASE, resume: 'R' }).argv.at(-1), 'R');
  assert.ok(!buildLaunch(SWITCH, { ...BASE, resume: 'R' }).argv.includes('--fork-session'));
  assert.ok(!buildLaunch(SESSION, { ...BASE, resume: 'R' }).argv.includes('--fork'));
});

// --- 2. shape: a payload flag takes a file or inline JSON, per its CLI -------

test('argv — MCP credentials never enter the argv', () => {
  // `--mcp-config` is declared `file: 'json'`, so the payload is staged and only
  // its path is passed. Otherwise the server's env (API keys) would be visible in
  // `ps` and in process accounting.
  const argv = buildLaunch(
    SWITCH,
    {
      ...BASE,
      mcpServers: [
        {
          name: 'db',
          transport: 'stdio',
          command: 'pg-mcp',
          env: [{ name: 'PGPASSWORD', value: 'hunter2' }],
        },
      ],
    },
    { mcpConfig: '/tmp/mcp.json' },
  ).argv;
  assert.equal(argv[argv.indexOf('--mcp-config') + 1], '/tmp/mcp.json');
  assert.ok(!argv.some((token) => token.includes('hunter2')), 'the secret is not in the argv');
});

// --- 3. shape: attachments become paths, or are refused ----------------------

test('argv — attachments are unwrapped to paths, and inline data is refused', () => {
  assert.deepEqual(attachmentPaths([{ uri: 'file:///tmp/a%20b.png' }]), ['/tmp/a b.png']);
  assert.deepEqual(attachmentPaths([{ uri: '/tmp/c.png' }]), ['/tmp/c.png']);
  // A CLI flag takes a file. Handing it a data: URL produced a confusing
  // "no such file" from the harness instead of naming the real problem.
  assert.throws(() => attachmentPaths([{ uri: 'data:image/png;base64,AAAA' }]), /expects a file path/);
});

// --- 4. capabilities tell the truth ------------------------------------------

test('capabilities — fork/modes/effort are true only where something delivers them', () => {
  const full = capabilitiesFor(
    launchSpec({
      argv: ['tool'],
      effort: { flag: '--effort' },
      fork: { flag: '--fork', bare: true },
      permissionMode: { flag: '--mode' },
    }),
    { selectModel: true },
  );
  assert.equal(full.effort, true, 'an effort flag delivers effort');
  assert.equal(full.fork, true, 'a fork flag delivers fork');
  assert.equal(full.modes, true, 'a mode flag delivers modes');

  const bare = capabilitiesFor(launchSpec({ argv: ['tool'] }), { selectModel: true });
  assert.equal(bare.effort, false, 'nothing delivers effort, so it is not claimed');
  assert.equal(bare.fork, false);
  assert.equal(bare.modes, false, 'no mode flag at all');
  assert.equal(bare.cancel, false, 'an exec harness has no cancel request');

  const viaPermissions = capabilitiesFor(
    { ...launchSpec({ argv: ['tool'] }), permissions: { flag: '--sandbox', modes: { ask: 'ro' } } },
    { selectModel: true },
  );
  assert.equal(viaPermissions.modes, true, 'a standalone permissions.flag delivers modes');
});

test('capabilities — a mode map with no way to deliver it is not claimed', () => {
  // `permissions.modes` alone describes a vocabulary; it does not deliver one.
  // Keying `modes` off the map would let `setMode` refuse a mode the spec "offers".
  const execNoFlag = capabilitiesFor({ permissions: { modes: { ask: 'default' } } }, { selectModel: false });
  assert.equal(execNoFlag.modes, false, 'no launch flag and no permissions.flag');

  const execWithFlag = capabilitiesFor(
    { launch: { argv: ['x'] }, permissions: { flag: '--mode', modes: { ask: 'default' } } },
    { selectModel: false },
  );
  assert.equal(execWithFlag.modes, true, 'permissions.flag is what makes it real');
});

// --- 8. session-level: the fixes that live in core --------------------------

/** An exec spec whose mode map is real, so `setMode` has something to validate. */
const forkySpec = (): ExecAdapterSpec => ({
  id: 'forky',
  name: 'Forky',
  probe: { binary: 'node' },
  launch: {
    argv: ['node', FAKE_AGENT],
    prompt: { flag: '--prompt' },
    resume: { flag: '--resume' },
    model: { flag: '--model' },
    permissionMode: { flag: '--mode' },
    fork: { flag: '--fork', bare: true },
  },
  rules: [
    {
      event: 'session.started',
      when: (l: Record<string, unknown>) => l['type'] === 'system' && l['subtype'] === 'init',
      set: { sessionId: (l: Record<string, unknown>) => l['session_id'] as string },
    },
    {
      event: 'turn.completed',
      when: (l: Record<string, unknown>) => l['type'] === 'result',
      set: { stopReason: () => 'end_turn' },
    },
  ],
  permissions: { flag: '--mode', modes: { ask: 'ask', bypass: 'yolo' } },
  attention: { structured: false, onNoAnswer: 'deny' },
  auth: { allowed: ['none'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
});

async function bootForky(t: TestContext): Promise<{ dirijen: Dirijen; dir: string }> {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-fork-'));
  const dirijen = await createDirijen({
    stateDir: dir,
    adapters: [defineExecAdapter(forkySpec())],
  });
  t.after(async () => {
    await dirijen.close();
    await rm(dir, { recursive: true, force: true });
  });
  return { dirijen, dir };
}

test("sessions — a fork inherits the parent's model and mode", async (t) => {
  const { dirijen, dir } = await bootForky(t);
  const parent = await dirijen.sessions.create({
    adapterId: 'forky',
    cwd: dir,
    model: 'm1',
    permissionMode: 'bypass',
    onNoAnswer: 'deny',
  });
  await dirijen.sessions.prompt(parent.id, 'hi'); // a fork needs a native id

  const child = await dirijen.sessions.fork(parent.id);
  const got = await dirijen.sessions.get(child.id);
  // A branch is the same conversation in the same environment: silently dropping
  // the model and mode would change how the agent behaves mid-conversation.
  assert.equal(got.model, 'm1');
  assert.equal(got.permissionMode, 'bypass');
  assert.equal(got.forkFrom, parent.nativeId);
});

test('sessions — an unknown mode is refused before it reaches the harness', async (t) => {
  const { dirijen, dir } = await bootForky(t);
  const s = await dirijen.sessions.create({ adapterId: 'forky', cwd: dir, onNoAnswer: 'deny' });
  await assert.rejects(dirijen.sessions.setMode(s.id, 'yolo-not-a-mode'), /not a mode/);
  const ok = await dirijen.sessions.setMode(s.id, 'bypass');
  assert.equal(ok.permissionMode, 'bypass');
});

test('sessions — a title the caller chose is not overwritten by the harness', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-title-'));
  const agent = join(dir, 'titles.mjs');
  // This harness ANNOUNCES a title of its own — the case `session.info` exists for.
  await writeFile(
    agent,
    [
      "const send = (o) => process.stdout.write(JSON.stringify(o) + '\\n');",
      "send({ type: 'system', subtype: 'init', session_id: 't1' });",
      "send({ type: 'info', title: 'Agent Chose This' });",
      "send({ type: 'result', stop_reason: 'end_turn' });",
    ].join('\n'),
  );
  const spec: ExecAdapterSpec = {
    id: 'titles',
    name: 'Titles',
    probe: { binary: 'node' },
    launch: { argv: ['node', agent], prompt: { flag: '--prompt' } },
    rules: [
      {
        event: 'session.started',
        when: (l) => l['type'] === 'system' && l['subtype'] === 'init',
        set: { sessionId: (l) => l['session_id'] as string },
      },
      {
        event: 'session.info',
        when: (l) => l['type'] === 'info',
        set: { title: (l) => l['title'] as string },
      },
      {
        event: 'turn.completed',
        when: (l) => l['type'] === 'result',
        set: { stopReason: () => 'end_turn' },
      },
    ],
    attention: { structured: false, onNoAnswer: 'deny' },
    auth: { allowed: ['none'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
  };
  const dirijen = await createDirijen({ stateDir: dir, adapters: [defineExecAdapter(spec)] });
  t.after(async () => {
    await dirijen.close();
    await rm(dir, { recursive: true, force: true });
  });

  const named = await dirijen.sessions.create({
    adapterId: 'titles',
    cwd: dir,
    title: 'mine',
    onNoAnswer: 'deny',
  });
  await dirijen.sessions.prompt(named.id, 'hi');
  assert.equal((await dirijen.sessions.get(named.id)).title, 'mine', 'a chosen title wins');

  const anon = await dirijen.sessions.create({ adapterId: 'titles', cwd: dir, onNoAnswer: 'deny' });
  await dirijen.sessions.prompt(anon.id, 'hi');
  assert.equal(
    (await dirijen.sessions.get(anon.id)).title,
    'Agent Chose This',
    'an absent title is filled in from the harness',
  );
});
