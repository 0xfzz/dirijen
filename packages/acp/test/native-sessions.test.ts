/**
 * `nativeSessions` must reach the adapter as `listNativeSessions`.
 *
 * Core derives `session.importable` from that method's presence, so dropping it is
 * silent: a client sees a harness that "does not list its existing sessions" and
 * disables import, with no way to tell a missing implementation from one that was
 * never wired. Every ACP wrapper sat in exactly that state — the spec type inherits
 * `nativeSessions` from `BaseSpec`, so declaring it type-checked and did nothing.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type AcpAdapterSpec, defineAcpAdapter } from '../src/index.ts';

const spec: AcpAdapterSpec = {
  id: 'fakeacp',
  name: 'Fake ACP',
  tier: 'T0',
  probe: { binary: 'node', version: { args: ['--version'], regex: /(\d+\.\d+\.\d+)/ } },
  capabilities: { streaming: true, resume: true, mcp: false },
  argv: ['node', '-e', ''],
  auth: {
    allowed: ['api-key'],
    orchestratorConsumerOAuth: 'allowed',
    requiresUnmodifiedBinary: false,
  },
  nativeSessions: async (opts) => [{ nativeId: `native-${opts.cwd ?? 'all'}`, title: 't' }],
  resumeArgv: (id) => ['fake', id],
};

test('a spec that declares nativeSessions exposes listNativeSessions', async () => {
  const adapter = defineAcpAdapter(spec);
  assert.equal(typeof adapter.listNativeSessions, 'function');
  // The scope reaches the wrapper unchanged: it is the wrapper that decides whether
  // it can honour a directory (agy cannot; opencode can).
  assert.deepEqual(await adapter.listNativeSessions?.({ cwd: '/tmp/x' }), [
    { nativeId: 'native-/tmp/x', title: 't' },
  ]);
});

test('a spec without it exposes nothing, so core reports not-importable', () => {
  const without = { ...spec };
  delete without.nativeSessions;
  const adapter = defineAcpAdapter(without);
  assert.equal(adapter.listNativeSessions, undefined);
});
