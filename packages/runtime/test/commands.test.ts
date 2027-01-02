/**
 * A command reaches every harness as typed: a harness only runs `/name` when it
 * opens the prompt, so nothing the runtime adds may come before it.
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { type AgentEvent, defineAdapter, type RunOptions } from '@dirijen/protocol/adapter';
import { createDirijen } from '@dirijen/runtime';
import * as fc from 'fast-check';
import { isSlashCommand, onBusyFor, withCompactCommand } from '../src/sessions/session/commands.ts';
import { composeOutboundPrompt } from '../src/sessions/session/prompt-utils.ts';

const harness = () => {
  const sends: string[] = [];
  const steers: string[] = [];
  const gate = Promise.withResolvers<void>();
  const adapter = defineAdapter({
    id: 'commands',
    name: 'Commands Harness',
    auth: { allowed: ['none'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
    capabilities: { streaming: true, compact: true },
    probe: async () => ({ installed: true, binary: 'c', version: '1', auth: { state: 'unknown' } }),
    async *run() {
      yield { type: 'turn.completed', stopReason: 'end_turn' };
    },
    async openSession() {
      return {
        nativeId: 'native-1',
        async *send(turn: RunOptions) {
          sends.push(turn.prompt);
          if (turn.prompt.endsWith('hold')) await gate.promise;
          // A harness catalogue that leaves out the built-in.
          yield { type: 'commands', commands: [{ name: 'review', description: '' }] } satisfies AgentEvent;
          yield { type: 'turn.completed', stopReason: 'end_turn' } satisfies AgentEvent;
        },
        async steer(text: string) {
          steers.push(text);
        },
        async close() {},
      };
    },
  });
  return { adapter, sends, steers, release: () => gate.resolve() };
};

test('commands go out verbatim, wait their turn, and compact is always listed', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-commands-'));
  const { adapter, sends, steers, release } = harness();
  const d = await createDirijen({
    stateDir: join(dir, 'state'),
    adapters: [adapter],
    sessionSkillPreload: () => ({ mcpAvailable: true }),
  });
  const names = async (id: string) => (await d.sessions.get(id)).commands.map((command) => command.name);
  try {
    const { id } = await d.sessions.create({ adapterId: 'commands', cwd: dir, onNoAnswer: 'deny' });
    await d.sessions.prepare(id);
    assert.deepEqual(await names(id), ['compact']);
    assert.deepEqual(
      (await d.adapters.commands('commands')).map((command) => command.name),
      ['compact'],
    );

    // The first turn is when the skill index is normally put in front.
    await d.sessions.prompt(id, '/compact');
    assert.equal(sends.at(-1), '/compact');
    assert.deepEqual(await names(id), ['review', 'compact']);

    // The command did not use up the index: the next prose turn still gets it.
    await d.sessions.prompt(id, 'hello');
    assert.match(sends.at(-1) ?? '', /^<dirijen_skills[\s\S]*hello$/);

    await d.sessions.prompt(id, 'hold', { await: false });
    await assert.rejects(d.sessions.steer(id, '/compact'), /cannot be steered/);
    const queued = d.sessions.prompt(id, '/review now', { onBusy: 'steer' });
    release();
    await queued;
    assert.equal(sends.at(-1), '/review now');
    assert.deepEqual(steers, []);
  } finally {
    await d.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('context never comes before a command, and always before prose', async () => {
  await fc.assert(
    fc.property(
      fc.stringMatching(/^[a-z][a-z0-9-]{0,8}$/),
      fc.string(),
      fc.string({ minLength: 1 }).filter((block) => block.trim() !== ''),
      (name, rest, context) => {
        const command = `/${name} ${rest}`;
        const wrapped = composeOutboundPrompt(command, [context]).text;
        assert.ok(wrapped.startsWith(command.trim()) && wrapped.endsWith(context));
        assert.equal(composeOutboundPrompt(`say ${rest}`, [context]).text, `${context}\n\nsay ${rest}`);
      },
    ),
  );
});

test('a command opens the prompt; a path or prose does not', () => {
  for (const command of ['  /compact keep the plan  ', '/skill:review', '/a\n\nmore']) {
    assert.ok(isSlashCommand(command), command);
  }
  for (const prose of ['/home/user/file is broken', 'run /compact', '/', '/ compact', '//x']) {
    assert.ok(!isSlashCommand(prose), prose);
  }
  assert.equal(onBusyFor('keep going', 'steer'), 'steer');
  assert.equal(onBusyFor('/compact', 'reject'), 'reject');
  assert.equal(onBusyFor('/compact', undefined), undefined);
});

test('compact is added once, and only for a harness that compacts', () => {
  const listed = [{ name: 'review', description: '' }];
  assert.equal(withCompactCommand(listed, false), listed);
  const completed = withCompactCommand(listed, true);
  assert.equal(withCompactCommand(completed, true), completed);
});
