/**
 * Replay of a REAL `opencode acp` 1.18.35 exchange (captured 2026-11-29): two turns
 * in one session, a shell read of a file outside the project, and the permission
 * request that read raised.
 *
 * The whole path runs with only argv swapped for the replay agent: this spec ->
 * `@dirijen/acp` -> core's sessions -> the attention router. If opencode changes its
 * frames, re-record the fixture and the diff shows exactly what moved.
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  configOptionsFromAcp,
  defineAcpAdapter,
  modelsFromHandshakeSpec,
  thoughtConfigOption,
} from '@dirijen/acp';
import type { AgentEvent, AttentionRequest } from '@dirijen/protocol/adapter';
import { createDirijen } from '@dirijen/runtime';
import { opencodeAcpSpec } from '../src/opencode-acp.ts';

const here = (p: string) => new URL(p, import.meta.url).pathname;
const FIXTURE = here('./fixtures/acp-opencode-session.ndjson');
const AGENT = here('./harness/acp-replay-agent.mjs');

/** Poll until a request of `kind` is pending for the session, or fail after a few seconds. */
async function waitForPending(
  d: Awaited<ReturnType<typeof createDirijen>>,
  sessionId: string,
  kind: string,
): Promise<AttentionRequest> {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    const found = (await d.attention.list({ sessionId })).find((request) => request.kind === kind);
    if (found) return found;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.fail(`no ${kind} request became pending`);
}

/** The real spec, with only argv swapped for the replay agent. */
const replaySpec = { ...opencodeAcpSpec, id: 'opencodereplay', argv: ['node', AGENT] };

test('O-R1 — a recorded opencode session runs two turns, and its permission ask is pending', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-opencode-replay-'));
  const d = await createDirijen({
    stateDir: join(dir, 'state'),
    interactive: true,
    adapters: [defineAcpAdapter(replaySpec)],
    env: { ACP_FIXTURE: FIXTURE },
  });
  try {
    const s = await d.sessions.create({ adapterId: 'opencodereplay', cwd: dir });

    // A permission request is blocking: the turn does not finish until someone answers it.
    const first = d.sessions.prompt(
      s.id,
      'Write the text hi-acp into /tmp/oc-perm-probe.txt with a shell command, then reply DONE.',
    );
    const ask = await waitForPending(d, s.id, 'permission');
    assert.match(JSON.stringify(ask), /oc-perm-probe/, 'the request names the file it is about');
    await d.attention.answer(s.id, ask.id, ask.generation, { type: 'approved' });
    assert.equal((await first).stopReason, 'end_turn', 'the first turn finished once answered');

    const second = await d.sessions.prompt(s.id, 'What was the output of that command? One word.');
    assert.equal(second.stopReason, 'end_turn', 'the second turn finished in the same session');
  } finally {
    await d.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('O-R2 — a recorded tool call maps onto a tool.call event, not raw', async () => {
  const events: AgentEvent[] = [];
  const adapter = defineAcpAdapter(replaySpec);
  for await (const event of adapter.run({
    sessionId: 'replay-one',
    cwd: process.cwd(),
    prompt: 'Write the text hi-acp into /tmp/oc-perm-probe.txt with a shell command, then reply DONE.',
    env: { ACP_FIXTURE: FIXTURE },
    attention: { canAsk: false, interactive: false, onNoAnswer: 'deny' },
  })) {
    events.push(event);
  }
  assert.ok(
    events.some((event) => event.type === 'tool.call'),
    'the shell command is reported as a tool call',
  );
  assert.equal(events.at(-1)?.type, 'turn.completed');
});

test('O-R3 — v2 ACP configOptions models, set_config_option model switch, and session/fork wire shape', async () => {
  const parsed = modelsFromHandshakeSpec(opencodeAcpSpec.models?.session, {
    sessionId: 'ses_v2',
    configOptions: [
      {
        id: 'effort',
        category: 'thought_level',
        currentValue: 'default',
        options: [{ value: 'low', name: 'Low' }],
      },
      {
        id: 'model',
        category: 'model',
        currentValue: 'opencode/seaglass-alpha-free',
        options: [
          { value: 'opencode/seaglass-alpha-free', name: 'OpenCode / Seaglass Alpha Free' },
          { value: 'opencode/big-pickle', name: 'OpenCode / Big Pickle' },
        ],
      },
    ],
  });
  assert.equal(parsed.current, 'opencode/seaglass-alpha-free');
  assert.deepEqual(parsed.available, [
    { id: 'opencode/seaglass-alpha-free', name: 'OpenCode / Seaglass Alpha Free', default: true },
    { id: 'opencode/big-pickle', name: 'OpenCode / Big Pickle' },
  ]);

  assert.equal(opencodeAcpSpec.models?.set?.method, 'session/set_config_option');
  assert.deepEqual(opencodeAcpSpec.models?.set?.params({ session: 'ses_v2', model: 'opencode/big-pickle' }), {
    sessionId: 'ses_v2',
    configId: 'model',
    value: 'opencode/big-pickle',
  });

  assert.equal(opencodeAcpSpec.fork?.method, 'session/fork');
  assert.deepEqual(opencodeAcpSpec.fork?.params({ session: 'ses_v2', cwd: '/tmp/proj' }), {
    sessionId: 'ses_v2',
    cwd: '/tmp/proj',
  });

  const adapter = defineAcpAdapter(replaySpec);
  assert.equal(adapter.capabilities.fork, true);
  assert.equal(adapter.capabilities.modes, true);
});

test('O-R4 — v2 ACP effort option maps to a thought option; capabilities claim effort and config', () => {
  const options = configOptionsFromAcp(
    {
      sessionId: 'ses_v2',
      configOptions: [
        {
          id: 'effort',
          name: 'Effort',
          category: 'thought_level',
          currentValue: 'default',
          options: [
            { value: 'low', name: 'Low' },
            { value: 'high', name: 'High' },
            { value: 'default', name: 'Default' },
          ],
        },
        {
          id: 'model',
          category: 'model',
          currentValue: 'opencode/big-pickle',
          options: [{ value: 'opencode/big-pickle', name: 'OpenCode / Big Pickle' }],
        },
        {
          id: 'mode',
          category: 'mode',
          currentValue: 'build',
          options: [{ value: 'build', name: 'build' }],
        },
      ],
    },
    { excludeModel: true, excludeMode: true },
  );
  assert.deepEqual(
    options.map((o) => o.id),
    ['effort'],
  );
  const thought = thoughtConfigOption(options);
  assert.equal(thought?.category, 'thought');
  assert.equal(thought?.current, 'default');

  const adapter = defineAcpAdapter(replaySpec);
  assert.equal(adapter.capabilities.effort, true);
  assert.equal(adapter.capabilities.config, true);
});
