/**
 * A turn does NOT end while the harness still has a subagent working.
 *
 * `session/prompt` answers for the PARENT's execution. A harness that runs its
 * subagents as child sessions can answer while a child keeps working, and that
 * child's frames keep arriving afterwards. Ending the turn on the reply alone is
 * what made a turn look finished in the middle of a run, with the rest of the
 * work surfacing in the NEXT turn instead — out of context, as a burst.
 *
 * Driven against `fake-acp-agent.mjs`, whose `subagent` prompt answers at once and
 * then works in a child for ~250 ms.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AgentEvent, AgentSession, RunOptions } from '@dirijen/protocol/adapter';
import { type AcpAdapterSpec, defineAcpAdapter, type SubagentFrame } from '../src/index.ts';

const AGENT = new URL('./harness/fake-acp-agent.mjs', import.meta.url).pathname;
const CWD = process.cwd();
const CHILD_METHOD = 'fake/child_update';

/** The harness's child frames, translated the way a wrapper's spec would. */
function childFrame(params: unknown): SubagentFrame | null {
  const record = params as Record<string, unknown> | null | undefined;
  const agentId = typeof record?.['childSessionId'] === 'string' ? record['childSessionId'] : '';
  if (!record || !agentId) return null;
  if (record['type'] === 'status') {
    return {
      agentId,
      events: [
        record['status'] === 'completed'
          ? { type: 'subagent.finished', agentId, status: 'ok' }
          : { type: 'subagent.started', agentId },
      ],
    };
  }
  const update = record['update'] as Record<string, unknown> | undefined;
  const content = update?.['content'] as Record<string, unknown> | undefined;
  if (typeof content?.['text'] !== 'string') return null;
  // Deliberately untagged: stamping `agentId` is the transport's job.
  return { agentId, events: [{ type: 'text.delta', text: content['text'] }] };
}

/** The fake harness's backgrounded shell, typed the way a wrapper's marker would. */
function backgroundMarker(update: Record<string, unknown>): AgentEvent[] | null {
  const kind = String(update['sessionUpdate'] ?? '');
  const content = update['content'] as Record<string, unknown> | undefined;
  const text = typeof content?.['text'] === 'string' ? content['text'] : '';
  if (kind === 'tool_call_update' && String(update['status'] ?? '') === 'completed') {
    const metadata = (update['rawOutput'] as Record<string, unknown> | undefined)?.['metadata'] as
      | Record<string, unknown>
      | undefined;
    if (metadata?.['status'] === 'running' && typeof metadata['shellID'] === 'string') {
      const title = typeof update['title'] === 'string' ? update['title'] : undefined;
      return [
        {
          type: 'task.started',
          taskId: metadata['shellID'],
          kind: 'shell',
          ...(title ? { title } : {}),
        },
      ];
    }
    return null;
  }
  if (kind === 'agent_message_chunk' && text.startsWith('Background command completed')) {
    return [{ type: 'task.finished', taskId: '', status: 'ok' }];
  }
  return null;
}

