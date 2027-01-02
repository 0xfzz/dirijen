import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createCtx } from '@dirijen/platform';
import type { AgentEvent, SessionLaunch } from '@dirijen/protocol/adapter';
import * as fc from 'fast-check';
import {
  attachmentPaths,
  buildLaunch,
  compileRules,
  draftFromLine,
  mcpServerConfig,
  removeStagedFiles,
} from '../src/adapters/common.ts';
import { defineExecAdapter, replayMapLine } from '../src/index.ts';
import type { ExecAdapterSpec } from '../src/spec.ts';
import { runExec } from '../src/transport/exec.ts';
import { openExecProcess } from '../src/transport/exec-process.ts';
import { safeMapLine } from '../src/transport/spawn-exec.ts';
import { fcParams } from './setup-fc.ts';

test('property: mcpServerConfig preserves all servers across stdio and http/sse transports', async () => {
  const serverArb = fc.oneof(
    fc.record({
      transport: fc.constant('stdio' as const),
      name: fc.string({ minLength: 1, maxLength: 12 }),
      command: fc.option(fc.string({ minLength: 1, maxLength: 12 }), { nil: undefined }),
      args: fc.option(fc.array(fc.string({ maxLength: 10 }), { maxLength: 3 }), { nil: undefined }),
      env: fc.option(
        fc.array(
          fc.record({
            name: fc.string({ minLength: 1, maxLength: 8 }),
            value: fc.string({ maxLength: 12 }),
          }),
          { maxLength: 3 },
        ),
        { nil: undefined },
      ),
    }),
    fc.record({
      transport: fc.constantFrom('http' as const, 'sse' as const),
      name: fc.string({ minLength: 1, maxLength: 12 }),
      url: fc.option(fc.webUrl(), { nil: undefined }),
    }),
  );

  await fc.assert(
    fc.property(fc.array(serverArb, { maxLength: 5 }), (servers) => {
      const uniqueNames = new Set(servers.map((s) => s.name));
      const config = mcpServerConfig(
        servers.map((s) =>
          s.transport === 'stdio'
            ? {
                transport: s.transport,
                name: s.name,
                ...(s.command !== undefined ? { command: s.command } : {}),
                ...(s.args !== undefined ? { args: s.args } : {}),
                ...(s.env !== undefined ? { env: s.env } : {}),
              }
            : {
                transport: s.transport,
                name: s.name,
                ...(s.url !== undefined ? { url: s.url } : {}),
              },
        ),
      );
      assert.equal(Object.keys(config).length, uniqueNames.size);
      for (const s of servers) {
        const last = servers.findLast((x) => x.name === s.name)!;
        const entry = config[s.name] as Record<string, unknown>;
        assert.equal(entry['type'], last.transport);
      }
    }),
    fcParams,
  );
});

test('attachmentPaths decodes file URLs, passes local/Windows paths, and rejects data/malformed URIs', () => {
  assert.deepEqual(
    attachmentPaths([
      { uri: 'file:///tmp/my%20file.txt' },
      { uri: './rel/path.ts' },
      { uri: 'C:\\work\\file.txt' },
    ]),
    ['/tmp/my file.txt', './rel/path.ts', 'C:\\work\\file.txt'],
  );
  assert.throws(() => attachmentPaths([{ uri: 'file://%E0%A4%A' }]), /cannot pass/);
  assert.throws(() => attachmentPaths([{ uri: 'data:text/plain,hi' }]), /cannot pass/);
});

