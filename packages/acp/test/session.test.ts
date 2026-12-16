/**
 * Long-lived ACP sessions: one agent process kept across turns (`openSession`).
 *
 * Driven against `fake-acp-agent.mjs`, which reports its own pid, so a test can
 * tell whether two turns, or a switch made between them, shared one process.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AgentEvent, AgentSession, RunOptions } from '@dirijen/protocol/adapter';
import { type AcpAdapterSpec, defineAcpAdapter } from '../src/index.ts';

const AGENT = new URL('./harness/fake-acp-agent.mjs', import.meta.url).pathname;
const CWD = process.cwd();

const spec: AcpAdapterSpec = {
  id: 'fakeacp',
  name: 'Fake ACP',
  tier: 'T0',
  probe: { binary: 'node', version: { args: ['--version'], regex: /(\d+\.\d+\.\d+)/ } },
  capabilities: { streaming: true, resume: false, mcp: false },
  argv: ['node', AGENT],
  attention: {
    structured: true,
    kinds: ['permission'],
    persistence: 'none',
    policyBinding: false,
    onNoAnswer: 'deny',
  },
  modes: {
    set: {
      method: 'session/set_mode',
      params: ({ session, mode }) => ({ sessionId: session, modeId: mode }),
    },
  },
  models: {
    set: {
      method: 'session/set_model',
      params: ({ session, model }) => ({ sessionId: session, modelId: model }),
    },
  },
  compact: { prompt: '/compact' },
  auth: { allowed: ['api-key'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
};

const adapter = defineAcpAdapter(spec);

/** Attention that nobody answers: a request is refused, never left hanging. */
const unanswered = (): RunOptions['attention'] => ({
  canAsk: false,
  interactive: false,
  onNoAnswer: 'deny',
});

const launch = { sessionId: 'core-1', cwd: CWD };

async function turn(
  session: AgentSession,
  prompt: string,
  attention: RunOptions['attention'] = unanswered(),
): Promise<AgentEvent[]> {
  const events: AgentEvent[] = [];
  for await (const event of session.send({ sessionId: 'core-1', cwd: CWD, prompt, attention })) {
    events.push(event);
  }
  return events;
}

const textOf = (events: AgentEvent[]): string =>
  events.flatMap((event) => (event.type === 'text.delta' ? [event.text] : [])).join('');

const pidOf = (events: AgentEvent[]): number => {
  const match = /pid=(\d+)/.exec(textOf(events));
  assert.ok(match, `no pid in: ${textOf(events)}`);
  return Number(match[1]);
};

const endOf = (events: AgentEvent[]): string | undefined => {
  const done = events.findLast((event) => event.type === 'turn.completed');
  return done?.type === 'turn.completed' ? done.stopReason : undefined;
};

const openSession = async (): Promise<AgentSession> => {
  if (!adapter.openSession) throw new Error('the ACP adapter declares no session');
  return adapter.openSession(launch);
};

test('a session keeps one process across turns, and announces itself once', async () => {
  const s = await openSession();
  try {
    assert.equal(s.nativeId, 'fake-session-1', 'the harness id is known from setup');

    const first = await turn(s, 'first');
    const second = await turn(s, 'second');

    assert.equal(pidOf(first), pidOf(second), 'both turns ran in the same process');
    assert.match(textOf(second), /n=2/, 'the process saw the second prompt');
    assert.equal(first.filter((e) => e.type === 'session.started').length, 1);
    assert.equal(second.filter((e) => e.type === 'session.started').length, 0, 'announced once');
    assert.equal(endOf(first), 'end_turn');
    assert.equal(endOf(second), 'end_turn');
  } finally {
    await s.close();
  }
});

test('a model and a mode switch reach the live process, with no restart', async () => {
  const s = await openSession();
  try {
    const before = pidOf(await turn(s, 'before'));

    await s.setModel?.('model-b');
    await s.setMode?.('plan');
    const after = await turn(s, 'after');

    assert.equal(pidOf(after), before, 'the switch did not restart the process');
    assert.match(textOf(after), /model=model-b/);
    assert.match(textOf(after), /mode=plan/);
  } finally {
    await s.close();
  }
});

test('a switch the harness refuses is an error, and the session keeps working', async () => {
  const s = await openSession();
  try {
    await assert.rejects(s.setModel?.('nope') ?? Promise.resolve(), { code: 'MODEL_REJECTED' });
    await assert.rejects(s.setMode?.('nope') ?? Promise.resolve(), { code: 'ADAPTER_FAILED' });
    const events = await turn(s, 'still here');
    assert.equal(endOf(events), 'end_turn', 'a refused switch does not end the session');
  } finally {
    await s.close();
  }
});

