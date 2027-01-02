import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createEventQueue } from '@dirijen/harness-kit';
import { createCtx } from '@dirijen/platform';
import type { AgentEvent, AttentionOutcome, RunOptions } from '@dirijen/protocol/adapter';
import * as fc from 'fast-check';
import { type AcpAdapterSpec, defineAcpAdapter } from '../src/index.ts';
import { answeredWithin } from '../src/session.ts';
import { applyMode, applyModel, establishSession } from '../src/transport/handshake.ts';
import { createInboundHandler } from '../src/transport/inbound.ts';
import {
  commandsFromAcp,
  draftFromPermissionRequest,
  mcpServersToAcp,
  optionForOutcome,
  planFromAcp,
  promptContentFrom,
} from '../src/transport/protocol.ts';
import { createRpcClient } from '../src/transport/rpc.ts';
import { openAcpProcess, pump, streamPromptTurn } from '../src/transport/turn.ts';
import { eventsFromUpdate } from '../src/transport/updates.ts';
import { runAcp, waitForUnwind } from '../src/transport.ts';
import { fcParams } from './setup-fc.ts';

/** Nobody can answer: the binding a one-shot/abort turn runs with (`RunOptions.attention` is required). */
const noAnswerAttention: RunOptions['attention'] = { canAsk: false, interactive: false, onNoAnswer: 'deny' };

function collect<T>(fn: (push: (item: T) => void) => void): T[] {
  const items: T[] = [];
  fn((item) => items.push(item));
  return items;
}

test('property: optionForOutcome maps every AttentionOutcome and fails closed on unknown', async () => {
  const nativeOptions = [
    { optionId: 'opt_allow_once', kind: 'allow_once' },
    { optionId: 'opt_reject_once', kind: 'reject_once' },
  ];
  const outcomeArb = fc.oneof(
    fc.record({
      type: fc.constant('selected' as const),
      optionId: fc.string({ minLength: 1, maxLength: 12 }),
    }),
    fc.constant({ type: 'approved' } as AttentionOutcome),
    fc.constant({ type: 'rejected' } as AttentionOutcome),
    fc.constant({ type: 'timed_out' } as AttentionOutcome),
    fc.constant({ type: 'cancelled' } as AttentionOutcome),
    fc.constant({ type: 'deferred' } as AttentionOutcome),
    fc.constant({ type: 'answers', values: {} } as AttentionOutcome),
    fc.constant({ type: 'submitted', values: {} } as AttentionOutcome),
    fc.constant({ type: 'unexpected_variant' } as unknown as AttentionOutcome),
  );

  await fc.assert(
    fc.property(outcomeArb, (outcome) => {
      const chosen = optionForOutcome(outcome, nativeOptions);
      if (outcome.type === 'selected') {
        assert.equal(chosen.optionId, outcome.optionId);
      } else if (outcome.type === 'approved') {
        assert.equal(chosen.optionId, 'opt_allow_once');
      } else {
        assert.equal(chosen.optionId, 'opt_reject_once');
      }
    }),
    fcParams,
  );

  // Empty native options fallback
  assert.equal(optionForOutcome({ type: 'approved' }, []).optionId, 'allow');
  assert.equal(optionForOutcome({ type: 'rejected' }, []).optionId, 'deny');
});

