/**
 * demo — the whole loop, through the PUBLIC API only.
 *
 * It does what a user would do: drop a manifest in the adapters directory, then
 * `createDirijen()` and drive it. The "harness" is the fake agent, so this runs
 * anywhere with no CLI installed and no network.
 *
 *   node examples/demo.ts
 *   node examples/demo.ts --attention    # show the attention round-trip
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ExecAdapterSpec } from '../src/contract/adapter-spec.ts';
import { get, num, str } from '../src/data/get.ts';
import { createDirijen } from '../src/index.ts';

const FAKE_AGENT = new URL('../test/harness/fake-agent.mjs', import.meta.url).pathname;
const wantAttention = process.argv.includes('--attention');

/**
 * The harness, as a typed spec. It is the same shape any wrapper uses — the only
 * difference is that this one drives `test/harness/fake-agent.mjs`, so the demo
 * runs anywhere with no CLI installed.
 */
const fakeSpec = (perm: boolean): ExecAdapterSpec => ({
  id: 'fake',
  name: 'Fake Harness (demo)',
  homepage: 'https://example.com/fake',

  probe: { binary: 'node', version: { args: ['--version'], regex: /v(\d+\.\d+\.\d+)/ } },
  capabilities: { streaming: true, resume: true },

  launch: {
    argv: ['node', FAKE_AGENT, ...(perm ? ['--perm'] : [])],
    prompt: { flag: '--prompt' },
    resume: { flag: '--resume' },
  },

  rules: [
    {
      event: 'session.started',
      when: (l) => l.type === 'system' && l.subtype === 'init',
      set: {
        sessionId: (l) => str(l.session_id),
        cwd: (l) => str(l.cwd),
        model: (l) => str(l.model),
      },
    },
    { event: 'text.delta', when: (l) => l.type === 'delta', set: { text: (l) => str(l.text) } },
    {
      event: 'tool.call',
      when: (l) => l.type === 'tool_use',
      set: { id: (l) => str(l.id), name: (l) => str(l.name), input: (l) => l.input },
    },
    {
      event: 'tool.result',
      when: (l) => l.type === 'tool_result',
      set: { id: (l) => str(l.id), status: (l) => str(l.status) ?? 'ok', result: (l) => l.result },
    },
    {
      event: 'usage',
      when: (l) => l.type === 'result' && get(l, 'usage') !== undefined,
      set: {
        inputTokens: (l) => num(get(l, 'usage', 'input_tokens')),
        outputTokens: (l) => num(get(l, 'usage', 'output_tokens')),
      },
    },
    {
      event: 'turn.completed',
      when: (l) => l.type === 'result',
      set: { stopReason: (l) => str(l.stop_reason) ?? 'end_turn' },
    },
  ],

  attention: {
    structured: perm,
    kinds: ['permission'],
    policyIntercept: perm,
    ...(perm ? {} : { onNoAnswer: 'deny' as const }),
  },

  auth: {
    allowed: ['none'],
    orchestratorConsumerOAuth: 'allowed',
    requiresUnmodifiedBinary: false,
  },

  resumeArgv: (id) => ['node', 'fake-agent.mjs', '--resume', id],
});

const stateDir = await mkdtemp(join(tmpdir(), 'dirijen-state-'));

// A spec, not a file on disk: no parser, no directory to scan.
const dirijen = await createDirijen({ adapterSpecs: [fakeSpec(wantAttention)], stateDir });

const banner = (text: string): void => console.log(`\n\u001b[1m${text}\u001b[0m`);

try {
  banner('1. Adapters — one API for every harness');
  for (const adapter of await dirijen.adapters.list()) {
    const probe = await dirijen.adapters.get(adapter.id);
    const status = !probe.probe
      ? 'unknown'
      : probe.probe.installed
        ? `installed (${probe.probe.version})`
        : `not installed — ${probe.probe.reason}`;
    console.log(
      `   ${adapter.id.padEnd(10)} ${adapter.tier}  ${adapter.source.padEnd(8)} ` +
        `ask=${
          adapter.attention.structured ? 'yes' : 'no '
        }  oauth=${adapter.auth.orchestratorConsumerOAuth.padEnd(11)} ${status}`,
    );
  }

  banner('2. A session, streamed event by event');
  const session = await dirijen.sessions.create({
    adapterId: 'fake',
    cwd: process.cwd(),
    onNoAnswer: 'deny',
    title: 'demo',
  });
  console.log(`   session ${session.id}  state=${session.state}  parent=${session.parentSessionId}`);

  const tail = (async () => {
    for await (const item of dirijen.events.subscribe({ sessionId: session.id })) {
      if (item.stream === 'agent') {
        const e = item.event;
        switch (e.type) {
          case 'text.delta':
            process.stdout.write(`\n   → ${e.text}`);
            break;
          case 'tool.call':
            console.log(`\n   ⚙ ${e.name}(${JSON.stringify(e.input ?? {})})`);
            break;
          case 'tool.result':
            console.log(`   ⚙ ${e.status}`);
            break;
          case 'permission.request':
            console.log(`\n   ⏸  ${e.request.kind}: ${e.request.title}`);
            break;
          case 'turn.completed':
            console.log(`\n   ✔ ${e.stopReason}`);
            return;
        }
      }
    }
  })();

  const turnPromise = dirijen.sessions.prompt(session.id, 'summarise this repo', {
    interactive: wantAttention,
  });

  if (wantAttention) {
    // Stand in for the web UI: wait for the request, then answer it.
    let pending = await dirijen.attention.list({ sessionId: session.id });
    while (pending.length === 0) {
      await new Promise((r) => setTimeout(r, 10));
      pending = await dirijen.attention.list({ sessionId: session.id });
    }
    const request = pending[0]!;
    console.log(`\n   [ui] answering ${request.id} with the first option`);
    const acceptance = await dirijen.attention.answer(session.id, request.id, request.generation, {
      type: 'selected',
      optionId: request.options?.[0]?.id ?? 'yes',
    });
    console.log(`   [ui] accepted=${acceptance}`);
  }

  const turn = await turnPromise;
  await tail;

  banner('3. The transcript — one normalized thread (what a chat UI renders)');
  for (const message of await dirijen.sessions.messages(session.id)) {
    const parts = message.blocks
      .map((block) => {
        switch (block.type) {
          case 'text':
            return block.text;
          case 'tool_call':
            return `[tool ${block.name}: ${block.status}]`;
          case 'attention':
            return `[attention ${block.kind}${block.outcome ? ` → ${block.outcome.type}` : ''}]`;
          case 'usage':
            return `[usage in=${block.inputTokens ?? '?'} out=${block.outputTokens ?? '?'}]`;
          default:
            return `[${block.type}]`;
        }
      })
      .join(' ');
    console.log(`   ${message.role.padEnd(9)} ${parts}`);
  }

  banner('4. What a consumer sees');
  console.log(`   turn        ${turn.id}  stopReason=${turn.stopReason}`);
  console.log(`   nativeId    ${(await dirijen.sessions.get(session.id)).nativeId}`);
  console.log(`   resumeArgv  ${JSON.stringify((await dirijen.sessions.get(session.id)).resumeArgv)}`);
  console.log(
    `   events      ${(await dirijen.events.agentHistory({ sessionId: session.id })).length} agent events`,
  );
  console.log(
    `   markdown    ${String(await dirijen.sessions.export(session.id, 'markdown')).split('\n').length} lines`,
  );
  console.log(`\n   (no server was started — core opens no listeners)`);
} finally {
  await dirijen.close();
  await rm(stateDir, { recursive: true, force: true });
}