test('property: draftFromLine and parseQuestions normalize arbitrary permission payloads cleanly', async () => {
  await fc.assert(
    fc.property(
      fc.record({
        id: fc.option(fc.string({ minLength: 1, maxLength: 8 }), { nil: undefined }),
        kind: fc.constantFrom('permission', 'question', 'form', 'unknown_kind'),
        behaviour: fc.constantFrom('turn-ending', 'blocking', 'other', undefined),
        title: fc.option(fc.string({ maxLength: 20 }), { nil: undefined }),
        canDefer: fc.boolean(),
        options: fc.oneof(
          fc.constant(undefined),
          fc.array(
            fc.record({
              id: fc.option(fc.string({ minLength: 1, maxLength: 8 }), { nil: undefined }),
              label: fc.option(fc.string({ maxLength: 12 }), { nil: undefined }),
              kind: fc.constantFrom('allow_once', 'reject_once', undefined),
              severity: fc.constantFrom('dangerous', 'normal', undefined),
              detail: fc.option(fc.string({ maxLength: 12 }), { nil: undefined }),
            }),
            { maxLength: 3 },
          ),
        ),
        questions: fc.oneof(
          fc.constant(undefined),
          fc.array(
            fc.oneof(
              fc.constant('bad-entry'),
              fc.record({
                id: fc.option(fc.string({ minLength: 1, maxLength: 6 }), { nil: undefined }),
                prompt: fc.option(fc.string({ maxLength: 20 }), { nil: undefined }),
                multi: fc.option(fc.boolean(), { nil: undefined }),
                header: fc.option(fc.string({ maxLength: 10 }), { nil: undefined }),
                options: fc.option(
                  fc.array(
                    fc.record({
                      id: fc.option(fc.string({ minLength: 1, maxLength: 6 }), { nil: undefined }),
                      label: fc.option(fc.string({ maxLength: 10 }), { nil: undefined }),
                      detail: fc.option(fc.string({ maxLength: 10 }), { nil: undefined }),
                    }),
                    { maxLength: 2 },
                  ),
                  { nil: undefined },
                ),
              }),
            ),
            { maxLength: 3 },
          ),
        ),
      }),
      (payload) => {
        const draft = draftFromLine(payload);
        assert.ok(typeof draft.title === 'string');
        assert.equal(typeof draft.canDefer, 'boolean');
      },
    ),
    fcParams,
  );
});

