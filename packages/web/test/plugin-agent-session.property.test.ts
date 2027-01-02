/**
 * Session contribution composition: whatever a plugin offers, core entries are untouched and
 * first, reserved variables are never set by a plugin, names stay unique, and a contributor
 * that throws never breaks a launch.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { McpServerSpec } from '@dirijen/protocol';
import * as fc from 'fast-check';
import { createAgentSessionRegistry } from '../src/server/plugins/agent-session.ts';

const ctx = { sessionId: 'ses_1', adapterId: 'a', cwd: '/workspace' };

const coreSpec = (name: string): McpServerSpec => ({
  name,
  transport: 'stdio',
  command: 'core-bin',
  args: [],
});

const serverArb = fc.record({
  name: fc.oneof(fc.constantFrom('dirijen', 'tools', 'x'), fc.stringMatching(/^[a-z][a-z0-9-]{0,12}$/)),
  transport: fc.constant('stdio' as const),
  command: fc.oneof(fc.constant(''), fc.constant('bin')),
  args: fc.array(fc.string({ maxLength: 8 }), { maxLength: 3 }),
});

const envArb = fc.dictionary(
  fc.oneof(
    fc.constantFrom(
      'DIRIJEN_SESSION_ID',
      'DIRIJEN_BIN',
      'PATH',
      'HOME',
      'LD_PRELOAD',
      'NODE_OPTIONS',
      'CORE_VAR',
    ),
    fc.stringMatching(/^[A-Z][A-Z0-9_]{0,10}$/),
  ),
  fc.string({ maxLength: 20 }),
  { maxKeys: 8 },
);

test('core MCP entries come first, unchanged, and plugin names stay unique', async () => {
  await fc.assert(
    fc.property(fc.array(fc.array(serverArb, { maxLength: 4 }), { maxLength: 3 }), (offers) => {
      const registry = createAgentSessionRegistry();
      offers.forEach((servers, index) => {
        registry.register(`plugin-${index}`, { mcpServers: () => servers });
      });
      const core = [coreSpec('dirijen'), coreSpec('tools')];
      const merged = registry.mcpServers(ctx, core);
      assert.deepEqual(merged.slice(0, core.length), core);
      const names = merged.map((spec) => spec.name);
      assert.equal(new Set(names).size, names.length, 'no duplicate server names');
      for (const spec of merged.slice(core.length)) {
        assert.equal(spec.transport, 'stdio');
        assert.ok(spec.command !== undefined && spec.command !== '', 'malformed servers are dropped');
      }
    }),
  );
});

test('a plugin never sets a reserved, loader or already-set variable', async () => {
  await fc.assert(
    fc.property(fc.array(envArb, { maxLength: 3 }), (offers) => {
      const registry = createAgentSessionRegistry();
      offers.forEach((env, index) => {
        registry.register(`plugin-${index}`, { env: () => env });
      });
      const core = { DIRIJEN_SESSION_ID: 'ses_1', CORE_VAR: 'core' };
      const merged = registry.env(ctx, core);
      assert.equal(merged['DIRIJEN_SESSION_ID'], 'ses_1');
      assert.equal(merged['CORE_VAR'], 'core');
      for (const key of Object.keys(merged)) {
        if (key in core) continue;
        assert.ok(!key.startsWith('DIRIJEN_'), `reserved variable leaked: ${key}`);
        assert.ok(
          !/^(PATH|HOME|NODE_OPTIONS|BUN_OPTIONS|LD_.*|DYLD_.*)$/.test(key),
          `loader variable leaked: ${key}`,
        );
      }
    }),
  );
});

test('a contributor that throws is skipped and never breaks the launch', () => {
  const warnings: string[] = [];
  const registry = createAgentSessionRegistry({ warn: (message) => warnings.push(message) });
  registry.register('broken', {
    mcpServers: () => {
      throw new Error('boom');
    },
    env: () => {
      throw new Error('boom');
    },
  });
  registry.register('fine', { env: () => ({ FINE: '1' }) });
  assert.deepEqual(registry.mcpServers(ctx, undefined), []);
  assert.deepEqual(registry.env(ctx, undefined), { FINE: '1' });
  assert.ok(warnings.some((message) => message.includes("'broken'")));
});

test('removing a contributor removes its contribution', () => {
  const registry = createAgentSessionRegistry();
  const remove = registry.register('p', { env: () => ({ ONLY_WHILE_REGISTERED: '1' }) });
  assert.equal(registry.env(ctx, undefined)['ONLY_WHILE_REGISTERED'], '1');
  remove();
  assert.equal(registry.env(ctx, undefined)['ONLY_WHILE_REGISTERED'], undefined);
});
