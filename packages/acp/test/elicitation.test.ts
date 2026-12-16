/**
 * A form ask (`elicitation/create`) is a REQUEST from the agent that BLOCKS the
 * turn until it is answered — opencode's `question` tool is the common case.
 *
 * Two failure modes matter, and they are opposite:
 *   - a client that advertises the capability but cannot show the form leaves the
 *     turn hanging, and
 *   - a client that never answers leaves the harness cancelling its own question
 *     and telling the model to guess (what opencode does when the capability is
 *     absent: `The question couldn't be shown to the user in this client`).
 *
 * So: answer with the values when someone can answer, and answer `cancel` in
 * every other case. Never silence.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type {
  AgentEvent,
  AttentionOutcome,
  AttentionRequestDraft,
  RunOptions,
} from '@dirijen/protocol/adapter';
import {
  type AcpAdapterSpec,
  defineAcpAdapter,
  ELICITATION_METHOD,
  elicitationResult,
} from '../src/index.ts';

const AGENT = new URL('./harness/fake-acp-agent.mjs', import.meta.url).pathname;
const CWD = process.cwd();

const spec: AcpAdapterSpec = {
  id: 'fakeform',
  name: 'Fake ACP with forms',
  tier: 'T0',
  probe: { binary: 'node', version: { args: ['--version'], regex: /(\d+\.\d+\.\d+)/ } },
  capabilities: { streaming: true, resume: false },
  argv: ['node', AGENT],
  attention: {
    structured: true,
    kinds: ['permission', 'form'],
    persistence: 'none',
    policyBinding: false,
    onNoAnswer: 'deny',
  },
  elicitations: {
    // Announced verbatim in `initialize.clientCapabilities.elicitation`.
    capabilities: { form: {} },
    ask: (params) => {
      const record = params as Record<string, unknown>;
      return {
        kind: 'form',
        title: String(record['message'] ?? 'The agent needs a form'),
        schema: record['requestedSchema'],
        behaviour: 'blocking',
        canDefer: false,
        native: params,
      };
    },
  },
  auth: { allowed: ['api-key'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
};

const adapter = defineAcpAdapter(spec);
const launch = { sessionId: 'core-1', cwd: CWD };

/** A human who is present: every ask is recorded and answered with `answer`. */
function answeredBy(
  seen: AttentionRequestDraft[],
  answer: (draft: AttentionRequestDraft) => Promise<AttentionOutcome>,
): RunOptions['attention'] {
  return {
    canAsk: true,
    interactive: true,
    onNoAnswer: 'deny',
    onRequest: async (draft) => {
      seen.push(draft);
      return answer(draft);
    },
  };
}

async function turn(prompt: string, attention: RunOptions['attention']): Promise<AgentEvent[]> {
  const session = await adapter.openSession?.(launch);
  assert.ok(session, 'the adapter opens a session');
  const events: AgentEvent[] = [];
  try {
    for await (const event of session.send({ sessionId: 'core-1', cwd: CWD, prompt, attention })) {
      events.push(event);
    }
  } finally {
    await session.close();
  }
  return events;
}

const text = (events: AgentEvent[]): string =>
  events.flatMap((event) => (event.type === 'text.delta' ? [event.text] : [])).join('');

test('a filled form reaches the harness, and the turn resumes in place', async () => {
  const seen: AttentionRequestDraft[] = [];
  const attention = answeredBy(seen, async () => ({
    type: 'submitted',
    values: { colour: 'green' },
  }));

  const events = await turn('form please', attention);

  assert.equal(seen.length, 1, 'asked exactly once');
  const draft = seen[0];
  assert.equal(draft?.kind, 'form');
  assert.equal(draft?.title, 'Questions');
  assert.equal(draft?.behaviour, 'blocking', 'the harness is waiting, not ending the turn');
  assert.equal(draft?.canDefer, false);
  const schema = draft?.schema as { properties?: Record<string, unknown>; required?: string[] };
  assert.deepEqual(schema.required, ['colour']);
  assert.deepEqual(
    (schema.properties?.['colour'] as { enum?: string[] } | undefined)?.enum,
    ['red', 'green'],
    'the agent’s own schema reaches the client untouched',
  );

  // The harness saw the values it asked for, and the turn finished normally.
  assert.match(text(events), /form=accept colour=green/);
  const done = events.findLast((event) => event.type === 'turn.completed');
  assert.equal(done?.type === 'turn.completed' ? done.stopReason : undefined, 'end_turn');
});

test('with nobody able to answer, the form is cancelled instead of hanging', async () => {
  // Structured channel, but no intercept: the CI / one-shot case.
  const attention: RunOptions['attention'] = { canAsk: false, interactive: false, onNoAnswer: 'deny' };

  const events = await turn('form please', attention);

  assert.match(text(events), /form=cancel colour=-/, 'the agent was told, not left waiting');
  const done = events.findLast((event) => event.type === 'turn.completed');
  assert.ok(done, 'the turn still ends');
});

test('a rejected form is a cancel, and a submitted one is the values', () => {
  // The wire shape is the protocol's, so it is asserted once, here.
  assert.deepEqual(elicitationResult({ type: 'submitted', values: { a: 'b' } }), {
    action: 'accept',
    content: { a: 'b' },
  });
  for (const outcome of [
    { type: 'rejected' },
    { type: 'cancelled' },
    { type: 'timed_out' },
    { type: 'deferred' },
  ] as const) {
    assert.deepEqual(elicitationResult(outcome), { action: 'cancel' });
  }
  assert.equal(ELICITATION_METHOD, 'elicitation/create');
});