test('interrupt cancels a held turn, which then ends as cancelled', async () => {
  const s = await openSession();
  try {
    const events: AgentEvent[] = [];
    let interrupted = false;
    for await (const event of s.send({
      sessionId: 'core-1',
      cwd: CWD,
      prompt: 'slow down',
      attention: unanswered(),
    })) {
      events.push(event);
      // The harness has started the turn once it echoes; only then is there a turn to cancel.
      if (event.type === 'text.delta' && !interrupted) {
        interrupted = true;
        await s.interrupt?.();
      }
    }
    assert.equal(endOf(events), 'cancelled');
    assert.equal(endOf(await turn(s, 'next')), 'end_turn', 'the session is still usable');
  } finally {
    await s.close();
  }
});

test('a permission ask during a session reaches the turn that is running', async () => {
  const s = await openSession();
  try {
    const asked: string[] = [];
    const events = await turn(s, 'ask me', {
      canAsk: true,
      interactive: true,
      onNoAnswer: 'deny',
      onRequest: async (request) => {
        asked.push(request.kind);
        return { type: 'approved' };
      },
    });
    assert.deepEqual(asked, ['permission'], 'the running turn received the request');
    assert.match(textOf(events), /answer=allow/, 'the approval reached the harness');

    // A later turn with nobody to answer is refused, not left waiting.
    const later = await turn(s, 'ask again');
    assert.match(textOf(later), /answer=deny/);
  } finally {
    await s.close();
  }
});

test('a failed prompt ends its turn as an error, not as a clean stop', async () => {
  const s = await openSession();
  try {
    const events = await turn(s, 'please fail');
    const error = events.find((e) => e.type === 'error');
    assert.ok(error && error.type === 'error', 'the failure is reported');
    assert.match(error.message, /boom/);
    assert.equal(endOf(events), 'error');
    assert.equal(endOf(await turn(s, 'after')), 'end_turn');
  } finally {
    await s.close();
  }
});

test('a process that dies mid-turn ends the turn, and later turns fail at once', {
  timeout: 10_000,
}, async () => {
  const s = await openSession();
  try {
    const events = await turn(s, 'die now');
    assert.ok(events.some((e) => e.type === 'error' && e.code === 'EXIT_NONZERO'));
    assert.equal(endOf(events), 'error');

    const later = await turn(s, 'anyone there?');
    assert.equal(endOf(later), 'error', 'a dead process is not written to; the turn fails');
  } finally {
    await s.close();
  }
});

test('closing the session stops its process', async () => {
  const s = await openSession();
  const pid = pidOf(await turn(s, 'hello'));
  await s.close();
  assert.throws(() => process.kill(pid, 0), 'the process is gone after close');
});

test('a one-shot run reports a failed prompt as an error too', async () => {
  const events: AgentEvent[] = [];
  for await (const event of adapter.run({
    sessionId: 'one-shot',
    cwd: CWD,
    prompt: 'please fail',
    attention: unanswered(),
  })) {
    events.push(event);
  }
  assert.equal(endOf(events), 'error', 'a JSON-RPC error is not read as end_turn');
});

test('a compaction prompt reports one lifecycle and the new usage reading', async () => {
  const s = await openSession();
  try {
    assert.ok(s.compact, 'the spec advertised compaction');
    const events: AgentEvent[] = [];
    for await (const event of s.compact()) events.push(event);
    assert.deepEqual(
      events.filter((event) => event.type === 'compaction').map((event) => event.status),
      ['started', 'completed'],
    );
    assert.ok(
      events.some(
        (event) => event.type === 'usage' && event.contextTokens === 1_200 && event.contextWindow === 10_000,
      ),
      'the reading that follows the summary is forwarded',
    );
    assert.equal(
      events.some((event) => event.type === 'text.delta'),
      false,
      'no chat reply is injected',
    );
  } finally {
    await s.close();
  }
});

test('typing /compact in session.send runs the compaction lifecycle and finishes the turn', async () => {
  const s = await openSession();
  try {
    const compactEvents = await turn(s, '/compact');
    assert.deepEqual(
      compactEvents.filter((event) => event.type === 'compaction').map((event) => event.status),
      ['started', 'completed'],
    );
    assert.ok(
      compactEvents.some((event) => event.type === 'usage' && event.contextTokens === 1_200),
      'post-compaction usage is emitted on slash-command compaction too',
    );
    assert.equal(
      compactEvents.at(-1)?.type,
      'turn.completed',
      'turn completes cleanly so TurnRunner keeps the handle alive',
    );

    const normalEvents = await turn(s, '/compactify');
    assert.equal(
      normalEvents.some((event) => event.type === 'compaction'),
      false,
      'prefixes like /compactify must not be intercepted as compaction',
    );
  } finally {
    await s.close();
  }
});