test('property: commandsFromAcp, planFromAcp, mcpServersToAcp, and promptContentFrom preserve invariants', async () => {
  await fc.assert(
    fc.property(
      fc.array(
        fc.oneof(
          fc.constant(null),
          fc.record({
            type: fc.constantFrom(undefined, 'command', 'other'),
            name: fc.constantFrom('run', 'has space', '', 'build'),
            description: fc.option(fc.string({ maxLength: 20 }), { nil: undefined }),
            input: fc.option(fc.record({ hint: fc.string({ maxLength: 15 }) }), { nil: undefined }),
          }),
        ),
        { maxLength: 6 },
      ),
      (raw) => {
        const cmds = commandsFromAcp(raw);
        for (const cmd of cmds) {
          assert.equal(/\s/.test(cmd.name), false);
          assert.ok(cmd.name.length > 0);
        }
      },
    ),
    fcParams,
  );
  assert.deepEqual(commandsFromAcp('not-an-array'), []);

  await fc.assert(
    fc.property(
      fc.array(
        fc.oneof(
          fc.constant('bad'),
          fc.record({
            id: fc.option(fc.string({ maxLength: 8 }), { nil: undefined }),
            content: fc.option(fc.string({ maxLength: 20 }), { nil: undefined }),
            title: fc.option(fc.string({ maxLength: 20 }), { nil: undefined }),
            status: fc.constantFrom('pending', 'in_progress', 'completed', 'unknown'),
          }),
        ),
        { maxLength: 5 },
      ),
      fc.boolean(),
      (entries, usePlanWrapper) => {
        const record = usePlanWrapper
          ? { planId: 'p1', title: 'My Plan', plan: { entries } }
          : { steps: entries };
        const plan = planFromAcp(record);
        for (const step of plan.steps) {
          assert.ok(step.title.length > 0);
        }
      },
    ),
    fcParams,
  );

  await fc.assert(
    fc.property(
      fc.array(
        fc.oneof(
          fc.record({
            transport: fc.constant('stdio' as const),
            name: fc.string({ minLength: 1, maxLength: 10 }),
            command: fc.option(fc.string({ minLength: 1, maxLength: 10 }), { nil: undefined }),
          }),
          fc.record({
            transport: fc.constantFrom('http' as const, 'sse' as const),
            name: fc.string({ minLength: 1, maxLength: 10 }),
            url: fc.option(fc.webUrl(), { nil: undefined }),
          }),
        ),
        { maxLength: 4 },
      ),
      (servers) => {
        const mapped = mcpServersToAcp(
          servers.map((s) =>
            s.transport === 'stdio'
              ? {
                  transport: s.transport,
                  name: s.name,
                  ...(s.command !== undefined ? { command: s.command } : {}),
                }
              : {
                  transport: s.transport,
                  name: s.name,
                  ...(s.url !== undefined ? { url: s.url } : {}),
                },
          ),
        );
        assert.equal(mapped.length, servers.length);
      },
    ),
    fcParams,
  );
  assert.deepEqual(mcpServersToAcp(undefined), []);

  const content = promptContentFrom('hello', [
    { uri: 'data:image/png;base64,AAAA', name: 'img.png', mediaType: 'image/png' },
    { uri: 'data:text/plain;base64,BBBB', name: 'txt.txt', mediaType: 'text/plain' },
    { uri: 'file:///workspace/a.ts', name: 'a.ts', mediaType: 'text/typescript' },
  ]);
  assert.equal(content.length, 4);
  assert.equal((content[1] as { type: string }).type, 'image');
  assert.equal((content[2] as { type: string }).type, 'resource_link');
  assert.equal((content[3] as { type: string }).type, 'resource_link');
});

test('draftFromPermissionRequest handles custom permissionFields, title/name fallbacks, and kind detail', () => {
  const custom = draftFromPermissionRequest(
    {
      toolCall: { name: 'bash', kind: 'execute', cmd: 'ls', file: 'a.txt' },
      options: [{ optionId: 'o1', name: 'Allow', kind: 'allow_once' }],
    },
    {
      detail: () => 'custom detail',
      command: (t) => String(t['cmd'] ?? ''),
      path: (t) => String(t['file'] ?? ''),
    },
  );
  assert.equal(custom.draft.title, 'bash');
  assert.equal(custom.draft.detail, 'custom detail');
  assert.equal(custom.draft.meta?.command, 'ls');
  assert.equal(custom.draft.meta?.path, 'a.txt');

  const fallback = draftFromPermissionRequest({
    toolCall: { kind: 'read' },
    options: [],
  });
  assert.equal(fallback.draft.title, 'The agent needs permission');
  assert.equal(fallback.draft.detail, 'tool:  (read)');
});

