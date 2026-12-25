/**
 * Shared adapter assembly factory: neutral BaseSpec fields and optional hooks
 * are mapped once for exec/ACP builders, with transport-specific capabilities,
 * tier default, and run/openSession wiring.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createCtx } from '@dirijen/platform';
import type { AgentAdapter } from '@dirijen/protocol/adapter';
import type { BaseSpec } from '../src/index.ts';
import { assembleAdapter } from '../src/index.ts';

const baseSpec = (overrides: Partial<BaseSpec> = {}): BaseSpec => ({
  id: 'assembled',
  name: 'Assembled Harness',
  probe: { binary: 'node' },
  auth: { allowed: ['none'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
  attention: { structured: false, onNoAnswer: 'deny' },
  ...overrides,
});

const capabilities: AgentAdapter['capabilities'] = {
  streaming: true,
  resume: true,
  mcp: false,
  images: false,
  selectModel: false,
  commands: false,
  fork: false,
  modes: false,
  cancel: false,
  structuredOutput: false,
  effort: false,
  login: false,
};

test('assembleAdapter maps BaseSpec fields and optional hooks with tier default', () => {
  const ctx = createCtx({ quiet: true });
  const run = async function* () {};
  const adapter = assembleAdapter(baseSpec({ description: 'desc', homepage: 'https://example.com' }), {
    ctx,
    capabilities,
    defaultTier: 'T1',
    run,
    openSession: async () => {
      throw new Error('unused');
    },
  });
  assert.equal(adapter.id, 'assembled');
  assert.equal(adapter.name, 'Assembled Harness');
  assert.equal(adapter.description, 'desc');
  assert.equal(adapter.homepage, 'https://example.com');
  assert.equal(adapter.tier, 'T1');
  assert.deepEqual(adapter.capabilities, capabilities);
  assert.equal(adapter.attention.structured, false);
  assert.equal(adapter.onNoAnswer, 'deny');
  assert.deepEqual(adapter.permissionModes?.(), []);
  assert.deepEqual(adapter.effortLevels?.(), []);
  assert.equal(typeof adapter.probe, 'function');
  assert.equal(typeof adapter.openSession, 'function');
  assert.equal(adapter.listNativeSessions, undefined);
  assert.equal(adapter.run, run);

  const minimal = assembleAdapter(baseSpec({ tier: 'T2', description: '' }), {
    ctx,
    capabilities,
    defaultTier: 'T0',
    run,
  });
  assert.equal(minimal.tier, 'T2');
  assert.equal(minimal.description, undefined);
  assert.equal(minimal.openSession, undefined);

  const emptyHomepage = assembleAdapter(baseSpec({ homepage: '' }), {
    ctx,
    capabilities,
    defaultTier: 'T0',
    run,
  });
  assert.equal(emptyHomepage.homepage, '');

  const nativeHistory = async () => ({ messages: [] as never[] });
  const nativeSessions = async () => [];
  const mcpServers = async () => [];
  const listCommands = async () => [];
  const inspectIntegrations = async () => [];
  const installIntegration = async () => {
    throw new Error('nope');
  };
  const full = assembleAdapter(
    baseSpec({
      login: { argv: ['tool', 'login'] },
      permissions: { flag: '--mode', modes: { ask: 'default' } },
      effortLevels: [{ id: 'high' }],
      models: { known: [{ id: 'm1' }] },
      nativeHistory,
      nativeSessions,
      mcpServers,
      listCommands,
      inspectIntegrations,
      installIntegration,
    }),
    { ctx, capabilities, defaultTier: 'T1', run },
  );
  assert.equal(typeof full.login, 'function');
  assert.equal(typeof full.models, 'function');
  assert.deepEqual(full.permissionModes?.(), [{ id: 'ask' }]);
  assert.deepEqual(full.effortLevels?.(), [{ id: 'high' }]);
  assert.equal(full.readNativeHistory, nativeHistory);
  assert.equal(full.listNativeSessions, nativeSessions);
  assert.equal(full.listMcpServers, mcpServers);
  assert.equal(full.listCommands, listCommands);
  assert.equal(full.inspectIntegrations, inspectIntegrations);
  assert.equal(full.installIntegration, installIntegration);
});