test('holdPromptUsage and fromTurn synthesize compaction outcome and suppress pre-compaction spikes', async () => {
  const summaryAdapter = defineAcpAdapter({
    ...spec,
    id: 'fakeacp-summary',
    compact: {
      prompt: '/compact-summary',
      holdPromptUsage: true,
      fromTurn: (result) => {
        const tokensBefore = result.turnUsage?.inputTokens ?? result.usageUpdate?.contextTokens;
        const tokensAfter = result.turnUsage?.outputTokens;
        const contextWindow = result.usageUpdate?.contextWindow;
        return [
          {
            type: 'compaction',
            status: 'completed',
            ...(tokensBefore !== undefined ? { tokensBefore } : {}),
            ...(tokensAfter !== undefined ? { tokensAfter } : {}),
          },
          ...(tokensAfter !== undefined
            ? [
                {
                  type: 'usage' as const,
                  contextTokens: tokensAfter,
                  ...(contextWindow !== undefined ? { contextWindow } : {}),
                },
              ]
            : []),
        ];
      },
    },
  });

  const s = await summaryAdapter.openSession!(launch);
  try {
    assert.ok(s.compact);
    const events: AgentEvent[] = [];
    for await (const event of s.compact()) events.push(event);
    assert.deepEqual(
      events.filter((event) => event.type === 'compaction'),
      [
        { type: 'compaction', status: 'started' },
        { type: 'compaction', status: 'completed', tokensBefore: 418_845, tokensAfter: 4_038 },
      ],
    );
    assert.deepEqual(
      events.filter((event) => event.type === 'usage'),
      [{ type: 'usage', contextTokens: 4_038, contextWindow: 1_048_576 }],
      'pre-compaction usage (422883) was held and replaced with post-compaction summary tokens',
    );
  } finally {
    await s.close();
  }
});

test('modeLaunchArgs — canSetMode returns false when toggling into or out of a launch-flag mode', async () => {
  const launchAdapter = defineAcpAdapter({
    ...spec,
    id: 'fakeacp-launch-mode',
    permissions: {
      modes: {
        ask: 'ask',
        plan: 'plan',
        bypass: 'ask',
      },
    },
    modeLaunchArgs: {
      bypass: { args: ['--dangerously-skip-permissions'], name: 'Bypass' },
    },
  });

  const normal = await launchAdapter.openSession!(launch);
  try {
    assert.equal(normal.canSetMode?.('plan'), true, 'in-band mode change stays on the live handle');
    assert.equal(
      normal.canSetMode?.('bypass'),
      false,
      'switching into a launch-flag mode requires reopening the process',
    );
  } finally {
    await normal.close();
  }

  const bypass = await launchAdapter.openSession!({ ...launch, permissionMode: 'bypass' });
  try {
    assert.equal(bypass.canSetMode?.('bypass'), true, 'staying in bypass needs no reopen');
    assert.equal(
      bypass.canSetMode?.('ask'),
      false,
      'switching out of a launch-flag mode requires reopening without the flag',
    );
    const events = await bypass.bootstrap!();
    const started = events.find((e) => e.type === 'session.started');
    assert.ok(started?.type === 'session.started');
  } finally {
    await bypass.close();
  }
});

test('modeLaunchArgs — handshake skips session/set_mode when permissionMode uses launch flags', async () => {
  const sentMethods: string[] = [];
  const { applyMode } = await import('../src/transport/handshake.ts');
  const fakeRpc = {
    request: async (method: string) => {
      sentMethods.push(method);
      return { jsonrpc: '2.0' as const, id: 1, result: {} };
    },
    notify: () => {},
    respond: () => {},
    settle: () => false,
    rejectAll: () => {},
  };

  await applyMode(
    fakeRpc,
    {
      cwd: '/workspace',
      mcpServers: [],
      permissionMode: 'bypass',
      modes: {
        set: {
          method: 'session/set_mode',
          params: ({ session, mode }) => ({ sessionId: session, modeId: mode }),
        },
      },
      modeMap: { bypass: 'auto' },
      modeLaunchArgs: { bypass: { args: ['--dangerously-skip-permissions'] } },
    },
    'ses-1',
    [{ id: 'auto', name: 'Auto' }],
  );
  assert.deepEqual(
    sentMethods,
    [],
    'must not send session/set_mode and downgrade --dangerously-skip-permissions',
  );

  await applyMode(
    fakeRpc,
    {
      cwd: '/workspace',
      mcpServers: [],
      permissionMode: 'ask',
      modes: {
        set: {
          method: 'session/set_mode',
          params: ({ session, mode }) => ({ sessionId: session, modeId: mode }),
        },
      },
      modeMap: { ask: 'default', bypass: 'auto' },
      modeLaunchArgs: { bypass: { args: ['--dangerously-skip-permissions'] } },
    },
    'ses-1',
    [
      { id: 'default', name: 'Default' },
      { id: 'auto', name: 'Auto' },
    ],
  );
  assert.deepEqual(sentMethods, ['session/set_mode'], 'non-launch modes still send session/set_mode');
});
