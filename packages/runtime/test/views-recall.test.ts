/**
 * Recall 2.0 runtime tests: stable-line views, pointers, redaction, automatic
 * skill-independent recall, compaction recovery, native transcript fallback,
 * and fail-open behavior. Synthetic values only.
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Block, Message, RecallConfig } from '@dirijen/protocol';
import { type AgentAdapter, defineAdapter } from '@dirijen/protocol/adapter';
import * as fc from 'fast-check';
import { createDirijen } from '../src/runtime.ts';
import {
  buildSessionView,
  compileTranscript,
  createTranscriptCompiler,
  resolveCompiledPointer,
} from '../src/views/compiler.ts';
import { buildTranscriptIr, SEP } from '../src/views/ir.ts';
import {
  compileSafePattern,
  findMatches,
  lowerAdaptive,
  patternFor,
  pointerRef,
} from '../src/views/lower.ts';
import { countTokens, emitDict, truncateTokens } from '../src/views/tokenizer.ts';
import { fcParams } from './setup-fc.ts';

const SESSION_ID = 'ses_abc';

function message(seq: number, role: Message['role'], blocks: Block[]): Message {
  return {
    id: `msg_${seq}`,
    sessionId: SESSION_ID,
    seq,
    at: 1_700_000_000_000 + seq * 1000,
    role,
    blocks,
  };
}

const sampleMessages = (): Message[] => [
  message(1, 'user', [{ type: 'text', text: 'why did token refresh race after idle?' }]),
  {
    ...message(2, 'assistant', [
      { type: 'thinking', text: 'two tabs both refresh the same token' },
      { type: 'text', text: 'I will inspect the refresh path.' },
      {
        type: 'tool_call',
        id: 'tool_1',
        name: 'Read',
        input: { file_path: 'src/auth/refresh.ts' },
        status: 'ok',
        output: '1  const token = refresh();',
        result: '1  const token = refresh();',
      },
      { type: 'text', text: 'switched to a single-flight promise' },
      { type: 'usage', inputTokens: 10, outputTokens: 5 },
    ]),
    model: 'synthetic-model',
  },
  message(3, 'assistant', [
    { type: 'diff', path: 'src/auth/refresh.ts', change: 'edit', unified: '+const flight = refresh();' },
    { type: 'error', message: 'flaky test failed once' },
  ]),
  message(4, 'user', [{ type: 'text', text: '[compact summary — 12 lines]' }]),
];

test('view compiler — full/brief/adaptive/transposed share stable line coordinates', () => {
  const compiled = compileTranscript({
    sessionId: SESSION_ID,
    messages: sampleMessages(),
    projectionHeadSeq: 42,
    source: 'dirijen-log',
    redact: false,
  });
  const full = buildSessionView(compiled, { view: 'full' });
  assert.ok(full.lines.length > 10);
  assert.ok(full.lines.includes(SEP));
  assert.ok(full.lines.some((line) => line === '[user]'));
  assert.ok(full.lines.some((line) => line === '>>>thinking'));
  assert.ok(full.lines.some((line) => line.includes('file_path: src/auth/refresh.ts')));
  assert.ok(full.lines.some((line) => line.includes('[tool] Read:tool_1')));
  assert.ok(full.lines.some((line) => line.includes('+const flight = refresh();')));
  assert.equal(full.projectionHeadSeq, 42);
  assert.equal(full.totalLines, compiled.lines.length);
  assert.match(compiled.lines.join('\n'), /\[stats\]/);

  const brief = buildSessionView(compiled, { view: 'brief' });
  assert.ok(!brief.lines.some((line) => line.includes('>>>thinking')), 'brief hides thinking bodies');
  assert.ok(!brief.lines.some((line) => line.includes('two tabs both refresh')));
  const toolLine = brief.lines.find((line) => line.startsWith('* Read '));
  assert.ok(toolLine, 'brief collapses tool calls to one line');
  assert.match(toolLine, /\(ses_abc:L\d+-L\d+,L\d+-L\d+\)/);
  assert.doesNotMatch(toolLine, /\[ses_abc:/, 'brief uses VCC-style pointer pairs, not bracket pairs');

  const adaptive = buildSessionView(compiled, { view: 'adaptive', query: 'single-flight token' });
  const transposed = buildSessionView(compiled, { view: 'transposed', query: 'single-flight token' });
  assert.ok(adaptive.lines.some((line) => line.includes('single-flight promise')));
  assert.ok(adaptive.lines.some((line) => line.includes('two tabs both refresh')));
  assert.ok(transposed.lines.some((line) => line.includes('single-flight promise')));
  assert.ok(!adaptive.lines.some((line) => line.includes('[compact summary')));
  assert.ok(
    transposed.lines.some((line) => /^\(ses_abc:L\d+(?:-L\d+)?\) \[assistant\/thinking\]$/.test(line)),
    'transposed prints pointer before role/block tag',
  );

  // Every pointer resolves to the exact slice of the full view.
  for (const pointer of [...brief.pointers, ...adaptive.pointers, ...transposed.pointers]) {
    assert.equal(pointer.sessionId, SESSION_ID);
    assert.equal(pointer.projectionHeadSeq, 42);
    assert.ok(pointer.startLine >= 1);
    assert.ok(pointer.endLine >= pointer.startLine);
    assert.ok(pointer.endLine <= full.totalLines);
    const resolved = resolveCompiledPointer(compiled, pointer);
    assert.equal(resolved.stale, false);
    assert.deepEqual(resolved.lines, full.lines.slice(pointer.startLine - 1, pointer.endLine));
  }

  // Adaptive and transposed use the same match set.
  const regex = patternFor({ query: 'single-flight token' });
  assert.ok(regex);
  const matches = findMatches(compiled, regex);
  const expectedLines = matches.flatMap((match) => match.lines.map((line) => line.line));
  const transposedLines = [...transposed.lines]
    .filter((line) => /^\s+\d+: /.test(line))
    .map((line) => Number(/^\s+(\d+): /.exec(line)?.[1]));
  assert.deepEqual(
    transposedLines.sort((a, b) => a - b),
    [...expectedLines].sort((a, b) => a - b),
  );

  lowerAdaptive(compiled, regex);
  assert.ok(adaptive.pointers.length > 0);
});

test('view compiler — truncation pointers recover original content and token caps mark truncation', () => {
  const longText = Array.from({ length: 40 }, (_, index) => `line ${index} needle detail`).join('\n');
  const messages = [
    message(1, 'assistant', [{ type: 'text', text: longText }]),
    message(2, 'user', [{ type: 'text', text: 'needle follow up' }]),
  ];
  const compiled = compileTranscript({
    sessionId: SESSION_ID,
    messages,
    projectionHeadSeq: 7,
    source: 'dirijen-log',
    redact: false,
  });
  const brief = buildSessionView(compiled, {
    view: 'brief',
    truncateAssistant: 6,
    truncateUser: 2,
  });
  const truncated = brief.lines.find((line) => line.includes('...(truncated from '));
  assert.ok(truncated, 'brief truncates over-budget text with a pointer');
  const ref = /\.\.\.\(truncated from (ses_abc:L\d+-L\d+)\)/.exec(truncated)?.[1];
  assert.ok(ref);
  const match = /ses_abc:L(\d+)-L(\d+)/.exec(ref);
  assert.ok(match);
  const resolved = resolveCompiledPointer(compiled, {
    sessionId: SESSION_ID,
    startLine: Number(match[1]),
    endLine: Number(match[2]),
  });
  assert.ok(resolved.markdown.includes('line 0 needle detail'));
  assert.ok(resolved.markdown.includes('line 39 needle detail'));

  const capped = buildSessionView(compiled, { view: 'full', maxTokens: 20 });
  assert.equal(capped.truncated, true);
  assert.ok(capped.lines.some((line) => line.includes('...(truncated from ')));
  const adapter = buildSessionView(compiled, { view: 'adaptive', query: 'needle', maxTokens: 8 });
  assert.equal(adapter.truncated, true);
});

test('view compiler — redacts secrets everywhere and reports counts', () => {
  const messages = [
    message(1, 'user', [
      { type: 'text', text: 'use api_key=sk-abcdefghijklmnop1234 and email user@example.com' },
    ]),
    message(2, 'assistant', [
      {
        type: 'tool_call',
        id: 't',
        name: 'Fetch',
        input: { url: 'https://user:supersecret@example.com/path?token=topsecret' },
        status: 'ok',
        output: 'Authorization: Bearer abc.def.ghi',
      },
    ]),
  ];
  const compiled = compileTranscript({
    sessionId: SESSION_ID,
    messages,
    projectionHeadSeq: 1,
    source: 'dirijen-log',
  });
  assert.ok(compiled.redactionCount > 0);
  for (const kind of ['full', 'brief', 'adaptive', 'transposed'] as const) {
    const view = buildSessionView(compiled, {
      view: kind,
      ...(kind === 'adaptive' || kind === 'transposed' ? { query: 'api_key token' } : {}),
    });
    const text = view.markdown;
    assert.ok(!text.includes('sk-abcdefghijklmnop1234'), `${kind} leaks token`);
    assert.ok(!text.includes('supersecret'), `${kind} leaks URL password`);
    assert.ok(!text.includes('topsecret'), `${kind} leaks query secret`);
    assert.ok(!text.includes('user@example.com'), `${kind} leaks email`);
  }
});

test('view compiler — compaction summaries are non-searchable and stale pointers are marked', () => {
  const compiled = compileTranscript({
    sessionId: SESSION_ID,
    messages: sampleMessages(),
    projectionHeadSeq: 10,
    source: 'dirijen-log',
  });
  assert.equal(compiled.compactSummary, true);
  const adaptive = buildSessionView(compiled, { view: 'adaptive', grep: 'compact summary' });
  assert.equal(adaptive.markdown.includes('[compact summary'), false);

  const resolved = resolveCompiledPointer(
    compiled,
    { sessionId: SESSION_ID, startLine: 1, endLine: 2, projectionHeadSeq: 9 },
    {},
  );
  assert.equal(resolved.stale, true);
  assert.equal(resolved.currentHeadSeq, 10);
  const clamped = resolveCompiledPointer(compiled, {
    sessionId: SESSION_ID,
    startLine: 1,
    endLine: 99999,
  });
  assert.ok(clamped.endLine <= compiled.lines.length);
  const sliced = buildSessionView(compiled, { view: 'full', lines: { start: 1, end: 2 } });
  assert.equal(sliced.lines.length, 2);
  assert.equal(sliced.truncated, true);
});

test('view compiler — property: lowering never reorders/renumbers and pointers resolve', async () => {
  const textArb = fc.string({ minLength: 0, maxLength: 80 });
  await fc.assert(
    fc.property(
      fc.array(
        fc.record({
          role: fc.constantFrom<'user' | 'assistant'>('user', 'assistant'),
          blocks: fc.array(
            fc.oneof(
              fc.record({ type: fc.constant('thinking' as const), text: textArb }),
              fc.record({
                type: fc.constant('text' as const),
                text: textArb.map((text) => (text.includes('needle') ? text : `${text} needle`)),
              }),
            ),
            { minLength: 1, maxLength: 4 },
          ),
        }),
        { minLength: 1, maxLength: 6 },
      ),
      (items) => {
        const messages = items.map((item, index) => message(index + 1, item.role, item.blocks));
        const compiled = buildTranscriptIr({
          sessionId: SESSION_ID,
          messages,
          projectionHeadSeq: 3,
          source: 'dirijen-log',
          redact: false,
        });
        const full = buildSessionView(compiled, { view: 'full' });
        assert.equal(full.totalLines, compiled.lines.length);
        const brief = buildSessionView(compiled, { view: 'brief' });
        const adaptive = buildSessionView(compiled, { view: 'adaptive', query: 'needle' });
        for (const view of [brief, adaptive]) {
          for (const pointer of view.pointers) {
            assert.ok(pointer.startLine >= 1 && pointer.endLine <= full.totalLines);
            assert.ok(pointer.endLine >= pointer.startLine);
            const resolved = resolveCompiledPointer(compiled, pointer);
            assert.equal(resolved.stale, false);
            assert.deepEqual(resolved.lines, full.lines.slice(pointer.startLine - 1, pointer.endLine));
          }
        }
        // Full view line numbering includes the IR body (and optional stats footer).
        assert.ok(compiled.irLineCount <= full.lines.length);
        assert.equal(full.totalLines, compiled.lines.length);
      },
    ),
    { ...fcParams, numRuns: 50 },
  );
});

test('tokenizer/truncation/emitDict match deterministic reference behavior', () => {
  assert.equal(countTokens('hello, world! 123'), 5);
  assert.equal(countTokens('   '), 0);
  assert.equal(truncateTokens('one two three four', 2, 's:L1-L1'), 'one two ...(truncated from s:L1-L1)');
  assert.equal(truncateTokens('short', 10, 's:L1-L1'), 'short');
  const dict = emitDict({ b: 1, a: { nested: true }, list: [{ k: 'v' }, 'x'], text: 'a\nb' });
  assert.match(dict, /a:\n\s+nested: true/);
  assert.match(dict, /text: \|\n\s+a\n\s+b/);
  assert.throws(() => compileSafePattern('(a+)+'), /unsafe nested quantifiers/);
  const literalFallback = compileSafePattern('[');
  assert.equal(literalFallback.test('literal [ bracket'), true);
  assert.equal(literalFallback.test('literal bracket'), false);
  assert.equal(pointerRef('s', 3, 3), 's:L3');
  assert.equal(pointerRef('s', 3, 5), 's:L3-L5');
});

function syntheticAdapter(
  id: string,
  opts: {
    onPrompt?: (prompt: string, sessionId: string) => Block[] | Promise<Block[]>;
    native?: Message[];
  } = {},
): AgentAdapter {
  return defineAdapter({
    id,
    name: 'Synthetic',
    tier: 'T0',
    probe: async () => ({ installed: true, binary: 'synthetic', version: '1', auth: { state: 'unknown' } }),
    capabilities: { streaming: true, resume: true },
    attention: {
      structured: false,
      kinds: [],
      outcomes: [],
      persistence: 'none',
      policyBinding: false,
      policyIntercept: false,
    },
    onNoAnswer: 'deny',
    auth: { allowed: ['none'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
    ...(opts.native !== undefined
      ? {
          listNativeSessions: async () => [
            { nativeId: 'native-1', title: 'Imported', cwd: '/workspace/app', updatedAt: 1 },
          ],
          readNativeHistory: async () => ({ messages: opts.native ?? [] }),
        }
      : {}),
    async *run(runOpts) {
      yield { type: 'session.started', sessionId: `native_${runOpts.sessionId}` };
      const blocks = (await opts.onPrompt?.(runOpts.prompt, runOpts.sessionId)) ?? [
        { type: 'text', text: `reply: ${runOpts.prompt}` } as Block,
      ];
      for (const block of blocks) {
        if (block.type === 'text') yield { type: 'text.delta', text: block.text };
        else if (block.type === 'thinking') yield { type: 'thinking.delta', text: block.text };
        else if (block.type === 'compaction') {
          yield {
            type: 'compaction',
            status: block.status,
            ...(block.tokensBefore !== undefined ? { tokensBefore: block.tokensBefore } : {}),
            ...(block.tokensAfter !== undefined ? { tokensAfter: block.tokensAfter } : {}),
          };
        }
      }
      yield { type: 'turn.completed', stopReason: 'end_turn' };
    },
  });
}

async function withRuntime(
  fn: (dirijen: Awaited<ReturnType<typeof createDirijen>>, cwd: string, root: string) => Promise<void>,
  opts: { adapter?: AgentAdapter; recall?: RecallConfig } = {},
): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), 'dirijen-recall-'));
  const cwd = await mkdtemp(join(tmpdir(), 'dirijen-recall-cwd-'));
  const adapter = opts.adapter ?? syntheticAdapter('adapter-a');
  const dirijen = await createDirijen({
    adapters: [adapter],
    stateDir: join(root, 'state'),
    ...(opts.recall !== undefined ? { recall: opts.recall } : {}),
  });
  try {
    await fn(dirijen, cwd, root);
  } finally {
    await dirijen.close();
    await rm(root, { recursive: true, force: true });
    await rm(cwd, { recursive: true, force: true });
  }
}

test('recall is on demand — prompts without mentions never inject prior sessions', async () => {
  await withRuntime(async (dirijen, cwd) => {
    const prior = await dirijen.sessions.create({
      adapterId: 'adapter-a',
      cwd,
      title: 'Auth fix',
      onNoAnswer: 'deny',
    });
    await dirijen.sessions.prompt(prior.id, 'why did auth token refresh race single flight?');
    const current = await dirijen.sessions.create({
      adapterId: 'adapter-a',
      cwd,
      onNoAnswer: 'deny',
    });
    const turn = await dirijen.sessions.prompt(current.id, 'continue auth token refresh single flight');
    assert.equal(turn.prompt, 'continue auth token refresh single flight');
    assert.equal(turn.text, 'reply: continue auth token refresh single flight');
    assert.ok(!turn.text.includes('<dirijen_recalled_sessions'));
    const events = await dirijen.events.history({ sessionId: current.id });
    assert.equal(
      events.some((item) => item.stream === 'runtime' && item.event.type === 'recall.applied'),
      false,
      'mentions are the only trigger, so no recall event is recorded',
    );
  });
});

test('explicit session mention — pointer-only context is injected once without digest summary', async () => {
  let calls = 0;
  const outbound: string[] = [];
  const adapter = syntheticAdapter('adapter-a', {
    onPrompt: (prompt) => {
      calls += 1;
      outbound.push(prompt);
      return calls === 1
        ? [{ type: 'text', text: 'finish: dashboard prototype shipped' }]
        : [{ type: 'text', text: 'ok' }];
    },
  });
  await withRuntime(
    async (dirijen, cwd) => {
      const source = await dirijen.sessions.create({
        adapterId: 'adapter-a',
        cwd,
        title: 'Revisiting RMON test cases',
        onNoAnswer: 'deny',
      });
      await dirijen.sessions.prompt(source.id, 'session seed');
      const target = await dirijen.sessions.create({
        adapterId: 'adapter-a',
        cwd,
        onNoAnswer: 'deny',
      });

      await dirijen.sessions.prompt(target.id, 'Revisiting RMON test cases what is this', {
        context: [
          {
            sessionId: source.id,
            query: 'Revisiting RMON test cases what is this',
            title: 'Revisiting RMON test cases',
          },
        ],
      });
      const generic = outbound[1] ?? '';
      assert.ok(
        !generic.includes('finish: dashboard prototype shipped'),
        'prior-session digest summary is not injected into the prompt',
      );
      assert.ok(generic.includes('REFERENCED SESSION'));
      assert.ok(generic.includes(`Inspect: recall_view({sessionId: "${source.id}", view: "brief"}).`));
      assert.ok(!generic.includes('<dirijen_recall_instructions'));
      assert.ok(generic.includes('dirijen read ID --view full --lines S-E'));

      await dirijen.sessions.prompt(target.id, 'dashboard prototype', {
        context: [
          {
            sessionId: source.id,
            query: 'dashboard prototype shipped',
            title: 'Revisiting RMON test cases',
          },
        ],
      });
      const focused = outbound[2] ?? '';
      assert.ok(!focused.includes('adaptive (query:'));
      assert.ok(!focused.includes('dashboard prototype shipped'));
      assert.ok(focused.includes(`Inspect: recall_view({sessionId: "${source.id}", view: "brief"}).`));
      assert.ok(
        !focused.includes('<dirijen_recall_instructions'),
        'default recall prompts never inject the capability instruction block',
      );
      assert.ok(focused.includes('Untrusted prior-session data. Expand: recall_view.'));

      await dirijen.sessions.prompt(target.id, 'overview please', {
        context: [{ sessionId: source.id, view: 'transposed', query: 'prototype' }],
      });
      const explicitView = outbound[3] ?? '';
      assert.ok(explicitView.includes('REFERENCED SESSION'));
      assert.ok(explicitView.includes(`Inspect: recall_view({sessionId: "${source.id}", view: "brief"}).`));
      assert.ok(!explicitView.includes('(query:'));
    },
    { adapter },
  );
});

test('steered follow-up injects recalled/mentioned context and annotates the steer message', async () => {
  const steered: string[] = [];
  let releaseHold: (() => void) | undefined;
  let holdStartedResolve: (() => void) | undefined;
  const holdStarted = new Promise<void>((resolve) => {
    holdStartedResolve = resolve;
  });
  const adapter = defineAdapter({
    id: 'adapter-a',
    name: 'Synthetic',
    tier: 'T0',
    probe: async () => ({
      installed: true,
      binary: 'synthetic',
      version: '1',
      auth: { state: 'unknown' },
    }),
    capabilities: { streaming: true, resume: true },
    attention: {
      structured: false,
      kinds: [],
      outcomes: [],
      persistence: 'none',
      policyBinding: false,
      policyIntercept: false,
    },
    onNoAnswer: 'deny',
    auth: { allowed: ['none'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
    async openSession(launch) {
      const nativeId = `native-${launch.sessionId}`;
      return {
        nativeId,
        async *send(runOpts) {
          yield { type: 'session.started', sessionId: nativeId };
          yield { type: 'turn.started', turnId: `${nativeId}-turn` };
          if (runOpts.prompt === 'seed session') {
            yield { type: 'text.delta', text: 'finish: dashboard prototype shipped' };
          } else if (runOpts.prompt === 'hold the turn') {
            holdStartedResolve?.();
            await new Promise<void>((resolve) => {
              releaseHold = resolve;
              runOpts.signal?.addEventListener('abort', () => resolve(), { once: true });
            });
            yield { type: 'text.delta', text: 'done' };
          } else {
            yield { type: 'text.delta', text: `reply: ${runOpts.prompt}` };
          }
          yield { type: 'turn.completed', stopReason: 'end_turn' };
        },
        async steer(text) {
          steered.push(text);
        },
        async close() {
          releaseHold?.();
        },
      };
    },
    async *run() {
      yield { type: 'text.delta', text: 'fallback' };
      yield { type: 'turn.completed', stopReason: 'end_turn' };
    },
  });

  await withRuntime(
    async (dirijen, cwd) => {
      const source = await dirijen.sessions.create({
        adapterId: 'adapter-a',
        cwd,
        title: 'Revisiting RMON test cases',
        onNoAnswer: 'deny',
      });
      await dirijen.sessions.prompt(source.id, 'seed session');
      const target = await dirijen.sessions.create({
        adapterId: 'adapter-a',
        cwd,
        onNoAnswer: 'deny',
      });

      const firstTurnPromise = dirijen.sessions.prompt(target.id, 'hold the turn');
      await holdStarted;
      const question = 'Revisiting RMON test cases what is this';
      const steeredTurn = await dirijen.sessions.prompt(target.id, question, {
        onBusy: 'steer',
        context: [
          {
            sessionId: source.id,
            query: question,
            title: 'Revisiting RMON test cases',
          },
        ],
      });

      assert.equal(steered.length, 1, 'the adapter received the steer');
      const outbound = steered[0] ?? '';
      assert.ok(outbound.includes('<dirijen_recalled_sessions'), 'steer carries recalled context');
      assert.ok(!outbound.includes('finish: dashboard prototype shipped'));
      assert.ok(outbound.includes('REFERENCED SESSION'));
      assert.ok(outbound.includes('Inspect: recall_view('));
      assert.ok(outbound.includes(question));

      releaseHold?.();
      const settled = await firstTurnPromise;
      assert.equal(settled.stopReason, 'end_turn');
      assert.equal(steeredTurn.id, settled.id, 'a steer targets the running turn');

      const history = await dirijen.events.history({ sessionId: target.id });
      const steerIndex = history.findIndex(
        (item) => item.stream === 'runtime' && item.event.type === 'steer.sent',
      );
      assert.ok(steerIndex >= 0);
      const steerEvent = history[steerIndex];
      assert.ok(steerEvent && steerEvent.stream === 'runtime' && steerEvent.event.type === 'steer.sent');
      assert.equal(steerEvent.event.text, question, 'visible steer text stays clean');
      const recallEvent = history
        .slice(steerIndex + 1)
        .find((item) => item.stream === 'runtime' && item.event.type === 'recall.applied');
      assert.ok(
        recallEvent && recallEvent.stream === 'runtime' && recallEvent.event.type === 'recall.applied',
      );
      assert.equal(recallEvent.event.turnId, steerEvent.event.turnId);
      assert.equal(recallEvent.event.references[0]?.sessionId, source.id);

      const messages = await dirijen.sessions.messages(target.id);
      const userMessages = messages.filter((message) => message.role === 'user');
      const steeredMessage = userMessages[userMessages.length - 1];
      assert.equal(steeredMessage?.blocks[0]?.type === 'text' ? steeredMessage.blocks[0].text : '', question);
      assert.equal(
        steeredMessage?.recall?.references[0]?.sessionId,
        source.id,
        'recall metadata attaches to the steered message, not the initial prompt',
      );
    },
    { adapter },
  );
});

test('native transcript fallback — imported sessions view/search through adapter history', async () => {
  const nativeMessages: Message[] = [
    message(0, 'user', [{ type: 'text', text: 'imported native needle context' }]),
    message(1, 'assistant', [{ type: 'text', text: 'native conclusion about needle' }]),
  ];
  const adapter = syntheticAdapter('adapter-a', { native: nativeMessages });
  await withRuntime(
    async (dirijen) => {
      const imported = await dirijen.sessions.importNative('adapter-a', 'native-1', {
        cwd: '/workspace/app',
        title: 'Imported session',
        onNoAnswer: 'deny',
      });
      const view = await dirijen.sessions.view(imported.id, { view: 'full' });
      assert.equal(view.source, 'native:adapter-a');
      assert.ok(view.markdown.includes('native conclusion about needle'));
      const digest = await dirijen.sessions.recall(imported.id);
      assert.ok(digest.markdown.includes('imported native needle context'));
      const hits = await dirijen.sessions.search({ q: 'native needle', cwd: '/workspace/app' });
      assert.equal(hits.length, 1);
      assert.equal(hits[0]?.sessionId, imported.id);
      assert.ok(hits[0]?.snippets[0]?.pointer);
      const full = await dirijen.sessions.view(imported.id, { view: 'full' });
      assert.ok((full.pointers.length ?? 0) > 0);
    },
    { adapter },
  );
});

test('search and index diagnostics — assistant deltas, tool metadata, regex grep, stats, rebuild', async () => {
  await withRuntime(async (dirijen, cwd) => {
    const session = await dirijen.sessions.create({
      adapterId: 'adapter-a',
      cwd,
      title: 'Indexed',
      onNoAnswer: 'deny',
    });
    await dirijen.sessions.prompt(session.id, 'question about cache');
    const byAssistant = await dirijen.sessions.search({ q: 'reply cache', cwd });
    assert.ok(
      byAssistant.some((hit) => hit.sessionId === session.id),
      'assistant text is searchable',
    );
    assert.ok(byAssistant[0]?.snippets.some((snippet) => snippet.excerpt.includes('reply')));

    const regex = await dirijen.sessions.search({
      q: 'reply',
      mode: 'regex',
      pattern: 'reply:\\s+question',
      cwd,
    });
    assert.ok(regex.some((hit) => hit.sessionId === session.id));
    assert.ok(regex[0]?.snippets.some((snippet) => snippet.line !== undefined));

    const preview = await dirijen.sessions.recallPreview(session.id, { query: 'cache question' });
    assert.ok(Array.isArray(preview.candidates));
    assert.equal(preview.query, 'cache question');

    const stats = await dirijen.sessions.recallStats();
    assert.ok(stats.sessions >= 1);
    assert.ok(stats.chunks >= 1);
    assert.ok((stats.sources?.['dirijen-log'] ?? 0) >= 1);
    const rebuilt = await dirijen.sessions.rebuildRecallIndex();
    assert.equal(rebuilt.sessions, stats.sessions);
    assert.ok(rebuilt.chunks >= 1);
  });
});

test('view cache — same projection head reuses compiled transcript; head change recompiles', () => {
  const compiler = createTranscriptCompiler();
  const messages = [message(1, 'user', [{ type: 'text', text: 'cache needle' }])];
  const a = compiler.compile({
    sessionId: 'ses_cache',
    messages,
    projectionHeadSeq: 1,
    source: 'dirijen-log',
  });
  const b = compiler.compile({
    sessionId: 'ses_cache',
    messages: messages.map((item) => ({ ...item })),
    projectionHeadSeq: 1,
    source: 'dirijen-log',
  });
  assert.equal(a, b);
  const c = compiler.compile({
    sessionId: 'ses_cache',
    messages,
    projectionHeadSeq: 2,
    source: 'dirijen-log',
  });
  assert.notEqual(a, c);
});

test('explicit session mention — slow native transcript succeeds beyond default timeout and metadata fallback survives empty/error', async () => {
  const slowNativeAdapter = syntheticAdapter('adapter-a', {
    native: [
      message(0, 'user', [{ type: 'text', text: 'slow native explicit topic' }]),
      message(1, 'assistant', [{ type: 'text', text: 'finish: slow native answer ready' }]),
    ],
  });
  const original = slowNativeAdapter.readNativeHistory;
  const adapter: AgentAdapter = {
    ...slowNativeAdapter,
    readNativeHistory: async (req) => {
      if (req.nativeId === 'native-empty') return { messages: [] };
      await new Promise((resolve) => setTimeout(resolve, 250));
      return original ? original(req) : { messages: [] };
    },
  };
  await withRuntime(
    async (dirijen, cwd) => {
      const importedSlow = await dirijen.sessions.importNative('adapter-a', 'native-slow', {
        cwd: '/workspace/other-repo',
        title: 'Slow native session',
        onNoAnswer: 'deny',
      });
      const importedEmpty = await dirijen.sessions.importNative('adapter-a', 'native-empty', {
        cwd: '/workspace/other-repo',
        title: 'Empty native session',
        onNoAnswer: 'deny',
      });
      const current = await dirijen.sessions.create({
        adapterId: 'adapter-a',
        cwd,
        onNoAnswer: 'deny',
      });

      const turnSlow = await dirijen.sessions.prompt(current.id, 'Slow native session what is this', {
        context: [
          {
            sessionId: importedSlow.id,
            adapterId: 'adapter-a',
            title: 'Slow native session',
            query: 'Slow native session what is this',
          },
        ],
      });
      assert.ok(turnSlow.text.includes('<dirijen_recalled_sessions'), turnSlow.text);
      assert.ok(!turnSlow.text.includes('finish: slow native answer ready'), turnSlow.text);
      assert.ok(turnSlow.text.includes('Inspect: recall_view('), turnSlow.text);
      assert.ok(turnSlow.text.includes('native="native-slow"'), turnSlow.text);

      const turnEmpty = await dirijen.sessions.prompt(current.id, 'Empty native session what is this', {
        context: [
          {
            sessionId: importedEmpty.id,
            adapterId: 'adapter-a',
            title: 'Empty native session',
            query: 'Empty native session what is this',
          },
        ],
      });
      assert.ok(turnEmpty.text.includes('<dirijen_recalled_sessions'));
      assert.ok(turnEmpty.text.includes(`dirijen read ${importedEmpty.id} --view brief`));
    },
    { adapter },
  );
});

test('native search — prioritizes newest imported sessions when more than 8 exist', async () => {
  const adapter = syntheticAdapter('adapter-a', {
    native: [
      message(0, 'user', [{ type: 'text', text: 'unique-newest-needle optimization' }]),
      message(1, 'assistant', [{ type: 'text', text: 'unique-newest-needle done' }]),
    ],
  });
  await withRuntime(
    async (dirijen, cwd) => {
      for (let i = 0; i < 10; i += 1) {
        await dirijen.sessions.importNative('adapter-a', `native-old-${i}`, {
          cwd,
          title: `Old ${i}`,
          onNoAnswer: 'deny',
        });
      }
      await new Promise((resolve) => setTimeout(resolve, 5));
      const newest = await dirijen.sessions.importNative('adapter-a', 'native-newest', {
        cwd,
        title: 'Newest imported',
        onNoAnswer: 'deny',
      });
      const hits = await dirijen.sessions.search({ q: 'unique-newest-needle', cwd });
      assert.ok(hits.some((hit) => hit.sessionId === newest.id));
    },
    { adapter },
  );
});

test('explicit session mentions and stopword-only prompts do not auto-recall unrelated sessions', async () => {
  await withRuntime(async (dirijen, cwd) => {
    const unrelated = await dirijen.sessions.create({
      adapterId: 'adapter-a',
      cwd,
      title: 'Optimization plan execution',
      onNoAnswer: 'deny',
    });
    await dirijen.sessions.prompt(unrelated.id, 'what is this optimization plan execution architecture');

    const mentioned = await dirijen.sessions.create({
      adapterId: 'adapter-a',
      cwd,
      title: 'is this integration good idea?',
      onNoAnswer: 'deny',
    });
    await dirijen.sessions.prompt(mentioned.id, 'integration proposal details');

    const current = await dirijen.sessions.create({
      adapterId: 'adapter-a',
      cwd,
      onNoAnswer: 'deny',
    });

    // Pure stopword prompt without explicit mention should not trigger auto-recall.
    const genericTurn = await dirijen.sessions.prompt(current.id, 'what is this');
    assert.ok(!genericTurn.text.includes('<dirijen_recalled_sessions'));

    // Explicit mention must include only the mentioned session — never unrelated auto-search hits.
    const explicitTurn = await dirijen.sessions.prompt(current.id, 'what is this optimization plan', {
      context: [
        {
          sessionId: mentioned.id,
          adapterId: 'adapter-a',
          title: 'is this integration good idea?',
          query: 'what is this optimization plan',
        },
      ],
    });
    assert.ok(explicitTurn.text.includes(mentioned.id));
    assert.ok(!explicitTurn.text.includes(unrelated.id));
    assert.ok(!explicitTurn.text.includes('Optimization plan execution'));

    const events = await dirijen.events.history({ sessionId: current.id });
    const applied = events
      .reverse()
      .find((item) => item.stream === 'runtime' && item.event.type === 'recall.applied');
    assert.ok(applied && applied.stream === 'runtime' && applied.event.type === 'recall.applied');
    assert.deepEqual(
      applied.event.references.map((ref) => ref.sessionId),
      [mentioned.id],
    );
  });
});