const spec: AcpAdapterSpec = {
  id: 'fakechild',
  name: 'Fake ACP with children',
  tier: 'T0',
  probe: { binary: 'node', version: { args: ['--version'], regex: /(\d+\.\d+\.\d+)/ } },
  capabilities: { streaming: true, resume: false },
  argv: ['node', AGENT],
  attention: {
    structured: true,
    kinds: ['permission'],
    persistence: 'none',
    policyBinding: false,
    onNoAnswer: 'deny',
  },
  // Announced as the agent's extension, and recognised on the way back in.
  clientMeta: { 'fake/child-updates': true },
  subagents: { method: CHILD_METHOD, frame: childFrame },
  // A vendor retry notice, typed instead of dropped; a backgrounded shell likewise.
  markers: [
    backgroundMarker,
    (update) => {
      const meta = update['_meta'] as Record<string, unknown> | undefined;
      const retry = meta?.['fake/retry'] as Record<string, unknown> | undefined;
      if (!retry) return null;
      return [
        {
          type: 'retry',
          attempt: typeof retry['attempt'] === 'number' ? retry['attempt'] : 1,
          reason: 'rate limited',
          willRetry: true,
        },
      ];
    },
  ],
  auth: { allowed: ['api-key'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
};

const adapter = defineAcpAdapter(spec);

const unanswered = (): RunOptions['attention'] => ({
  canAsk: false,
  interactive: false,
  onNoAnswer: 'deny',
});

const launch = { sessionId: 'core-1', cwd: CWD };

async function turn(session: AgentSession, prompt: string, signal?: AbortSignal): Promise<AgentEvent[]> {
  const events: AgentEvent[] = [];
  for await (const event of session.send({
    sessionId: 'core-1',
    cwd: CWD,
    prompt,
    attention: unanswered(),
    ...(signal !== undefined ? { signal } : {}),
  })) {
    events.push(event);
  }
  return events;
}

test('a live subagent holds the turn open after the parent prompt answers', async () => {
  const session = await adapter.openSession?.(launch);
  assert.ok(session, 'the adapter opens a session');
  try {
    const events = await turn(session, 'subagent');
    const types = events.map((event) => event.type);

    const started = events.find((event) => event.type === 'subagent.started');
    assert.equal(started?.type === 'subagent.started' ? started.agentId : undefined, 'child-1');

    // The child's own text is attributed to it, not to the main thread.
    const childText = events.find((event) => event.type === 'text.delta' && event.agentId === 'child-1');
    assert.ok(childText, `no child text in: ${JSON.stringify(types)}`);

    const finishedAt = types.indexOf('subagent.finished');
    const completedAt = types.lastIndexOf('turn.completed');
    assert.ok(finishedAt >= 0, 'the child reported its own end');
    assert.ok(completedAt > finishedAt, `the turn ended before its subagent did: ${JSON.stringify(types)}`);

    // The harness's own stop reason survives the hold.
    const done = events.findLast((event) => event.type === 'turn.completed');
    assert.equal(done?.type === 'turn.completed' ? done.stopReason : undefined, 'end_turn');

    // Ordering within one turn: parent reply first, child work after it.
    const parentText = events.findIndex((event) => event.type === 'text.delta' && !event.agentId);
    assert.ok(parentText >= 0 && parentText < types.indexOf('subagent.started'));
  } finally {
    await session.close();
  }
});

test('a background task holds the turn open after the prompt answers', async () => {
  const session = await adapter.openSession?.(launch);
  assert.ok(session, 'the adapter opens a session');
  try {
    const events = await turn(session, 'bgjob');
    const types = events.map((event) => event.type);

    const started = events.find((event) => event.type === 'task.started');
    assert.equal(started?.type === 'task.started' ? started.taskId : undefined, 'sh-bg1');
    assert.equal(started?.type === 'task.started' ? started.kind : undefined, 'shell');

    // The completion chunk is delivered inside the SAME turn, and the
    // id-less finish resolves to the task that backgrounded.
    const chunk = events.find(
      (event) => event.type === 'text.delta' && event.text.includes('Background command completed'),
    );
    assert.ok(chunk, `no completion chunk in: ${JSON.stringify(types)}`);
    const finished = events.find((event) => event.type === 'task.finished');
    assert.equal(finished?.type === 'task.finished' ? finished.taskId : undefined, 'sh-bg1');
    assert.equal(finished?.type === 'task.finished' ? finished.status : undefined, 'ok');

    const finishedAt = types.indexOf('task.finished');
    const completedAt = types.lastIndexOf('turn.completed');
    assert.ok(finishedAt >= 0, 'the task reported its end');
    assert.ok(
      completedAt > finishedAt,
      `the turn ended before its background task did: ${JSON.stringify(types)}`,
    );

    // The harness's own stop reason survives the hold.
    const done = events.findLast((event) => event.type === 'turn.completed');
    assert.equal(done?.type === 'turn.completed' ? done.stopReason : undefined, 'end_turn');
  } finally {
    await session.close();
  }
});

test('an abort during a subagent hold frees the long-lived turn immediately', {
  timeout: 10_000,
}, async () => {
  const session = await adapter.openSession?.(launch);
  assert.ok(session, 'the adapter opens a session');
  try {
    const controller = new AbortController();
    const events: AgentEvent[] = [];
    const consuming = (async (): Promise<void> => {
      for await (const event of session.send({
        sessionId: 'core-1',
        cwd: CWD,
        prompt: 'subagent-long',
        attention: unanswered(),
        signal: controller.signal,
      })) {
        events.push(event);
      }
    })();
    consuming.catch(() => undefined);

    // The parent prompt answers at once and the child starts: the turn is
    // now HELD. Interrupt it — before the signal was wired through
    // `send`, nothing freed this turn except the 10-minute ceiling.
    while (!events.some((event) => event.type === 'subagent.started')) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    controller.abort(new Error('interrupt'));
    await assert.rejects(consuming, /interrupt/);

    const finished = events.find((event) => event.type === 'subagent.finished');
    assert.equal(finished?.type === 'subagent.finished' ? finished.agentId : undefined, 'child-long');
    assert.equal(finished?.type === 'subagent.finished' ? finished.status : undefined, 'cancelled');

    // The forgotten child must not hold the NEXT turn on this session open.
    const after = await turn(session, 'hello again');
    const done = after.findLast((event) => event.type === 'turn.completed');
    assert.equal(done?.type === 'turn.completed' ? done.stopReason : undefined, 'end_turn');
  } finally {
    await session.close();
  }
});

test('two background tasks: a marker-less wake infers once, a continuation chunk does not finish the next shell', async () => {
  const session = await adapter.openSession?.(launch);
  assert.ok(session, 'the adapter opens a session');
  try {
    const events = await turn(session, 'bgtwo');
    const types = events.map((event) => event.type);

    const startedIds = events.flatMap((event) => (event.type === 'task.started' ? [event.taskId] : []));
    assert.deepEqual(startedIds, ['sh-1', 'sh-2']);

    const wakeAt = events.findIndex(
      (event) => event.type === 'text.delta' && event.text.includes('Wake one'),
    );
    const continuationAt = events.findIndex(
      (event) => event.type === 'text.delta' && event.text.includes('continuing after the wake'),
    );
    assert.ok(
      wakeAt >= 0 && continuationAt > wakeAt,
      `wake/continuation missing in: ${JSON.stringify(types)}`,
    );

    const finishes = events.flatMap((event) =>
      event.type === 'task.finished'
        ? [{ taskId: event.taskId, status: event.status, at: events.indexOf(event) }]
        : [],
    );
    assert.deepEqual(
      finishes.map((f) => [f.taskId, f.status]),
      [
        ['sh-1', 'ok'],
        ['sh-2', 'ok'],
      ],
      `expected the wake to infer sh-1 only: ${JSON.stringify(finishes)}`,
    );
    // sh-1 was inferred at its wake; sh-2 finished only when its structured
    // completion arrived — AFTER the continuation chunk, not at it.
    assert.ok(
      finishes[0]!.at < wakeAt && finishes[0]!.at < continuationAt,
      'sh-1 inferred at the wake chunk',
    );
    assert.ok(finishes[1]!.at > continuationAt, 'sh-2 must not be finished by the continuation chunk');

    const completedAt = types.lastIndexOf('turn.completed');
    assert.ok(completedAt > finishes[1]!.at, 'the turn ended before the second shell finished');
  } finally {
    await session.close();
  }
});

test('a declared marker types the harness log instead of dropping it', async () => {
  const session = await adapter.openSession?.(launch);
  assert.ok(session, 'the adapter opens a session');
  try {
    const events = await turn(session, 'retry');
    const retry = events.find((event) => event.type === 'retry');
    assert.ok(retry, `no retry event in: ${JSON.stringify(events.map((event) => event.type))}`);
    assert.equal(retry?.type === 'retry' ? retry.attempt : undefined, 2);
    assert.equal(retry?.type === 'retry' ? retry.willRetry : undefined, true);
  } finally {
    await session.close();
  }
});
