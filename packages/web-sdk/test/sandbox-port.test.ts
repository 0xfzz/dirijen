import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assertSandboxCapability, type PluginCapability } from '../src/plugins/index.ts';

test('assertSandboxCapability allows granted capabilities and denies ungranted ones', () => {
  const granted = new Set<PluginCapability>(['ui:contribute']);
  assert.doesNotThrow(() => assertSandboxCapability('demo', granted, 'ui:contribute'));
  assert.throws(() => assertSandboxCapability('demo', granted, 'host:process'), /denied capability/);
});
