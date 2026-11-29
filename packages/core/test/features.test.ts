/**
 * The features added to close the gap with what every harness fundamentally
 * offers: commands, modes, fork, structured output, attachments, MCP — plus the
 * capability gates that stop those promises from being decorative.
 *
 * Everything here is offline and harness-free: the fake harness for session-level
 * behaviour, synthetic specs for the capability derivation. How a REAL harness
 * maps onto these is tested in its wrapper's package.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { capabilitiesFor } from '../src/adapters/common.ts';
import {
  commandIn,
  formatCommand,
  isCommandName,
  parseCommand,
  validCommands,
} from '../src/contract/commands.ts';
import { AGENT_EVENT_TYPES } from '../src/contract/events.ts';
import type { DirijenError } from '../src/core/errors.ts';
import { createHarness } from './helpers.ts';

const isCode = (code: DirijenError['code']) => (error: unknown) => (error as DirijenError).code === code;

// --- commands: the text convention -----------------------------------------

test('commands — a command is prompt text, and `/name rest` parses unambiguously', () => {
  assert.equal(formatCommand('web'), '/web');
  assert.equal(formatCommand({ name: 'web', description: '' }, '  protocols '), '/web protocols');

  assert.deepEqual(parseCommand('/web agent protocol'), { name: 'web', input: 'agent protocol' });
  assert.deepEqual(parseCommand('/web'), { name: 'web', input: '' });

  // The whitespace rule is what makes the name a name: `/webfoo` must NOT parse
  // as `web` with input `foo`, or a plain prompt would look like an invocation.
  assert.deepEqual(parseCommand('/webfoo'), { name: 'webfoo', input: '' });
  assert.deepEqual(parseCommand('/web-search a b'), { name: 'web-search', input: 'a b' });

  assert.equal(parseCommand('hello'), null);
  assert.equal(parseCommand('/'), null);
});

test('commands — a catalogue rejects what could never be invoked', () => {
  assert.equal(isCommandName('web'), true);
  assert.equal(isCommandName(''), false);
  assert.equal(isCommandName('two words'), false, 'a spaced name can never parse back');

  assert.deepEqual(
    validCommands([
      { name: 'ok', description: '' },
      { name: '', description: 'nameless' },
      { name: 'has space', description: '' },
    ]).map((command) => command.name),
    ['ok'],
  );
});

test('commands — only an ADVERTISED name is an invocation', () => {
  const catalogue = [
    { name: 'web', description: '' },
    { name: 'test', description: '' },
  ];
  assert.equal(commandIn('/web a query', catalogue)?.name, 'web');
  assert.equal(commandIn('/test', catalogue)?.name, 'test');
  // Text naming a command the agent never advertised is an ordinary prompt.
  assert.equal(commandIn('/deploy now', catalogue), null);
  assert.equal(commandIn('/webfoo', catalogue), null);
});

// --- capabilities: derived, so they cannot lie ------------------------------

// --- session level: the catalogue, fork, continue, mode ---------------------

test('sessions.commands — the catalogue is folded onto the session and persisted', async () => {
  const h = await createHarness({ commands: true });
  try {
    const session = h.sessions.create({ adapterId: 'fake', cwd: h.dir });
    assert.deepEqual(h.sessions.commands(session.id), [], 'nothing known before a turn');

    await h.sessions.prompt(session.id, 'hi');

    assert.deepEqual(
      h.sessions.commands(session.id).map((command) => command.name),
      ['deploy', 'review'],
    );
    // Persisted, so a restart can still render the palette.
    assert.deepEqual(
      h.store.getSession(session.id)?.commands.map((command) => command.name),
      ['deploy', 'review'],
    );
    // And published, so a live UI hears about it without polling the session.
    const announced = h.bus
      .items()
      .some((item) => item.stream === 'runtime' && item.event.type === 'session.commands');
    assert.equal(announced, true);
  } finally {
    await h.dispose();
  }
});

test('sessions.fork — a branch is a NEW session, and the parent is untouched', async () => {
  const h = await createHarness({ fork: true });
  try {
    const parent = h.sessions.create({ adapterId: 'fake', cwd: h.dir });
    await h.sessions.prompt(parent.id, 'first');
    const parentNative = h.sessions.get(parent.id).nativeId;
    assert.ok(parentNative, 'the parent has a native id to branch from');

    const child = h.sessions.fork(parent.id);
    assert.equal(child.parentSessionId, parent.id, 'lineage is recorded');
    assert.equal(child.forkFrom, parentNative, 'the child will fork the parent conversation');
    assert.equal(child.nativeId, null, 'the branch has not happened yet');

    await h.sessions.prompt(child.id, 'branch off');
    const after = h.sessions.get(child.id);
    assert.equal(after.forkFrom, null, 'the branch is taken exactly once');
    assert.ok(after.nativeId, 'the child now has its own id');
    assert.notEqual(after.nativeId, parentNative, 'a fork is a different conversation');

    const parentAfter = h.sessions.get(parent.id);
    assert.equal(parentAfter.nativeId, parentNative, 'the parent conversation is untouched');
  } finally {
    await h.dispose();
  }
});

test('sessions.fork — refused without a native id, and refused by capability', async () => {
  const withFork = await createHarness({ fork: true });
  try {
    const fresh = withFork.sessions.create({ adapterId: 'fake', cwd: withFork.dir });
    // A fork branches a conversation that exists; an unrun session has none.
    assert.throws(() => withFork.sessions.fork(fresh.id), /no native id/);
  } finally {
    await withFork.dispose();
  }

  const noFork = await createHarness();
  try {
    const session = noFork.sessions.create({ adapterId: 'fake', cwd: noFork.dir });
    await noFork.sessions.prompt(session.id, 'hi');
    assert.throws(() => noFork.sessions.fork(session.id), isCode('INVALID_STATE'));
  } finally {
    await noFork.dispose();
  }
});

test('sessions.resumeLatest — continues the most recent session, not the first', async () => {
  const h = await createHarness();
  try {
    const first = h.sessions.create({ adapterId: 'fake', cwd: h.dir });
    await h.sessions.prompt(first.id, 'one');
    // Recency is measured in milliseconds; make the second session strictly newer
    // so this tests the rule rather than the timer's resolution.
    await new Promise((resolve) => setTimeout(resolve, 5));
    const second = h.sessions.create({ adapterId: 'fake', cwd: h.dir });

    const resumed = await h.sessions.resumeLatest();
    assert.equal(resumed.id, second.id, 'the most recently updated session wins');
    assert.notEqual(resumed.id, first.id);
  } finally {
    await h.dispose();
  }
});

test('sessions.setMode — applies to future turns, and is refused when unsupported', async () => {
  const withModes = await createHarness({ modes: true });
  try {
    const session = withModes.sessions.create({ adapterId: 'fake', cwd: withModes.dir });
    assert.equal((await withModes.sessions.setMode(session.id, 'plan')).permissionMode, 'plan');
    assert.equal((await withModes.sessions.setMode(session.id, null)).permissionMode, undefined);
  } finally {
    await withModes.dispose();
  }

  const noModes = await createHarness();
  try {
    const session = noModes.sessions.create({ adapterId: 'fake', cwd: noModes.dir });
    await assert.rejects(noModes.sessions.setMode(session.id, 'plan'), isCode('INVALID_STATE'));
    // A launch-time mode is refused up front, not silently dropped.
    assert.throws(
      () => noModes.sessions.create({ adapterId: 'fake', cwd: noModes.dir, permissionMode: 'plan' }),
      isCode('INVALID_STATE'),
    );
  } finally {
    await noModes.dispose();
  }
});

test('prompt — unsupported per-turn extras are refused, never silently dropped', async () => {
  const plain = await createHarness();
  try {
    const session = plain.sessions.create({ adapterId: 'fake', cwd: plain.dir });
    await assert.rejects(
      plain.sessions.prompt(session.id, 'hi', { attachments: [{ uri: '/tmp/a.png' }] }),
      isCode('INVALID_STATE'),
    );
    await assert.rejects(
      plain.sessions.prompt(session.id, 'hi', { outputSchema: { type: 'object' } }),
      isCode('INVALID_STATE'),
    );
    await assert.rejects(
      plain.sessions.prompt(session.id, 'hi', { effort: 'high' }),
      isCode('INVALID_STATE'),
    );
    // A refusal must not leave the session wedged or a turn half-started.
    assert.equal(plain.sessions.get(session.id).state, 'idle');
  } finally {
    await plain.dispose();
  }
});

test('prompt — an adapter that DOES accept attachments is allowed to run', async () => {
  const withAttach = await createHarness({ attach: true });
  try {
    const session = withAttach.sessions.create({ adapterId: 'fake', cwd: withAttach.dir });
    const turn = await withAttach.sessions.prompt(session.id, 'look', {
      attachments: [{ uri: '/tmp/a.png' }],
    });
    assert.equal(turn.stopReason, 'end_turn');
  } finally {
    await withAttach.dispose();
  }
});

// --- the invariant that makes the flags trustworthy ------------------------

test('capabilities — a spec cannot declare what it cannot deliver', () => {
  const launchOnly = { argv: ['x'], prompt: { flag: '--prompt' } };

  const lying = capabilitiesFor(
    {
      // The declaration says everything is supported...
      capabilities: { mcp: true, images: true, fork: true, commands: true },
      // ...but the spec gives no way to do any of it.
      launch: launchOnly,
    },
    { selectModel: false },
  );

  assert.equal(lying.mcp, false, 'no mcpConfig means no MCP, whatever the declaration says');
  assert.equal(lying.images, false, 'no attach flag means no attachments');
  assert.equal(lying.fork, false, 'no fork flag means no fork');
  assert.equal(lying.commands, false, 'no commands hook means no catalogue');
  // Descriptive flags describe the TRANSPORT, so they may be declared freely.
  assert.equal(lying.streaming, true);

  // The same spec, now with the fields that actually enable each capability.
  const honest = capabilitiesFor(
    {
      launch: {
        ...launchOnly,
        mcpConfig: { flag: '--mcp-config' },
        attach: { flag: '--image' },
        fork: { flag: '--fork-session' },
      },
    },
    { selectModel: true },
  );
  assert.equal(honest.mcp, true);
  assert.equal(honest.images, true);
  assert.equal(honest.fork, true);
  assert.equal(honest.selectModel, true);
});

test('events — the two new agent events are part of the frozen list', () => {
  // A consumer switches exhaustively over AGENT_EVENT_TYPES, so a variant that
  // is missing here would silently fall through every consumer's `default`.
  assert.ok((AGENT_EVENT_TYPES as readonly string[]).includes('commands'));
  assert.ok((AGENT_EVENT_TYPES as readonly string[]).includes('session.info'));
});