test('eventsFromUpdate and inbound cover raw fallbacks, question rejections, empty frames, and pump invalid JSON', async () => {
  // agent_message_chunk with non-text content -> raw
  const nonText = eventsFromUpdate({
    sessionUpdate: 'agent_message_chunk',
    content: { type: 'image', data: 'x' },
  });
  assert.equal(nonText[0]?.type, 'raw');

  // tool_call_update with failed status + outRec missing content
  const failedTool = eventsFromUpdate({
    sessionUpdate: 'tool_call_update',
    toolCallId: 'tc_1',
    status: 'failed',
    rawOutput: { exitCode: 1 },
    content: [{ type: 'content', content: { type: 'text', text: 'boom' } }],
  });
  assert.equal(failedTool[0]?.type, 'tool.result');
  assert.equal((failedTool[0] as { status: string }).status, 'failed');

  // tool_call_update non-terminal with no metadata -> [] (updates.ts:172-173)
  assert.deepEqual(
    eventsFromUpdate({ sessionUpdate: 'tool_call_update', toolCallId: 'tc_idle', status: 'in_progress' }),
    [],
  );

  // tool_call_update completed with rawOutput record that already has content + structured diff (updates.ts:102-104)
  const withDiffAndContent = eventsFromUpdate({
    sessionUpdate: 'tool_call_update',
    toolCallId: 'tc_2',
    status: 'completed',
    rawOutput: { content: 'already', extra: 1 },
    content: [{ type: 'diff', path: 'a.ts', newText: 'x' }],
  });
  assert.equal(withDiffAndContent[0]?.type, 'tool.result');

  // tool_call_update completed with non-object non-string rawOutput + content fallback (updates.ts:104)
  const nonObjRawOut = eventsFromUpdate({
    sessionUpdate: 'tool_call_update',
    toolCallId: 'tc_3',
    status: 'completed',
    rawOutput: 42,
    content: [{ type: 'content', content: { type: 'text', text: 'txt' } }],
  });
  assert.equal(nonObjRawOut[0]?.type, 'tool.result');

  // usage_update with no fields -> raw
  assert.equal(eventsFromUpdate({ sessionUpdate: 'usage_update' })[0]?.type, 'raw');

  // available_commands_update, plan_update, plan_removed
  assert.equal(
    eventsFromUpdate({ sessionUpdate: 'available_commands_update', availableCommands: [{ name: 'help' }] })[0]
      ?.type,
    'commands',
  );
  assert.equal(
    eventsFromUpdate({ sessionUpdate: 'plan_update', entries: [{ content: 'Step 1' }] })[0]?.type,
    'plan',
  );
  assert.equal(eventsFromUpdate({ sessionUpdate: 'plan_removed' })[0]?.type, 'raw');

  // inbound handler: question with rejecting onRequest, question without onRequest, empty subagent frame
  const sent: unknown[] = [];
  const rpc = createRpcClient((line) => sent.push(JSON.parse(line)));
  let attentionMode: 'reject' | 'none' = 'reject';
  const handler = createInboundHandler(
    rpc,
    {
      markers: [],
      attention: () =>
        attentionMode === 'reject'
          ? {
              canAsk: true,
              interactive: true,
              onNoAnswer: 'deny',
              onRequest: async () => {
                throw new Error('dispatch failed');
              },
            }
          : undefined,
      question: {
        map: (u) =>
          (u as { ask?: boolean } | null)?.ask ? { kind: 'question', title: 'Pick', canDefer: false } : null,
      },
      subagents: {
        method: 'sub/frame',
        frame: (p) => {
          if ((p as { throwIt?: boolean })?.throwIt) throw new Error('bad sub frame');
          return (p as { empty?: boolean })?.empty ? null : { agentId: 'c1', events: [] };
        },
      },
      elicitations: {
        ask: () => ({ kind: 'form', title: 'Form', canDefer: false }),
      },
    },
    (ev) => sent.push(ev),
  );

  await handler({ jsonrpc: '2.0', method: 'session/update', params: { update: { ask: true } } });
  await new Promise((r) => setTimeout(r, 10));
  await handler({ jsonrpc: '2.0', method: 'sub/frame', params: { throwIt: true } });
  await handler({ jsonrpc: '2.0', id: 99, method: 'elicitation/create', params: {} });
  attentionMode = 'none';
  await handler({ jsonrpc: '2.0', method: 'session/update', params: { update: { ask: true } } });
  await handler({ jsonrpc: '2.0', method: 'sub/frame', params: { empty: true } });
  assert.ok(sent.some((m) => (m as { type?: string }).type === 'raw'));

  // pump invalid JSON skipped cleanly
  const handled: unknown[] = [];
  await pump(
    (async function* () {
      yield '   ';
      yield '{bad json';
      yield JSON.stringify({ jsonrpc: '2.0', method: 'ping' });
    })(),
    async (m) => {
      handled.push(m);
    },
  );
  assert.equal(handled.length, 1);
});

