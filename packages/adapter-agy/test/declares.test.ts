/**
 * What agy's wrapper declares: its question vocabulary, its permission fields,
 * its capabilities and its modes — all in its own spec, none in the transport.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { acpCapabilities } from '@dirijen/acp';
import { permissionModesFrom } from '@dirijen/adapter-utils';
import { createCtx } from '@dirijen/platform';
import { agySpec } from '../src/agy.ts';
import agy, { createAdapter, createAgyAdapter } from '../src/index.ts';

test('agy declares its question vocabulary in its own spec, not the transport', () => {
  // If a wrapper declares `structured` and its harness can ask questions, the
  // mapping must live in THAT adapter. This asserts the declaration is where it is
  // expected: in the adapter spec, never in transport/acp.ts.
  assert.equal(agySpec.attention?.structured, true, 'agy can ask');
  assert.ok(agySpec.attention?.question, 'agy declares how to read its question');
  assert.ok(agySpec.attention?.permission, 'agy declares its permission fields');

  const draft = agySpec.attention.question({
    sessionUpdate: 'tool_call',
    name: 'ask_question',
    args: { questions: [{ question: 'Which database?', options: ['pg', 'lite'] }] },
  });
  assert.equal(draft?.kind, 'question');
  assert.equal(draft?.behaviour, 'turn-ending', 'agy questions end the turn');
});

test('capabilities — ACP carries MCP, images, commands and cancel; no fork extension', () => {
  const caps = acpCapabilities(agySpec);
  assert.equal(caps.mcp, true);
  assert.equal(caps.images, true);
  assert.equal(caps.commands, true);
  assert.equal(caps.compact, true);
  assert.equal(caps.cancel, true);
  // NOT fork: ACP v1 defines no session/fork, and agy declares no extension
  // method for one — so claiming it would be exactly the lie this guards.
  assert.equal(caps.fork, false);
  assert.equal(caps.modes, true, 'session/set_mode is a real channel');
  assert.equal(agySpec.models?.set?.method, 'session/set_model');
});

test("permissions — our four modes translate into agy's own ids", () => {
  assert.deepEqual(
    permissionModesFrom(agySpec.permissions?.modes).map((m) => m.id),
    ['ask', 'accept-edits', 'plan', 'bypass'],
  );
  assert.deepEqual(agySpec.modeLaunchArgs?.['bypass']?.args, ['--dangerously-skip-permissions']);
});

test('permissions — bypass mode launches agy acp with --dangerously-skip-permissions', async () => {
  const spawns: Array<{ command: string; args: string[] }> = [];
  const base = createCtx();
  const ctx = {
    ...base,
    spawn(command: string, args: string[]) {
      spawns.push({ command, args });
      return {
        pid: 1,
        stdout: new ReadableStream<Uint8Array>({ start: (c) => c.close() }),
        stderr: new ReadableStream<Uint8Array>({ start: (c) => c.close() }),
        exited: Promise.resolve(0),
        write: () => true,
        end: () => {},
        kill: () => {},
        stop: async () => 0,
      };
    },
  };

  const adapter = createAdapter({ ctx });
  await assert.rejects(
    adapter.openSession!({ sessionId: 's1', cwd: '/workspace', permissionMode: 'bypass' }),
  );
  await assert.rejects(adapter.openSession!({ sessionId: 's2', cwd: '/workspace', permissionMode: 'ask' }));

  assert.equal(spawns.length, 2);
  assert.equal(spawns[0]?.args.includes('--dangerously-skip-permissions'), true);
  assert.equal(spawns[1]?.args.includes('--dangerously-skip-permissions'), false);
});

test('the default export is a ready adapter, refused for machine-generated OAuth use', () => {
  assert.equal(agy.id, 'agy');
  assert.equal(typeof agy.run, 'function');
  assert.equal(agy.auth.orchestratorConsumerOAuth, 'prohibited');
  assert.equal(createAgyAdapter().id, 'agy');
});
