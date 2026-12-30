/**
 * Spec-level rule compilation: one `compileRulesForSpec` owns stream framing,
 * attention mode, and side-band hook wiring for one-shot, replay, and
 * long-lived session paths.
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createCtx } from '@dirijen/platform';
import type { AgentEvent, AttentionBinding, RunOptions } from '@dirijen/protocol/adapter';
import {
  compileRulesForSpec,
  defineExecAdapter,
  type ExecAdapterSpec,
  openExecSession,
  replayMapLine,
  str,
  type ToolNormalizerSpec,
} from '../src/index.ts';

const NO_ASK: AttentionBinding = {
  canAsk: false,
  interactive: false,
  onNoAnswer: 'deny',
};

const baseSpec = (overrides: Partial<ExecAdapterSpec> = {}): ExecAdapterSpec => ({
  id: 'framing',
  name: 'Framing Harness',
  probe: { binary: 'node' },
  launch: { argv: ['node', '-e', ''], prompt: { via: 'stdin' } },
  attention: { structured: false, kinds: ['permission'], onNoAnswer: 'deny' },
  auth: { allowed: ['none'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
  rules: [
    { event: 'text.delta', when: (l) => l['type'] === 'chunk', set: { text: (l) => str(l['text']) } },
    {
      event: 'turn.completed',
      when: (l) => l['type'] === 'done',
      set: { stopReason: () => 'end_turn' },
    },
  ],
  ...overrides,
});

const turn = (extra: { cwd?: string; resume?: string } = {}) => ({
  attention: NO_ASK,
  ...extra,
});

test('compileRulesForSpec — streamFormat switches framing and side-band hooks come from the spec', async () => {
  const ndjson = baseSpec();
  assert.deepEqual(await compileRulesForSpec(ndjson, turn())('{"type":"chunk","text":"hi"}'), [
    { type: 'text.delta', text: 'hi' },
  ]);
  assert.deepEqual(await compileRulesForSpec(ndjson, turn())('plain text'), [
    { type: 'raw', transport: 'exec', payload: 'plain text' },
  ]);

  const text = baseSpec({ streamFormat: 'text' });
  assert.deepEqual(await compileRulesForSpec(text, turn())('plain text\n'), [
    { type: 'text.delta', text: 'plain text\n' },
  ]);
  assert.deepEqual(
    await compileRulesForSpec(text, turn())('{"type":"chunk","text":"not parsed"}\n'),
    [{ type: 'text.delta', text: '{"type":"chunk","text":"not parsed"}\n' }],
    'text framing never JSON-parses a line',
  );

  const commands = (l: { [key: string]: unknown }) =>
    l['type'] === 'chunk' && l['commands'] === true ? [{ name: 'help', description: 'Help' }] : undefined;
  const mcp = (l: { [key: string]: unknown }) =>
    l['mcp'] === true
      ? [{ name: 'tracker', status: 'connected' as const, source: 'runtime' as const }]
      : undefined;
  const usage = (l: { [key: string]: unknown }) =>
    typeof l['context'] === 'number' ? { contextTokens: l['context'] } : undefined;
  const quota = (l: { [key: string]: unknown }) =>
    l['quota'] === true
      ? [{ status: 'allowed' as const, windowSeconds: 18_000, usedPercent: 40 }]
      : undefined;
  const tools: ToolNormalizerSpec = {
    classify: ({ name }) => (name === 'read' ? { operation: 'read', label: 'Read' } : undefined),
  };
  const full = baseSpec({
    commands,
    mcp,
    usage,
    quota,
    tools,
    rules: [
      {
        event: 'tool.call',
        when: (l) => l['type'] === 'tool',
        set: {
          id: () => 'c1',
          name: (l) => str(l['name']),
          input: (l) => l['input'],
        },
      },
      ...baseSpec().rules,
    ],
  });

  const sideband = await compileRulesForSpec(
    full,
    turn(),
  )(
    JSON.stringify({
      type: 'chunk',
      text: 'hi',
      context: 17,
      commands: true,
      mcp: true,
      quota: true,
    }),
  );
  assert.deepEqual(
    sideband.map((e) => e.type),
    ['text.delta', 'commands', 'mcp.servers', 'usage', 'quota'],
  );
  const sidebandText = sideband[0]?.type === 'text.delta' ? sideband[0].text : undefined;
  assert.equal(sidebandText, 'hi');

  const toolEvents = await compileRulesForSpec(
    full,
    turn(),
  )(JSON.stringify({ type: 'tool', name: 'read', input: { file_path: '/workspace/a.ts' } }));
  assert.equal(toolEvents[0]?.type, 'tool.call');
  if (toolEvents[0]?.type === 'tool.call') {
    assert.equal(toolEvents[0].activity?.operation, 'read');
    assert.equal(toolEvents[0].activity?.label, 'Read');
  }

  const structured = baseSpec({
    attention: { structured: true, kinds: ['permission'], onNoAnswer: 'deny' },
  });
  const replies: string[] = [];
  const ask = JSON.stringify({ type: 'permission_request', id: 'p1', title: 'Run?' });
  assert.deepEqual(
    await compileRulesForSpec(structured, {
      attention: {
        ...NO_ASK,
        canAsk: true,
        interactive: true,
        onRequest: async () => ({ type: 'approved' }),
      },
    })(ask, (data) => replies.push(data)),
    [],
  );
  assert.match(replies[0] ?? '', /"type":"permission_response"/);
  // The harness gets ITS id back, whatever core calls the ask publicly.
  assert.match(replies[0] ?? '', /"id":"p1"/);
  assert.match(replies[0] ?? '', /"approved"/);

  const replay = replayMapLine(full, { cwd: '/workspace' });
  assert.deepEqual(await replay('{"type":"chunk","text":"hi","context":17}'), [
    { type: 'text.delta', text: 'hi' },
    { type: 'usage', contextTokens: 17 },
  ]);
  assert.deepEqual(await replayMapLine(text)('plain text'), [{ type: 'text.delta', text: 'plain text' }]);
});

test('compileRulesForSpec — exec, replay, and long-lived session share spec streamFormat framing', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-exec-rules-'));
  const script = join(dir, 'frame-agent.mjs');
  await writeFile(
    script,
    `import { createInterface } from 'node:readline';
     const rl = createInterface({ input: process.stdin });
     rl.once('line', () => {
       process.stdout.write('plain-frame\\n', () => process.exit(0));
     });`,
    'utf8',
  );

  const spec = baseSpec({
    streamFormat: 'text',
    launch: { argv: ['node', script], prompt: { via: 'stdin' } },
    session: { turnFrame: (prompt) => ({ type: 'turn', prompt }) },
  });
  const ctx = createCtx({ quiet: true });
  try {
    const replay = replayMapLine(spec, { cwd: dir });
    assert.deepEqual(await replay('plain-frame'), [{ type: 'text.delta', text: 'plain-frame' }]);

    const adapter = defineExecAdapter(spec, { ctx });
    const runEvents: AgentEvent[] = [];
    for await (const event of adapter.run({
      sessionId: 's-run',
      cwd: dir,
      prompt: 'hello',
      attention: NO_ASK,
    } satisfies RunOptions)) {
      runEvents.push(event);
    }
    assert.deepEqual(runEvents[0], { type: 'text.delta', text: 'plain-frame' });
    assert.equal(
      runEvents.some((event) => event.type === 'raw'),
      false,
      'exec framing must not fall back to raw JSON events',
    );

    const session = await openExecSession(ctx, spec, { sessionId: 's-session', cwd: dir });
    try {
      const sessionEvents: AgentEvent[] = [];
      for await (const event of session.send({
        sessionId: 's-session',
        cwd: dir,
        prompt: 'hello',
        attention: NO_ASK,
      })) {
        sessionEvents.push(event);
      }
      assert.deepEqual(sessionEvents[0], { type: 'text.delta', text: 'plain-frame' });
      assert.equal(
        sessionEvents.some((event) => event.type === 'raw'),
        false,
        'long-lived sessions honor spec.streamFormat instead of hardcoding ndjson',
      );
    } finally {
      await session.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