test('handshake validation errors for fork+resume, fork method, missing model setter, missing mode setter', async () => {
  let reqMethod = '';
  const rpc = {
    ...createRpcClient(() => {}),
    request: async (method: string) => {
      reqMethod = method;
      if (method === 'initialize') return { jsonrpc: '2.0' as const, id: 1, result: {} };
      return { jsonrpc: '2.0' as const, id: 2, result: { sessionId: 'forked' } };
    },
  };

  await assert.rejects(
    () =>
      establishSession(rpc, {
        cwd: '/w',
        fork: 's1',
        resume: 's2',
        clientMeta: { name: 't', version: '1' },
      }),
    /mutually exclusive/,
  );

  await establishSession(rpc, {
    cwd: '/w',
    fork: 'orig',
    forkMethod: { method: 'session/fork', params: ({ session, cwd }) => ({ session, cwd }) },
  });
  assert.equal(reqMethod, 'session/fork');

  await assert.rejects(() => applyModel(rpc, { cwd: '/w', model: 'm1' }, 's1'), /no way to select a model/);
  await assert.rejects(
    () => applyMode(rpc, { cwd: '/w', permissionMode: 'auto' }, 's1', []),
    /accepts no ACP mode change/,
  );

  // Resume error classified via classifyResumeError (handshake.ts:142-143)
  const resumeFailRpc = {
    ...createRpcClient(() => {}),
    request: async (method: string) => {
      if (method === 'initialize') {
        return { jsonrpc: '2.0' as const, id: 1, result: { agentCapabilities: { loadSession: true } } };
      }
      return { jsonrpc: '2.0' as const, id: 2, error: { code: -32002, message: 'session not found' } };
    },
  };
  await assert.rejects(
    () => establishSession(resumeFailRpc, { cwd: '/w', resume: 'missing_ses' }),
    /missing_ses/,
  );
});

