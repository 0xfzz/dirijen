/**
 * A run an agent opens has a coordinator nobody sits in. Its mail must reach the chat
 * that opened it, and an agent may only list or read runs it has a part in.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CoordRun, Participant } from '../src/index.ts';
import { mapErrorToMcp } from '../src/mcp-bridge/agent-dispatch.ts';
import { sleep, until, type World, withWorld } from './world.ts';

async function childInNewRun(w: World) {
  const origin = await w.origin();
  const run = (await w.call(origin.session.id, 'runs.create', { cwd: w.dir })) as CoordRun;
  const child = (await w.call(origin.session.id, 'participants.spawn', {
    rootId: run.id,
    cwd: w.dir,
    role: 'worker',
    brief: 'go',
    profileId: 'hold',
  })) as Participant;
  await until('child running', () => w.promptsFor('hold').length === 1);
  return { ...origin, run, child };
}

const wakesAbout = (w: World, needle: string) => w.promptsFor('ok').filter((p) => p.text.includes(needle));

test('B-06 the chat that opened a run is woken when its child finishes', async () => {
  await withWorld({}, async (w) => {
    const { run, child } = await childInNewRun(w);
    await w.call(child.sessionId as string, 'participants.report', {
      outcome: 'succeeded',
      summary: 'hello-result',
    });
    await until('opener is woken', () => wakesAbout(w, 'hello-result').length === 1);
    await sleep(100);

    const [wake] = wakesAbout(w, 'hello-result');
    // The opener sits in another run, so the wake has to name this one.
    // Prompts are recorded as JSON, so the quotes around the id arrive escaped.
    assert.ok(wake?.text.includes(`agent_status({rootId:\\"${run.id}\\"})`), wake?.text);
    assert.equal(w.service.store.listDeliveries({ states: ['pending', 'sending'] }).length, 0);
    w.release();
  });
});

test('B-06 a question from that child reaches the opener, who can answer it', async () => {
  await withWorld({}, async (w) => {
    const { session, child } = await childInNewRun(w);
    const question = (await w.call(child.sessionId as string, 'messages.send', {
      to: 'parent',
      kind: 'question',
      body: 'which-colour',
    })) as { id: string };
    await until('opener is asked', () => wakesAbout(w, 'which-colour').length === 1);
    await w.call(session.id, 'messages.reply', { messageId: question.id, answer: 'blue' });
    w.release();
  });
});

test('B-04 an agent lists and reads only runs it has a part in', async () => {
  await withWorld({}, async (w) => {
    const { session, coord, run } = await childInNewRun(w);
    const other = await w.origin();

    const listed = (await w.call(session.id, 'runs.list', {})) as CoordRun[];
    assert.deepEqual(listed.map((r) => r.id).sort(), [coord.rootId, run.id].sort());
    const limited = (await w.call(session.id, 'runs.list', { limit: 1 })) as CoordRun[];
    assert.equal(limited.length, 1);

    const foreign = other.coord.rootId;
    for (const [method, params] of [
      ['coord.status', { rootId: foreign }],
      ['events.read', { rootId: foreign }],
      ['wait', { rootId: foreign, timeoutMs: 50 }],
      ['runs.get', { id: foreign }],
      ['runs.create', { id: foreign, cwd: w.dir }],
      ['state.list', { rootId: foreign }],
      ['messages.inbox', { rootId: foreign }],
    ] as const) {
      await assert.rejects(async () => w.call(session.id, method, params), /another chat/, method);
    }
    // Naming a participant of a foreign run does not open the whole run to status.
    const status = (await w.call(session.id, 'coord.status', { subjectIds: [foreign] })) as {
      participants: Participant[];
    };
    assert.ok(status.participants.every((p) => p.rootId === coord.rootId));

    // The run it opened stays readable.
    const own = (await w.call(session.id, 'coord.status', { rootId: run.id })) as {
      participants: Participant[];
    };
    assert.equal(own.participants.length, 2);
    w.release();
  });
});

test('I-03 closing a run settles a coordinator record nobody sits in', async () => {
  await withWorld({}, async (w) => {
    const { session, coord } = await w.origin();
    for (const state of ['completed', 'cancelled', 'failed'] as const) {
      const run = (await w.call(session.id, 'runs.create', { cwd: w.dir })) as CoordRun;
      await w.call(session.id, 'runs.close', { id: run.id, state });
      assert.equal((await w.get(run.id)).state, state);
    }
    // A chat's own coordinator stays: the chat is still there.
    await w.call(session.id, 'runs.close', { id: coord.rootId });
    assert.notEqual((await w.get(coord.id)).state, 'completed');
  });
});

test('I-04 an error says what to do about its own cause', async () => {
  await withWorld({}, async (w) => {
    const { session } = await w.origin();
    const other = await w.origin();
    const nextStepOf = async (method: string, params: Record<string, unknown>): Promise<string> => {
      try {
        await w.call(session.id, method, params);
      } catch (error) {
        return mapErrorToMcp(error).nextStep ?? '';
      }
      return 'no error';
    };

    assert.match(await nextStepOf('messages.send', { to: 'nobody', body: 'hi' }), /participant name or id/);
    assert.match(await nextStepOf('coord.status', { rootId: other.coord.rootId }), /agent_run/);
    const spawn = { cwd: w.dir, role: 'r', brief: 'go', profileId: 'ok', parentId: other.coord.id };
    assert.match(await nextStepOf('participants.spawn', spawn), /leave parentId out/);
  });
});