test('compileRules + replayMapLine cover control channel ask/ack, non-structured permission fallback, and safeMapLine failure', async () => {
  const replies: string[] = [];
  const spec: ExecAdapterSpec = {
    id: 'exec-prop',
    name: 'Exec Prop',
    probe: { binary: 'echo' },
    auth: { allowed: ['none'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
    attention: {
      structured: false,
      kinds: ['permission'],
      persistence: 'none',
      policyBinding: false,
      onNoAnswer: 'deny',
    },
    launch: {
      argv: ['echo'],
      prompt: { via: 'stdin', format: 'text' },
    },
    control: {
      ask: (line) => (line['ask'] === true ? { kind: 'permission', title: 'Allow?', canDefer: false } : null),
      reply: (_req, outcome) => ({ reply: outcome.type }),
      ack: (line) => line['ack'] === true,
    },
    rules: [
      { when: (l) => l['perm'] === true, event: 'permission.request' },
      { when: (l) => l['text'] !== undefined, event: 'text.delta', set: { text: (l) => String(l['text']) } },
    ],
  };

  // Non-structured adapter -> permission.request rule yields raw
  const mapReplay = replayMapLine(spec, {
    cwd: '/w',
    resume: 'r1',
    onReply: (d) => replies.push(d),
  });
  const permEvents = await mapReplay(JSON.stringify({ perm: true }));
  assert.equal(permEvents[0]?.type, 'raw');

  // Structured ask through control + ack
  const mapControl = compileRules(spec.rules, {
    format: 'ndjson',
    structured: true,
    attention: { canAsk: true, interactive: true, onNoAnswer: 'deny' },
    ...(spec.control !== undefined ? { control: spec.control } : {}),
  });
  const askEvents = await mapControl(JSON.stringify({ ask: true }), (d) => replies.push(d));
  assert.equal(askEvents.length, 0);
  assert.ok(replies.length >= 1);
  assert.deepEqual(await mapControl(JSON.stringify({ ack: true })), []);

  // Structured permission.request without control -> []
  assert.deepEqual(await mapControl(JSON.stringify({ perm: true })), []);
  // Calling compiled mapper without reply callback uses default no-op reply cleanly
  assert.deepEqual(await mapControl(JSON.stringify({ ask: true })), []);

  // safeMapLine catches throwing mapper and emits raw unmappable event
  const unmappable = await safeMapLine(
    () => {
      throw new Error('mapper exploded');
    },
    'raw-line',
    () => {},
  );
  assert.equal(unmappable[0]?.type, 'raw');
});

test('buildLaunch covers promptFrame, attachments, and outputSchema, and defineExecAdapter + openExecSession cover staged files and fatal errors', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-exec-prop-'));
  try {
    const script = join(dir, 'harness.mjs');
    await writeFile(
      script,
      `import { createInterface } from 'node:readline';
       const mode = process.argv[2] ?? 'run';
       process.stderr.write('diag line\\n');
       if (mode === 'run') {
         // Verify stdin + answer control reply inside runExec
         const rl = createInterface({ input: process.stdin });
         console.log(JSON.stringify({ type: 'control_ask', ask: true }));
         rl.once('line', (line) => {
           console.log(JSON.stringify({ type: 'got_reply', text: line }));
           console.log(JSON.stringify({ type: 'done' }));
           rl.close();
         });
       } else {
         const rl = createInterface({ input: process.stdin });
         rl.on('line', (line) => {
           const frame = JSON.parse(line);
           if (frame.type === 'set_model') {
             console.log('not-json-noise');
             console.log(JSON.stringify({ type: 'control_ack', id: frame.id, ok: true }));
           } else if (frame.type === 'set_mode') {
             console.log(JSON.stringify({ type: 'control_ack', id: frame.id, ok: false }));
           } else if (frame.prompt === 'fatal-please') {
             console.log(JSON.stringify({ type: 'fatal_err', message: 'boom', fatal: true }));
           } else if (frame.prompt === 'ask-in-session') {
             console.log(JSON.stringify({ type: 'control_ask', ask: true }));
           } else if (frame.type === 'answer') {
             console.log(JSON.stringify({ type: 'done' }));
           } else {
             console.log(JSON.stringify({ type: 'done' }));
           }
         });
       }`,
      'utf8',
    );

    const spec: ExecAdapterSpec = {
      id: 'exec-staged',
      name: 'Exec Staged',
      probe: { binary: 'node' },
      effortLevels: [{ id: 'low' }, { id: 'high' }],
      auth: { allowed: ['none'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
      attention: {
        structured: true,
        kinds: ['permission'],
        persistence: 'none',
        policyBinding: false,
        onNoAnswer: 'deny',
      },
      promptFrame: (text) => ({ type: 'custom_prompt', body: text }),
      launch: {
        argv: ['node', script, 'run'],
        prompt: { via: 'stdin', format: 'text' },
        mcpConfig: { flag: '--mcp', file: 'json' },
        outputSchema: { flag: '--schema', file: 'json' },
        attach: { flag: '--attach' },
      },
      control: {
        ask: (line) =>
          line['ask'] === true ? { kind: 'permission', title: 'Allow?', canDefer: false } : null,
        reply: (_req, outcome) => ({ type: 'answer', outcome: outcome.type }),
      },
      rules: [
        {
          when: (l) => l['type'] === 'got_reply',
          event: 'text.delta',
          set: { text: (l) => String(l['text']) },
        },
        {
          when: (l) => l['type'] === 'fatal_err',
          event: 'error',
          set: { message: (l) => String(l['message']), fatal: () => true },
        },
        { when: (l) => l['type'] === 'done', event: 'turn.completed', set: { stopReason: () => 'end_turn' } },
      ],
    };

    // Pure buildLaunch with promptFrame + attachments + outputSchema
    const built = buildLaunch(
      spec,
      {
        sessionId: 's1',
        cwd: dir,
        prompt: 'hello',
        attachments: [{ uri: join(dir, 'a.txt') }],
        outputSchema: { type: 'object' },
        attention: { canAsk: true, interactive: true, onNoAnswer: 'deny' },
      },
      { outputSchema: '/tmp/schema.json' },
      'turn',
    );
    assert.ok(built.stdin?.includes('custom_prompt'));
    assert.ok(built.argv.includes('--schema'));
    assert.ok(built.argv.includes('--attach'));

    // One-shot run() with staged mcpConfig + outputSchema + reply on stdin
    const ctx = createCtx();
    const adapter = defineExecAdapter(spec, { ctx });
    assert.deepEqual(adapter.effortLevels?.(), [{ id: 'low' }, { id: 'high' }]);
    const runEvents: AgentEvent[] = [];
    for await (const ev of adapter.run({
      sessionId: 's_run',
      cwd: dir,
      prompt: 'hi',
      mcpServers: [{ transport: 'stdio', name: 'm1', command: 'echo' }],
      outputSchema: { type: 'object' },
      attention: { canAsk: true, interactive: true, onNoAnswer: 'deny' },
    })) {
      runEvents.push(ev);
    }
    assert.ok(runEvents.some((e) => e.type === 'text.delta'));

    // Also test runExec where mapLine triggers reply() directly
    const execEvents: AgentEvent[] = [];
    for await (const ev of runExec(ctx, {
      argv: ['node', script, 'run'],
      cwd: dir,
      keepStdinOpen: true,
      mapLine: (line, reply) => {
        const obj = JSON.parse(line);
        if (obj.ask) {
          reply(JSON.stringify({ ok: true }));
          return [];
        }
        if (obj.type === 'got_reply') return [{ type: 'text.delta', text: String(obj.text) }];
        if (obj.type === 'done') return [{ type: 'turn.completed', stopReason: 'end_turn' }];
        return [];
      },
    })) {
      execEvents.push(ev);
    }
    assert.ok(execEvents.some((e) => e.type === 'text.delta'));

    // Session adapter: staged mcpConfig + non-JSON noise in setModel + rejected setMode + fatal error in send
    const sessionSpec: ExecAdapterSpec = {
      ...spec,
      id: 'exec-sess-prop',
      launch: {
        ...spec.launch,
        argv: ['node', script, 'session'],
      },
      session: {
        turnFrame: (prompt) => ({ prompt }),
        setModelFrame: (id, model) => ({ type: 'set_model', id, model }),
        setModeFrame: (id, mode) => ({ type: 'set_mode', id, mode }),
        response: (line, id) =>
          line['type'] === 'control_ack' && line['id'] === id ? Boolean(line['ok']) : null,
      },
    };
    const sessAdapter = defineExecAdapter(sessionSpec, { ctx });

    // Staged mcpConfig cleanup when buildLaunch throws during openExecSession (exec-session.ts:46-47, 60-61).
    // `SessionLaunch` omits `attachments` (per-turn now), but the runtime launch builder
    // still reads it off the launch object, so the bad-attachment trigger goes in as a cast double.
    await assert.rejects(
      () =>
        sessAdapter.openSession!({
          sessionId: 's_fail',
          cwd: dir,
          mcpServers: [{ transport: 'stdio', name: 'm1', command: 'echo' }],
          attachments: [{ uri: 'data:text/plain,inline' }],
        } as unknown as SessionLaunch),
      /cannot pass/,
    );

    const session = await sessAdapter.openSession!({
      sessionId: 's_ok',
      cwd: dir,
      mcpServers: [{ transport: 'stdio', name: 'm1', command: 'echo' }],
    });
    try {
      await session.setModel?.('m2');
      await assert.rejects(() => session.setMode!('bad-mode'), /refused/);

      const askEvs: AgentEvent[] = [];
      for await (const ev of session.send({
        sessionId: 's_ok',
        cwd: dir,
        prompt: 'ask-in-session',
        attention: { canAsk: false, interactive: false, onNoAnswer: 'deny' },
      })) {
        askEvs.push(ev);
      }
      assert.ok(askEvs.some((e) => e.type === 'turn.completed'));

      const fatalEvs: AgentEvent[] = [];
      for await (const ev of session.send({
        sessionId: 's_ok',
        cwd: dir,
        prompt: 'fatal-please',
        attention: { canAsk: false, interactive: false, onNoAnswer: 'deny' },
      })) {
        fatalEvs.push(ev);
      }
      assert.ok(fatalEvs.some((e) => e.type === 'turn.completed' && e.stopReason === 'error'));
    } finally {
      await session.close();
    }

    // removeStagedFiles swallows remove errors cleanly
    const throwingFsCtx = {
      ...ctx,
      fs: {
        ...ctx.fs,
        remove: async () => {
          throw new Error('unlink EPERM');
        },
      },
    };
    await removeStagedFiles(throwingFsCtx, ['/tmp/nonexistent-staged-test']);

    // openExecProcess.next() catch branch when ctx.lines throws (exec-process.ts:43)
    const badCtx = {
      ...ctx,
      lines: () => ({
        [Symbol.asyncIterator]: () => ({
          next: async () => {
            throw new Error('pipe read error');
          },
        }),
      }),
    };
    const proc = openExecProcess(badCtx, { argv: ['node', '-e', 'setTimeout(() => {}, 50)'], cwd: dir });
    assert.equal(await proc.next(), null);
    await proc.stop();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