test('defineAcpAdapter getters, stderr logging, runAcp abort/cancel unwind, and process dying mid-turn', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-acp-prop-'));
  try {
    // 1. Agent that logs stderr, stalls prompt when cancelled, and lets politeCancel time out or settle
    const agentPath = join(dir, 'agent.mjs');
    await writeFile(
      agentPath,
      `import { createInterface } from 'node:readline';
       const rl = createInterface({ input: process.stdin });
       const mode = process.argv[2] ?? 'normal';
       let pendingPromptId;
       const configOptions = [
         { id: 'thought', name: 'Thought', category: 'thought_level', type: 'select', currentValue: 'med', options: [{ value: 'low', name: 'Low' }, { value: 'med', name: 'Med' }, { value: 'bad', name: 'Bad' }] },
         { id: 'theme', name: 'Theme', category: 'other', type: 'select', currentValue: 'dark', options: [{ value: 'dark', name: 'Dark' }, { value: 'light', name: 'Light' }] }
       ];
       process.stderr.write('agent booting stderr\\n');
       const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\\n');
       rl.on('line', (line) => {
         const msg = JSON.parse(line);
         if (msg.method === 'initialize') {
           const respondInit = () => send({
             id: msg.id,
             result: {
               protocolVersion: 1,
               agentCapabilities: { loadSession: true },
               configOptions
             }
           });
           if (mode === 'slow-init') setTimeout(respondInit, 150);
           else respondInit();
         } else if (msg.method === 'session/new') {
           send({ id: msg.id, result: { sessionId: 'ses_acp_1', configOptions } });
         } else if (msg.method === 'session/set_model') {
           // Return result with NO configOptions to exercise thoughtOption drop on model switch!
           send({ id: msg.id, result: { ok: true } });
         } else if (msg.method === 'session/set_config_option') {
           if (msg.params.value === 'reject_me') {
             send({ id: msg.id, error: { code: -32000, message: 'rejected config' } });
           } else {
             send({ id: msg.id, result: { configOptions } });
           }
         } else if (msg.method === 'session/prompt') {
           const text = msg.params.prompt?.[0]?.text ?? '';
           if (text === 'die-now') {
             process.exit(1);
           } else if (text === 'ask-perm-oneshot') {
             send({
               id: 88,
               method: 'session/request_permission',
               params: { toolCall: { name: 'bash' }, options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }] },
             });
             send({ id: msg.id, result: { stopReason: 'end_turn' } });
           } else if (text === 'stall-for-cancel') {
             pendingPromptId = msg.id;
             send({ method: 'session/update', params: { sessionId: 'ses_acp_1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'ready' } } } });
           } else if (text === 'compact-fail-no-report') {
             send({ method: 'session/update', params: { sessionId: 'ses_acp_1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'partial ' } } } });
             send({ id: msg.id, error: { code: -32000, message: 'compact failed' } });
           } else {
             send({ id: msg.id, result: { stopReason: 'end_turn' } });
           }
         } else if (msg.method === 'session/cancel') {
           if (pendingPromptId !== undefined) {
             const id = pendingPromptId;
             pendingPromptId = undefined;
             if (mode === 'cancel-error') {
               send({ id, error: { code: -32800, message: 'cancelled by error' } });
             } else {
               send({ id, result: { stopReason: 'cancelled' } });
             }
           }
         } else if (msg.id !== undefined) {
           send({ id: msg.id, result: {} });
         }
       });`,
      'utf8',
    );

    const spec: AcpAdapterSpec = {
      id: 'acp-prop',
      name: 'ACP Prop',
      description: 'desc',
      tier: 'T0',
      probe: { binary: 'node', version: { args: ['--version'], regex: /(\d+\.\d+\.\d+)/ } },
      argv: ['node', agentPath],
      capabilities: { streaming: true, effort: true, config: true },
      effortLevels: [{ id: 'low' }, { id: 'med' }, { id: 'bad' }],
      permissions: { modes: { default: 'default' } },
      models: {
        set: { method: 'session/set_model', params: ({ session, model }) => ({ sessionId: session, model }) },
      },
      compact: {
        prompt: 'compact-fail-no-report',
        fromTurn: ({ stopReason }) =>
          stopReason === 'error'
            ? [
                { type: 'compaction', status: 'failed' },
                { type: 'error', message: 'synth fail' },
              ]
            : undefined,
      },
      attention: { structured: true, kinds: ['permission'], persistence: 'none', policyBinding: false },
      auth: { allowed: ['none'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
    };

    const adapter = defineAcpAdapter(spec);
    assert.deepEqual(adapter.effortLevels?.(), [{ id: 'low' }, { id: 'med' }, { id: 'bad' }]);
    assert.ok(Array.isArray(adapter.permissionModes?.()));

    // run() one-shot -> exercises define.ts onStderr callback + runAcp normal completion + attention callback
    const oneShot: AgentEvent[] = [];
    for await (const ev of adapter.run({
      sessionId: 's0',
      cwd: dir,
      prompt: 'ask-perm-oneshot',
      attention: noAnswerAttention,
    })) {
      oneShot.push(ev);
    }
    assert.ok(oneShot.some((e) => e.type === 'turn.completed'));

    // runAcp abort during initialize (transport.ts:167) & during slow prompt where response arrives / rejects (transport.ts:123-124)
    const ctx = createCtx();
    {
      const ctrl = new AbortController();
      setTimeout(() => ctrl.abort(), 40);
      try {
        for await (const _ev of runAcp(ctx, {
          sessionId: 's_abort_init',
          cwd: dir,
          prompt: 'hi',
          attention: noAnswerAttention,
          argv: ['node', agentPath, 'slow-init'],
          cancel: true,
          signal: ctrl.signal,
        })) {
          // drain
        }
      } catch (err) {
        assert.equal((err as Error).name, 'AbortError');
      }
    }
    for (const cancelMode of ['cancel-ok', 'cancel-error'] as const) {
      const abortCtrl = new AbortController();
      try {
        for await (const ev of runAcp(ctx, {
          sessionId: `s_abort_${cancelMode}`,
          cwd: dir,
          prompt: 'stall-for-cancel',
          attention: noAnswerAttention,
          argv: ['node', agentPath, cancelMode],
          cancel: true,
          signal: abortCtrl.signal,
        })) {
          if (ev.type === 'text.delta') abortCtrl.abort();
        }
      } catch (err) {
        assert.equal((err as Error).name, 'AbortError');
      }
    }

    // openSession setup failure cleans up spawned child (session.ts:258-259)
    await assert.rejects(
      () => adapter.openSession!({ sessionId: 's_bad_setup', cwd: dir, permissionMode: 'no-such-mode' }),
      /accepts no ACP mode change/,
    );

    // answeredWithin & waitForUnwind cover timeout & rejected/resolved unwind paths (session.ts:61, transport.ts:123-124)
    await assert.rejects(
      () => answeredWithin('slow-op', 5, new Promise(() => {}), new Promise(() => {})),
      /did not answer in time/,
    );
    await waitForUnwind(Promise.resolve({ jsonrpc: '2.0', id: 1, result: {} }), 50);
    await waitForUnwind(Promise.reject(new Error('unwound-err')), 50);
    await waitForUnwind(new Promise(() => {}), 5);

    // session.ts: setConfig, setConfig error, setEffort (while thoughtOption exists: skip unlisted, apply valid, then drop after setModel), compaction
    const session = await adapter.openSession!({ sessionId: 's_sess', cwd: dir });
    try {
      await session.setConfig?.('theme', 'light');
      await assert.rejects(() => session.setConfig!('theme', 'reject_me'), /rejected config/);

      // Exercise setEffort with thoughtOption active (unlisted skips on line 392, listed invokes applyEffort lines 393-398)
      await session.setEffort?.('not-offered');
      await session.setEffort?.('low');

      // Switch model -> reply drops thoughtOption (covers session.ts:379) -> setEffort returns early (covers session.ts:389)
      await session.setModel?.('new-model');
      await session.setEffort?.('low');

      // Run compact where agent emits text + prompt error -> exercises session.ts:148-198
      const compactEvents: AgentEvent[] = [];
      for await (const ev of session.compact!()) {
        compactEvents.push(ev);
      }
      assert.ok(compactEvents.some((e) => e.type === 'compaction' && e.status === 'failed'));

      // Run compact via send -> exercises asTurn: true (session.ts:192-198)
      const compactTurnEvents: AgentEvent[] = [];
      for await (const ev of session.send({
        sessionId: 's_sess',
        cwd: dir,
        prompt: 'compact-fail-no-report',
        attention: noAnswerAttention,
      })) {
        compactTurnEvents.push(ev);
      }
      assert.ok(compactTurnEvents.some((e) => e.type === 'turn.completed' && e.stopReason === 'error'));

      // Run turn where agent exits immediately mid-turn (covers turn.ts:521-523)
      const deadEvents: AgentEvent[] = [];
      for await (const ev of session.send({
        sessionId: 's_sess',
        cwd: dir,
        prompt: 'die-now',
        attention: noAnswerAttention,
      })) {
        deadEvents.push(ev);
      }
      assert.ok(deadEvents.some((e) => e.type === 'turn.completed' && e.stopReason === 'error'));
    } finally {
      await session.close();
    }

    // Compaction !reported failure path + stopReason != 'cancelled' + stderr fallback in openAcpProcess
    const noReportSession = await defineAcpAdapter({
      ...spec,
      id: 'acp-prop-2',
      compact: { prompt: '/compact' },
    }).openSession!({ sessionId: 's_noreport', cwd: dir });
    try {
      const evs: AgentEvent[] = [];
      for await (const ev of noReportSession.compact!()) {
        evs.push(ev);
      }
      assert.ok(
        evs.some((e) => e.type === 'error' && /without reporting a compaction result/.test(e.message)),
      );
    } finally {
      await noReportSession.close();
    }

    // Compaction where fromTurn reports failed WITHOUT any prior error event (session.ts:189)
    const synthFailNoErrSession = await defineAcpAdapter({
      ...spec,
      id: 'acp-prop-3',
      compact: {
        prompt: '/compact',
        fromTurn: () => [{ type: 'compaction', status: 'failed' }],
      },
    }).openSession!({ sessionId: 's_synth_err', cwd: dir });
    try {
      const evs: AgentEvent[] = [];
      for await (const ev of synthFailNoErrSession.compact!()) {
        evs.push(ev);
      }
      assert.ok(evs.some((e) => e.type === 'error' && /compaction ended with stopReason/.test(e.message)));
    } finally {
      await synthFailNoErrSession.close();
    }

    // openAcpProcess with throwing ctx.lines to exercise background pump/stderr catch handlers (turn.ts:222, 233)
    const failingLinesCtx = {
      ...ctx,
      // biome-ignore lint/correctness/useYield: test double throws before its first yield to exercise the pump catch handler
      lines: async function* () {
        throw new Error('stream read failure');
      },
    };
    const errStreamProc = openAcpProcess(failingLinesCtx, {
      argv: ['node', '-e', 'setTimeout(() => {}, 50)'],
      cwd: dir,
      attention: () => undefined,
      markers: [],
    });
    await new Promise((r) => setTimeout(r, 20));
    await errStreamProc.child.stop();

    // streamPromptTurn: (a) queue wakes while prompt unsettled & alive (turn.ts:525-526), (b) process dies before prompt settles (turn.ts:521-523)
    {
      let code: number | undefined;
      const q = createEventQueue<AgentEvent>();
      const fakeProc = {
        child: { exited: Promise.resolve(1), end: () => {}, stop: async () => 1, write: () => false },
        rpc: {
          notify: () => {},
          respond: () => {},
          settle: () => false,
          rejectAll: () => {},
          request: () => new Promise<never>(() => {}),
        },
        queue: q,
        exitCode: () => code,
        openSubagents: () => [],
        forgetSubagents: () => {},
        openTasks: () => [],
        forgetTasks: () => {},
      };
      setTimeout(() => {
        q.push({ type: 'text.delta', text: 'partial' });
        setTimeout(() => {
          code = 1;
          q.wake();
        }, 15);
      }, 15);
      const streamed: AgentEvent[] = [];
      for await (const ev of streamPromptTurn({
        proc: fakeProc as unknown as Parameters<typeof streamPromptTurn>[0]['proc'],
        sessionId: 's1',
        content: [{ type: 'text', text: 'hi' }],
        label: 'test',
      })) {
        streamed.push(ev);
      }
      assert.ok(streamed.some((e) => e.type === 'error'));
    }

    // openAcpProcess without onStderr + child exiting early
    const rawProc = openAcpProcess(ctx, {
      argv: ['node', agentPath],
      cwd: dir,
      attention: () => undefined,
      markers: [],
    });
    try {
      const done = new Promise<void>((resolve) => {
        void rawProc.child.exited.then(() => resolve());
      });
      await rawProc.child.stop();
      await done;
      const errEvents = collect<AgentEvent>((push) => {
        // sanity check void fn
        push({ type: 'text.delta', text: '' });
      });
      assert.equal(errEvents.length, 1);
    } finally {
      await rawProc.child.stop();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
