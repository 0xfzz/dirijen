/**
 * Agent gate: one checkpoint for every harness launch and every prompt.
 * A verdict can allow, deny, or rewrite the user message, and nothing else.
 */

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { AgentEvent, DirijenError } from '@dirijen/protocol';
import { defineAdapter } from '@dirijen/protocol/adapter';
import { type AgentGate, type AgentGatePromptInput, createDirijen } from '../src/index.ts';
import { until } from './helpers.ts';

interface Observed {
  opened: number;
  sends: string[];
  steers: string[];
  release(): void;
}

function holdingAdapter(observed: Observed) {
  let open!: () => void;
  let gate = new Promise<void>((resolve) => {
    open = resolve;
  });
  observed.release = () => {
    open();
    gate = new Promise<void>((resolve) => {
      open = resolve;
    });
  };
  return defineAdapter({
    id: 'gated',
    name: 'Gated Harness',
    tier: 'T1',
    probe: async () => ({ installed: true, binary: 'gated', version: '1', auth: { state: 'unknown' } }),
    capabilities: { streaming: true, resume: true },
    attention: { structured: false },
    onNoAnswer: 'deny',
    auth: { allowed: ['none'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
    async *run(): AsyncIterable<AgentEvent> {
      yield { type: 'turn.completed', stopReason: 'end_turn' };
    },
    async openSession() {
      observed.opened += 1;
      return {
        nativeId: 'gated-native',
        async *send(input): AsyncIterable<AgentEvent> {
          const text = typeof input === 'string' ? input : input.prompt;
          observed.sends.push(text);
          if (text.includes('hold')) await gate;
          yield { type: 'text.delta', text: `echo: ${text}` };
          yield { type: 'turn.completed', stopReason: 'end_turn' };
        },
        async steer(text: string) {
          observed.steers.push(text);
        },
        async close() {},
      };
    },
  });
}

async function world(gate: AgentGate) {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-gate-'));
  const observed: Observed = { opened: 0, sends: [], steers: [], release: () => undefined };
  const d = await createDirijen({
    stateDir: join(dir, 'state'),
    adapters: [holdingAdapter(observed)],
    agentGate: gate,
  });
  const session = await d.sessions.create({ adapterId: 'gated', cwd: dir, onNoAnswer: 'deny' });
  return {
    d,
    session,
    observed,
    async done() {
      observed.release();
      await d.close();
      await rm(dir, { recursive: true, force: true });
    },
  };
}

const policyDenied = (error: unknown): boolean => (error as DirijenError).code === 'POLICY_REQUIRED';

test('a launch deny stops the harness from opening', async () => {
  const w = await world({ beforeLaunch: () => ({ allow: false, reason: 'no launches today' }) });
  try {
    // A failed harness open is a value, not a throw: the turn ends in error with a fatal event.
    const turn = await w.d.sessions.prompt(w.session.id, 'hello');
    assert.equal(turn.stopReason, 'error');
    assert.equal(w.observed.opened, 0);
    assert.deepEqual(w.observed.sends, []);
    const errors = await w.d.events.history({ types: ['error'] });
    const messages = errors.flatMap((entry) => (entry.event.type === 'error' ? [entry.event.message] : []));
    assert.ok(messages.some((message) => message.includes('no launches today')));
  } finally {
    await w.done();
  }
});

test('the launch gate runs once per harness open, however many prompts follow', async () => {
  let launches = 0;
  const w = await world({
    beforeLaunch: () => {
      launches += 1;
      return undefined;
    },
  });
  try {
    await w.d.sessions.prompt(w.session.id, 'one');
    await w.d.sessions.prompt(w.session.id, 'two');
    assert.equal(launches, 1);
    assert.equal(w.observed.opened, 1);
  } finally {
    await w.done();
  }
});

test('a prompt deny stops the turn and nothing reaches the harness', async () => {
  const w = await world({
    beforePrompt: (input) =>
      input.text.includes('secret') ? { allow: false, reason: 'contains a secret' } : undefined,
  });
  try {
    await assert.rejects(() => w.d.sessions.prompt(w.session.id, 'my secret key'), policyDenied);
    assert.deepEqual(w.observed.sends, []);
    const ok = await w.d.sessions.prompt(w.session.id, 'a normal request');
    assert.equal(ok.text, 'echo: a normal request');
  } finally {
    await w.done();
  }
});

test('a rewrite replaces the user message the harness receives, and a blank rewrite is ignored', async () => {
  const w = await world({
    beforePrompt: (input) =>
      input.text === 'blank' ? { text: '   ' } : { text: `${input.text} (reviewed)` },
  });
  try {
    const turn = await w.d.sessions.prompt(w.session.id, 'ship it');
    assert.equal(turn.text, 'echo: ship it (reviewed)');
    const kept = await w.d.sessions.prompt(w.session.id, 'blank');
    assert.equal(kept.text, 'echo: blank', 'a blank rewrite never erases the message');
  } finally {
    await w.done();
  }
});

test('a queued prompt is gated once, when accepted, not again when it runs', async () => {
  const seen: AgentGatePromptInput[] = [];
  const w = await world({
    beforePrompt: (input) => {
      seen.push(input);
      return undefined;
    },
  });
  try {
    const first = w.d.sessions.prompt(w.session.id, 'hold first');
    await until(async () => w.observed.sends.length === 1);
    const queued = w.d.sessions.prompt(w.session.id, 'second', { onBusy: 'queue' });
    await until(async () => (await w.d.events.history({ types: ['prompt.queued'] })).length === 1);
    w.observed.release();
    await first;
    await queued;
    assert.deepEqual(
      seen.map((entry) => [entry.text, entry.origin]),
      [
        ['hold first', 'prompt'],
        ['second', 'prompt'],
      ],
    );
  } finally {
    await w.done();
  }
});

test('a steer is gated as a steer, once, and a deny leaves the running turn alone', async () => {
  const seen: AgentGatePromptInput[] = [];
  const w = await world({
    beforePrompt: (input) => {
      seen.push(input);
      return input.text.includes('drop') ? { allow: false, reason: 'no drops' } : undefined;
    },
  });
  try {
    const first = w.d.sessions.prompt(w.session.id, 'hold build');
    await until(async () => w.observed.sends.length === 1);
    await w.d.sessions.prompt(w.session.id, 'use tests', { onBusy: 'steer' });
    await assert.rejects(() => w.d.sessions.steer(w.session.id, 'drop the table'), policyDenied);
    assert.deepEqual(w.observed.steers, ['use tests']);
    assert.deepEqual(
      seen.map((entry) => [entry.text, entry.origin]),
      [
        ['hold build', 'prompt'],
        ['use tests', 'steer'],
        ['drop the table', 'steer'],
      ],
    );
    w.observed.release();
    await first;
  } finally {
    await w.done();
  }
});
